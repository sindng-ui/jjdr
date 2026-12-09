use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::git::inspect::run_git_with_semaphore;
use crate::store::file_index::scan_directory_files;
use crate::symbols::cache::{load_disk_cache, save_disk_cache};
use crate::symbols::interner::StringInterner;
use crate::symbols::parser::{
    detect_symbol_lang, parse_file_outline, ReusableSymbolParser, MAX_INDEXABLE_FILE_BYTES,
};
use crate::symbols::ranking::CandidateSymbol;
use crate::symbols::store::{ProgressCallback, ProjectSymbolIndex, WorktreeSymbolDelta};
use crate::symbols::types::{
    CompactSymbol, FileMetaEntry, IncludeResolveResult, OutlineSymbol, RawSymbol,
    SymbolIndexProgress, FLAG_IS_DEFINITION, FLAG_IS_PARTIAL,
};

/// Throttle background crawler: parse 32 files, then yield 6ms to protect Windows Defender / disk I/O.
const PARSE_BATCH_SIZE: usize = 32;
const PARSE_BATCH_YIELD_MS: u64 = 6;
/// Emit UI progress events at most every 450ms.
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(450);

pub(crate) struct BuildOutcome {
    pub index: ProjectSymbolIndex,
    pub total_files: usize,
    pub from_cache: bool,
}

/// Instant single-file outline parser (works even when background indexing is OFF, 0 persistent RAM).
pub async fn compute_file_outline(
    abs_path: String,
    rel_path: String,
) -> Result<Vec<OutlineSymbol>, String> {
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&abs_path)
            .map_err(|e| format!("Failed to read file metadata: {}", e))?;
        if meta.len() > 2 * 1024 * 1024 {
            return Ok(Vec::new());
        }
        let bytes =
            std::fs::read(&abs_path).map_err(|e| format!("Failed to read file: {}", e))?;
        Ok(parse_file_outline(&rel_path, &bytes))
    })
    .await
    .map_err(|e| format!("Outline parser task failed: {}", e))?
}

/// Resolve a C/C++ `#include "..."` path to an actual file in the project/worktree (works even with index OFF).
pub async fn resolve_include_file(
    root_path: String,
    current_rel_path: String,
    include_target: String,
) -> Option<IncludeResolveResult> {
    let root_direct = root_path.clone();
    let cur_direct = current_rel_path.clone();
    let target_direct = include_target.clone();
    let direct = tokio::task::spawn_blocking(move || {
        let root = Path::new(&root_direct);
        let cleaned = target_direct.trim().replace('\\', "/");
        if cleaned.is_empty() {
            return None;
        }

        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(parent) = Path::new(&cur_direct).parent() {
            candidates.push(root.join(parent).join(&cleaned));
        }
        candidates.push(root.join(&cleaned));
        for prefix in ["include", "inc", "src", "Source", "Public", "Private"] {
            candidates.push(root.join(prefix).join(&cleaned));
        }

        for cand in candidates {
            if cand.is_file() {
                if let Ok(canon) = cand.canonicalize() {
                    let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
                    if let Ok(rel) = canon.strip_prefix(&root_canon) {
                        return Some(IncludeResolveResult {
                            relative_path: rel.to_string_lossy().replace('\\', "/"),
                            absolute_path: cand.to_string_lossy().to_string(),
                        });
                    }
                }
                let rel = cand
                    .strip_prefix(root)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| cleaned.clone());
                return Some(IncludeResolveResult {
                    relative_path: rel,
                    absolute_path: cand.to_string_lossy().to_string(),
                });
            }
        }
        None
    })
    .await
    .ok()
    .flatten();

    if direct.is_some() {
        return direct;
    }

    let cleaned = include_target.trim().replace('\\', "/");
    if cleaned.is_empty() {
        return None;
    }
    let all_files = scan_directory_files(&root_path).await.unwrap_or_default();
    let root_fb = root_path.clone();
    tokio::task::spawn_blocking(move || {
        let suffix = format!("/{}", cleaned.to_ascii_lowercase());
        let exact = cleaned.to_ascii_lowercase();
        let root = Path::new(&root_fb);
        for rel in all_files {
            let lower = rel.to_ascii_lowercase();
            if lower == exact || lower.ends_with(&suffix) {
                let abs = root.join(&rel);
                if abs.is_file() {
                    return Some(IncludeResolveResult {
                        relative_path: rel,
                        absolute_path: abs.to_string_lossy().to_string(),
                    });
                }
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

/// Resolve an `#include`, TS/JS `import`, Rust `mod`/`use`, or Python `import`/`from` target to a workspace file.
/// Tries direct relative/extension path resolution FIRST (0 git calls) before falling back to repo scan.
pub async fn resolve_import_or_include_file(
    root_path: String,
    current_rel_path: String,
    target: String,
) -> Option<IncludeResolveResult> {
    let root_clone = root_path.clone();
    let cur_clone = current_rel_path.clone();
    let target_clone = target.clone();
    let direct = tokio::task::spawn_blocking(move || {
        let root = Path::new(&root_clone);
        let cur_dir = Path::new(&cur_clone).parent().unwrap_or(Path::new(""));
        let trimmed = target_clone
            .trim()
            .trim_matches(['"', '\'', '<', '>'])
            .replace('\\', "/");
        if trimmed.is_empty() {
            return None;
        }

        let mut bases: Vec<PathBuf> = Vec::new();
        if trimmed.starts_with("./") || trimmed.starts_with("../") {
            bases.push(root.join(cur_dir).join(&trimmed));
        } else if let Some(rest) = trimmed.strip_prefix("@/") {
            bases.push(root.join("src").join(rest));
        } else if let Some(rest) = trimmed.strip_prefix("crate::") {
            let rel = rest.replace("::", "/");
            bases.push(root.join("src").join(&rel));
            bases.push(root.join("src-tauri/src").join(&rel));
        } else if let Some(rest) = trimmed.strip_prefix("mod::") {
            bases.push(root.join(cur_dir).join(rest));
        } else if trimmed.starts_with('.') {
            // Python relative import like `.utils` or `..core.helpers`
            let dots = trimmed.chars().take_while(|&c| c == '.').count();
            let rest = trimmed[dots..].replace('.', "/");
            let mut dir = cur_dir.to_path_buf();
            for _ in 1..dots {
                dir.pop();
            }
            bases.push(root.join(dir).join(&rest));
        } else {
            let dotted = trimmed.replace('.', "/").replace("::", "/");
            bases.push(root.join(&dotted));
            bases.push(root.join("src").join(&dotted));
            bases.push(root.join(cur_dir).join(&dotted));
        }

        let exts = [
            "",
            ".ts",
            ".tsx",
            ".js",
            ".jsx",
            ".mts",
            ".mjs",
            ".rs",
            ".py",
            ".pyi",
            "/index.ts",
            "/index.tsx",
            "/index.js",
            "/mod.rs",
            "/__init__.py",
        ];

        for base in bases {
            let base_str = base.to_string_lossy().to_string();
            for ext in exts {
                let cand = PathBuf::from(format!("{}{}", base_str, ext));
                if cand.is_file() {
                    let canon_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
                    let canon_cand = cand.canonicalize().unwrap_or_else(|_| cand.clone());
                    let rel = canon_cand
                        .strip_prefix(&canon_root)
                        .or_else(|_| cand.strip_prefix(root))
                        .map(|p| p.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_else(|_| trimmed.clone());
                    return Some(IncludeResolveResult {
                        relative_path: rel,
                        absolute_path: cand.to_string_lossy().to_string(),
                    });
                }
            }
        }
        None
    })
    .await
    .ok()
    .flatten();

    if direct.is_some() {
        return direct;
    }

    resolve_include_file(root_path, current_rel_path, target).await
}

/// Resolve C/C++ header <-> source companion file (Alt+O).
pub async fn resolve_companion_file(
    root_path: String,
    current_rel_path: String,
) -> Option<IncludeResolveResult> {
    let root_c = root_path.clone();
    let rel_c = current_rel_path.replace('\\', "/");
    let direct = tokio::task::spawn_blocking(move || {
        let p = Path::new(&rel_c);
        let ext = p.extension()?.to_str()?.to_ascii_lowercase();
        let stem = p.file_stem()?.to_str()?.to_string();
        let parent = p.parent().unwrap_or(Path::new(""));
        let target_exts: &[&str] = match ext.as_str() {
            "h" | "hh" | "hpp" | "hxx" | "inl" => &["cpp", "cc", "cxx", "c"],
            "c" | "cc" | "cpp" | "cxx" => &["h", "hpp", "hh", "hxx", "inl"],
            _ => return None,
        };
        let root = Path::new(&root_c);
        for te in target_exts {
            let rel = if parent.as_os_str().is_empty() {
                format!("{}.{}", stem, te)
            } else {
                format!("{}/{}.{}", parent.to_string_lossy().replace('\\', "/"), stem, te)
            };
            let abs = root.join(&rel);
            if abs.is_file() {
                return Some(IncludeResolveResult {
                    relative_path: rel,
                    absolute_path: abs.to_string_lossy().to_string(),
                });
            }
        }
        None
    })
    .await
    .ok()
    .flatten();

    if direct.is_some() {
        return direct;
    }

    // Fallback: search project files for matching stem + partner extension (e.g. include/Foo.h <-> src/Foo.cpp)
    let p = Path::new(&current_rel_path);
    let ext = p.extension()?.to_str()?.to_ascii_lowercase();
    let stem_lower = p.file_stem()?.to_str()?.to_ascii_lowercase();
    let target_exts: &[&str] = match ext.as_str() {
        "h" | "hh" | "hpp" | "hxx" | "inl" => &["cpp", "cc", "cxx", "c"],
        "c" | "cc" | "cpp" | "cxx" => &["h", "hpp", "hh", "hxx", "inl"],
        _ => return None,
    };
    let all_files = scan_directory_files(&root_path).await.unwrap_or_default();
    let root_fb = root_path.clone();
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&root_fb);
        for rel in all_files {
            let rp = Path::new(&rel);
            let Some(r_stem) = rp.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(r_ext) = rp.extension().and_then(|s| s.to_str()) else {
                continue;
            };
            if r_stem.eq_ignore_ascii_case(&stem_lower)
                && target_exts.iter().any(|te| r_ext.eq_ignore_ascii_case(te))
            {
                let abs = root.join(&rel);
                if abs.is_file() {
                    return Some(IncludeResolveResult {
                        relative_path: rel,
                        absolute_path: abs.to_string_lossy().to_string(),
                    });
                }
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

fn file_mtime_and_size(path: &Path) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some((mtime, size))
}

pub(crate) fn build_project_index_blocking(
    project_id: &str,
    repo_path: &str,
    all_files: Vec<String>,
    cache_path: &Path,
    cancel_flag: &AtomicBool,
    on_progress: Option<ProgressCallback>,
) -> Result<BuildOutcome, String> {
    let started = Instant::now();
    let root = Path::new(repo_path);
    if !root.is_dir() {
        return Err(format!("Repository directory does not exist: {}", repo_path));
    }

    // 1. Filter repository files to supported source extensions
    let source_files: Vec<String> = all_files
        .into_iter()
        .filter(|rel| detect_symbol_lang(rel).is_some())
        .collect();
    let total_files = source_files.len();

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }

    // 2. Load incremental disk cache if available
    let cached = load_disk_cache(cache_path);

    // Fast Zero-Copy Path: stat all source files once, reuse stat results on incremental fallback
    let mut stat_cache: Vec<(String, Option<(u64, u64)>)> = Vec::with_capacity(source_files.len());
    if let Some(c) = cached {
        let mut all_unchanged = source_files.len() == c.files.len();
        for rel in &source_files {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            let full = root.join(rel);
            let st = file_mtime_and_size(&full);
            if all_unchanged {
                match (st, c.files.get(rel)) {
                    (Some((mtime, size)), Some(prev))
                        if size <= MAX_INDEXABLE_FILE_BYTES
                            && prev.mtime_secs == mtime
                            && prev.file_size == size => {}
                    _ => {
                        all_unchanged = false;
                    }
                }
            }
            stat_cache.push((rel.clone(), st));
        }
        if all_unchanged {
            let file_count = c.files.len();
            let index = ProjectSymbolIndex::from_parts(
                repo_path.to_string(),
                c.interner,
                file_count,
                c.symbols,
            );
            return Ok(BuildOutcome {
                index,
                total_files,
                from_cache: true,
            });
        }

        // Fall through to incremental rebuild reusing unchanged files & 1st-pass stat results
        return rebuild_index_incremental(
            project_id,
            repo_path,
            root,
            stat_cache,
            total_files,
            Some(c),
            cache_path,
            cancel_flag,
            on_progress,
            started,
        );
    }

    for rel in source_files {
        let full = root.join(&rel);
        let st = file_mtime_and_size(&full);
        stat_cache.push((rel, st));
    }

    rebuild_index_incremental(
        project_id,
        repo_path,
        root,
        stat_cache,
        total_files,
        None,
        cache_path,
        cancel_flag,
        on_progress,
        started,
    )
}

#[allow(clippy::too_many_arguments)]
fn rebuild_index_incremental(
    project_id: &str,
    repo_path: &str,
    root: &Path,
    source_stats: Vec<(String, Option<(u64, u64)>)>,
    total_files: usize,
    cached: Option<crate::symbols::cache::LoadedDiskCache>,
    cache_path: &Path,
    cancel_flag: &AtomicBool,
    on_progress: Option<ProgressCallback>,
    started: Instant,
) -> Result<BuildOutcome, String> {
    let cached_file_count = cached.as_ref().map(|c| c.files.len()).unwrap_or(0);
    let mut cached_syms_by_file: HashMap<u32, Vec<CompactSymbol>> = HashMap::new();
    if let Some(ref c) = cached {
        for sym in &c.symbols {
            cached_syms_by_file.entry(sym.file_id).or_default().push(*sym);
        }
    }

    let mut interner = StringInterner::with_capacity((total_files * 8).clamp(256, 200_000));
    let mut files_meta: HashMap<String, FileMetaEntry> = HashMap::with_capacity(total_files);
    let mut symbols: Vec<CompactSymbol> = Vec::with_capacity(total_files * 10);

    let mut to_parse: Vec<(String, u64, u64)> = Vec::new();
    let mut reused_files = 0usize;

    // 3. Partition into cache-hit (0 disk reads!) vs dirty/new files
    for (rel, st_opt) in source_stats {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        let Some((mtime, size)) = st_opt else {
            continue;
        };
        if size > MAX_INDEXABLE_FILE_BYTES {
            continue;
        }

        if let Some(ref c) = cached {
            if let Some(prev_meta) = c.files.get(&rel) {
                if prev_meta.mtime_secs == mtime && prev_meta.file_size == size {
                    let new_file_id = interner.intern(&rel);
                    files_meta.insert(
                        rel,
                        FileMetaEntry {
                            file_id: new_file_id,
                            mtime_secs: mtime,
                            file_size: size,
                        },
                    );
                    if let Some(old_syms) = cached_syms_by_file.get(&prev_meta.file_id) {
                        for old in old_syms {
                            let name_id = interner.intern(c.interner.get(old.name_id));
                            let scope_id = interner.intern(c.interner.get(old.scope_id));
                            symbols.push(CompactSymbol {
                                name_id,
                                file_id: new_file_id,
                                scope_id,
                                line: old.line,
                                col: old.col,
                                kind: old.kind,
                                flags: old.flags,
                            });
                        }
                    }
                    reused_files += 1;
                    continue;
                }
            }
        }

        to_parse.push((rel, mtime, size));
    }

    // Free loaded cache structs before parsing dirty files to keep peak RAM minimal
    drop(cached_syms_by_file);
    drop(cached);

    let from_cache = to_parse.is_empty() && reused_files > 0;
    let mut parser = ReusableSymbolParser::new();
    let mut last_emit = Instant::now();
    let mut indexed_so_far = reused_files;

    if let Some(ref cb) = on_progress {
        cb(SymbolIndexProgress {
            project_id: project_id.to_string(),
            state: "indexing".to_string(),
            indexed_files: indexed_so_far,
            total_files,
            symbol_count: symbols.len(),
            from_cache,
            estimated_ram_bytes: 0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: None,
        });
    }

    // 4. Parse dirty/new files in throttled batches so UI & Windows Defender stay smooth
    for (batch_idx, (rel, mtime, size)) in to_parse.into_iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        let Some(lang) = detect_symbol_lang(&rel) else {
            continue;
        };
        let full = root.join(&rel);
        if let Ok(bytes) = std::fs::read(&full) {
            let parsed = parser.parse(lang, &bytes);
            let file_id = interner.intern(&rel);
            files_meta.insert(
                rel,
                FileMetaEntry {
                    file_id,
                    mtime_secs: mtime,
                    file_size: size,
                },
            );
            for raw in parsed.symbols {
                let name_id = interner.intern(&raw.name);
                let scope_id = interner.intern(&raw.scope);
                let mut flags = 0u8;
                if raw.is_definition {
                    flags |= FLAG_IS_DEFINITION;
                }
                if raw.is_partial {
                    flags |= FLAG_IS_PARTIAL;
                }
                symbols.push(CompactSymbol {
                    name_id,
                    file_id,
                    scope_id,
                    line: raw.line,
                    col: raw.col,
                    kind: raw.kind as u8,
                    flags,
                });
            }
        }

        indexed_so_far += 1;

        if (batch_idx + 1) % PARSE_BATCH_SIZE == 0 {
            if let Some(ref cb) = on_progress {
                if last_emit.elapsed() >= PROGRESS_EMIT_INTERVAL {
                    last_emit = Instant::now();
                    cb(SymbolIndexProgress {
                        project_id: project_id.to_string(),
                        state: "indexing".to_string(),
                        indexed_files: indexed_so_far,
                        total_files,
                        symbol_count: symbols.len(),
                        from_cache: false,
                        estimated_ram_bytes: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        error: None,
                    });
                }
            }
            std::thread::sleep(Duration::from_millis(PARSE_BATCH_YIELD_MS));
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }

    // 5. Save updated disk cache if anything was newly parsed OR files were deleted (keeps fast-path intact)
    let had_deletions = cached_file_count != files_meta.len();
    if (!from_cache || had_deletions) && !files_meta.is_empty() {
        let _ = save_disk_cache(cache_path, &interner, &files_meta, &symbols);
    }

    let file_count = files_meta.len();
    let index = ProjectSymbolIndex::from_parts(repo_path.to_string(), interner, file_count, symbols);

    Ok(BuildOutcome {
        index,
        total_files,
        from_cache,
    })
}

async fn run_git_lines_async(cwd: &str, args: &[&str]) -> Option<Vec<String>> {
    let out = run_git_with_semaphore(Path::new(cwd), args, Duration::from_secs(5))
        .await
        .ok()?;
    Some(
        out.lines()
            .map(|l| l.trim_end_matches('\r').to_string())
            .filter(|l| !l.is_empty())
            .collect(),
    )
}

pub(crate) async fn build_worktree_delta_async(
    repo_path: &str,
    worktree_path: &str,
) -> WorktreeSymbolDelta {
    let mut overridden = HashSet::new();
    let mut deleted = HashSet::new();

    if let Some(status_lines) =
        run_git_lines_async(worktree_path, &["status", "--porcelain", "-uall"]).await
    {
        for line in status_lines {
            if line.len() < 4 {
                continue;
            }
            let status = &line[..2];
            let raw_path = line[3..].trim().trim_matches('"');
            let path_part = raw_path.rsplit(" -> ").next().unwrap_or(raw_path);
            let rel = path_part.replace('\\', "/");
            if status.contains('D') {
                deleted.insert(rel);
            } else {
                overridden.insert(rel);
            }
        }
    }

    // Only fall back to `HEAD~1..HEAD` if `base_head..HEAD` FAILED (None), NOT when 0 commits differ!
    let base_head = run_git_lines_async(repo_path, &["rev-parse", "HEAD"])
        .await
        .and_then(|v| v.into_iter().next());
    let diff_lines = if let Some(ref sha) = base_head {
        let range = format!("{}..HEAD", sha);
        match run_git_lines_async(worktree_path, &["diff", "--name-status", &range]).await {
            Some(lines) => lines,
            None => run_git_lines_async(worktree_path, &["diff", "--name-status", "HEAD~1", "HEAD"])
                .await
                .unwrap_or_default(),
        }
    } else {
        run_git_lines_async(worktree_path, &["diff", "--name-status", "HEAD~1", "HEAD"])
            .await
            .unwrap_or_default()
    };
    for line in diff_lines {
        let mut parts = line.split('\t');
        let status = parts.next().unwrap_or("");
        let path = parts.next_back().unwrap_or("").trim().replace('\\', "/");
        if path.is_empty() {
            continue;
        }
        if status.starts_with('D') {
            if !overridden.contains(&path) {
                deleted.insert(path);
            }
        } else if !deleted.contains(&path) {
            overridden.insert(path);
        }
    }

    if overridden.is_empty() {
        return WorktreeSymbolDelta {
            overridden_files: overridden,
            deleted_files: deleted,
            symbols_by_name: HashMap::new(),
            updated_at: Instant::now(),
        };
    }

    let wt_owned = worktree_path.to_string();
    tokio::task::spawn_blocking(move || {
        let mut symbols_by_name: HashMap<String, Vec<CandidateSymbol>> = HashMap::new();
        let root = Path::new(&wt_owned);
        let mut parser = ReusableSymbolParser::new();
        const MAX_WORKTREE_DELTA_FILES: usize = 500;
        let mut parsed_count = 0usize;

        for rel in &overridden {
            if parsed_count >= MAX_WORKTREE_DELTA_FILES {
                break;
            }
            let Some(lang) = detect_symbol_lang(rel) else {
                continue;
            };
            let full = root.join(rel);
            let Ok(meta) = std::fs::metadata(&full) else {
                continue;
            };
            if !meta.is_file() || meta.len() > MAX_INDEXABLE_FILE_BYTES {
                continue;
            }
            let Ok(bytes) = std::fs::read(&full) else {
                continue;
            };
            parsed_count += 1;
            let parsed = parser.parse(lang, &bytes);
            for RawSymbol {
                name,
                scope,
                line,
                end_line: _,
                col,
                kind,
                is_definition,
                is_partial,
            } in parsed.symbols
            {
                symbols_by_name
                    .entry(name.clone())
                    .or_default()
                    .push(CandidateSymbol {
                        name,
                        scope,
                        kind,
                        relative_path: rel.clone(),
                        line,
                        col,
                        is_definition,
                        is_partial,
                    });
            }
        }

        WorktreeSymbolDelta {
            overridden_files: overridden,
            deleted_files: deleted,
            symbols_by_name,
            updated_at: Instant::now(),
        }
    })
    .await
    .unwrap_or_else(|_| WorktreeSymbolDelta {
        overridden_files: HashSet::new(),
        deleted_files: HashSet::new(),
        symbols_by_name: HashMap::new(),
        updated_at: Instant::now(),
    })
}
