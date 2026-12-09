use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use crate::symbols::types::{SymbolKind, SymbolMatch};

pub struct RankingContext<'a> {
    pub current_rel_path: &'a str,
    pub current_line: u32,
    pub qualifier: Option<&'a str>,
    pub current_includes: &'a [String],
    pub current_usings: &'a [String],
    pub current_imports: &'a [String],
}

pub struct CandidateSymbol {
    pub name: String,
    pub scope: String,
    pub kind: SymbolKind,
    pub relative_path: String,
    pub line: u32,
    pub col: u16,
    pub is_definition: bool,
    pub is_partial: bool,
}

fn file_dir(rel: &str) -> &str {
    match rel.rfind('/') {
        Some(idx) => &rel[..idx],
        None => "",
    }
}

fn file_stem(rel: &str) -> &str {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    match name.rfind('.') {
        Some(idx) => &name[..idx],
        None => name,
    }
}

fn file_ext(rel: &str) -> &str {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    match name.rfind('.') {
        Some(idx) => &name[idx + 1..],
        None => "",
    }
}

fn is_cpp_header(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("h")
        || ext.eq_ignore_ascii_case("hh")
        || ext.eq_ignore_ascii_case("hpp")
        || ext.eq_ignore_ascii_case("hxx")
        || ext.eq_ignore_ascii_case("inl")
}

fn is_cpp_source(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("c")
        || ext.eq_ignore_ascii_case("cc")
        || ext.eq_ignore_ascii_case("cpp")
        || ext.eq_ignore_ascii_case("cxx")
}

fn shared_dir_depth(a: &str, b: &str) -> i32 {
    let mut score = 0;
    for (sa, sb) in a.split('/').zip(b.split('/')) {
        if sa.eq_ignore_ascii_case(sb) {
            score += 4;
        } else {
            break;
        }
    }
    score.min(16)
}

pub fn score_candidate(cand: &CandidateSymbol, ctx: &RankingContext<'_>) -> i32 {
    let mut score: i32 = 0;
    let same_file = cand.relative_path.eq_ignore_ascii_case(ctx.current_rel_path);
    let exact_self = same_file && cand.line == ctx.current_line;

    // Deprioritize jumping right onto the exact same line the user clicked
    if exact_self {
        score -= 200;
    }

    // 1. Qualifier match (`Inventory::AddItem` / `Inventory.AddItem`)
    if let Some(q) = ctx.qualifier {
        if !q.is_empty() && !cand.scope.is_empty() {
            if cand.scope == q {
                score += 100;
            } else if cand.scope.eq_ignore_ascii_case(q) {
                score += 65;
            }
        }
    }

    // 2. `#include` match (C/C++)
    let cand_lower = cand.relative_path.to_ascii_lowercase();
    for inc in ctx.current_includes {
        let inc_norm = inc.replace('\\', "/").to_ascii_lowercase();
        if cand_lower == inc_norm || cand_lower.ends_with(&format!("/{}", inc_norm)) {
            score += 65;
            break;
        }
        // Also match corresponding .cpp of an included .h
        let inc_stem = file_stem(&inc_norm);
        if !inc_stem.is_empty()
            && file_stem(&cand_lower) == inc_stem
            && is_cpp_source(file_ext(&cand_lower))
        {
            score += 55;
            break;
        }
    }

    // 3. `using Namespace;` match (C#)
    if !ctx.current_usings.is_empty() {
        for u in ctx.current_usings {
            let last_seg = u.rsplit('.').next().unwrap_or(u);
            if !cand.scope.is_empty() && cand.scope.eq_ignore_ascii_case(last_seg) {
                score += 55;
                break;
            }
            if !last_seg.is_empty() && cand_lower.contains(&last_seg.to_ascii_lowercase()) {
                score += 24;
                break;
            }
        }
    }

    // 3b. `import` / `use` / `from ... import` match (TS/JS, Rust, Python)
    if !ctx.current_imports.is_empty() {
        let cand_stem_lower = file_stem(&cand_lower);
        for imp in ctx.current_imports {
            let imp_norm = imp
                .replace('\\', "/")
                .replace("::", "/")
                .trim_start_matches("./")
                .trim_start_matches("../")
                .trim_start_matches("crate/")
                .trim_start_matches("super/")
                .trim_start_matches("self/")
                .to_ascii_lowercase();
            let imp_path = imp_norm.replace('.', "/");
            if !imp_path.is_empty()
                && (cand_lower.contains(&imp_path)
                    || (!cand_stem_lower.is_empty()
                        && imp_path
                            .rsplit('/')
                            .next()
                            .is_some_and(|seg| seg == cand_stem_lower)))
            {
                score += 58;
                break;
            }
        }
    }

    // 4. Proximity: `.h` <-> `.cpp` stem pair, same file, same directory
    let cur_ext = file_ext(ctx.current_rel_path);
    let cand_ext = file_ext(&cand.relative_path);
    let same_stem = !file_stem(ctx.current_rel_path).is_empty()
        && file_stem(ctx.current_rel_path).eq_ignore_ascii_case(file_stem(&cand.relative_path));

    if same_stem
        && ((is_cpp_header(cur_ext) && is_cpp_source(cand_ext))
            || (is_cpp_source(cur_ext) && is_cpp_header(cand_ext)))
    {
        score += 52;
    } else if same_file && !exact_self {
        score += 36;
    } else if file_dir(&cand.relative_path).eq_ignore_ascii_case(file_dir(ctx.current_rel_path)) {
        score += 30;
    } else {
        score += shared_dir_depth(file_dir(&cand.relative_path), file_dir(ctx.current_rel_path));
    }

    // 5. Definition vs declaration preference
    if cand.is_definition {
        score += 22;
    } else {
        score += 4;
    }

    // 6. Type declarations slightly boosted when no qualifier is given
    if ctx.qualifier.is_none()
        && matches!(
            cand.kind,
            SymbolKind::Class
                | SymbolKind::Struct
                | SymbolKind::Interface
                | SymbolKind::Record
                | SymbolKind::Enum
                | SymbolKind::Trait
        )
    {
        score += 10;
    }

    score
}

/// Read a single 1-based line from disk for picker preview (only called for top K matches, 0-alloc skip).
pub fn read_line_preview(root: &Path, rel_path: &str, line_no: u32) -> String {
    if line_no == 0 {
        return String::new();
    }
    let full = root.join(rel_path);
    if let Ok(meta) = std::fs::metadata(&full) {
        if meta.len() > 4 * 1024 * 1024 {
            return String::new();
        }
    }
    let Ok(file) = File::open(&full) else {
        return String::new();
    };
    let mut reader = BufReader::new(file);
    let mut buf = Vec::with_capacity(256);
    let target = line_no as usize;
    for ln in 1..=target {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).unwrap_or(0);
        if n == 0 {
            break;
        }
        if ln == target {
            let text = String::from_utf8_lossy(&buf);
            let trimmed = text.trim();
            return match trimmed.char_indices().nth(140) {
                None => trimmed.to_string(),
                Some((byte_idx, _)) => {
                    let mut s = String::with_capacity(byte_idx + 4);
                    s.push_str(&trimmed[..byte_idx]);
                    s.push('…');
                    s
                }
            };
        }
    }
    String::new()
}

struct PreparedRankingContext<'a> {
    ctx: &'a RankingContext<'a>,
    includes: Vec<(String, String, String)>, // (norm, slash_norm, stem)
    usings: Vec<(String, String)>,           // (last_seg, last_seg_lower)
    imports: Vec<(String, String)>,          // (imp_path, last_seg)
}

impl<'a> PreparedRankingContext<'a> {
    fn new(ctx: &'a RankingContext<'a>) -> Self {
        let includes = ctx
            .current_includes
            .iter()
            .map(|inc| {
                let norm = inc.replace('\\', "/").to_ascii_lowercase();
                let slash = format!("/{}", norm);
                let stem = file_stem(&norm).to_string();
                (norm, slash, stem)
            })
            .collect();
        let usings = ctx
            .current_usings
            .iter()
            .map(|u| {
                let last = u.rsplit('.').next().unwrap_or(u);
                (last.to_string(), last.to_ascii_lowercase())
            })
            .collect();
        let imports = ctx
            .current_imports
            .iter()
            .filter_map(|imp| {
                let imp_norm = imp
                    .replace('\\', "/")
                    .replace("::", "/")
                    .trim_start_matches("./")
                    .trim_start_matches("../")
                    .trim_start_matches("crate/")
                    .trim_start_matches("super/")
                    .trim_start_matches("self/")
                    .to_ascii_lowercase();
                let imp_path = imp_norm.replace('.', "/");
                if imp_path.is_empty() {
                    return None;
                }
                let last = imp_path.rsplit('/').next().unwrap_or("").to_string();
                Some((imp_path, last))
            })
            .collect();
        Self {
            ctx,
            includes,
            usings,
            imports,
        }
    }

    fn score(&self, cand: &CandidateSymbol) -> i32 {
        let ctx = self.ctx;
        let mut score: i32 = 0;
        let same_file = cand.relative_path.eq_ignore_ascii_case(ctx.current_rel_path);
        let exact_self = same_file && cand.line == ctx.current_line;
        if exact_self {
            score -= 200;
        }
        if let Some(q) = ctx.qualifier {
            if !q.is_empty() && !cand.scope.is_empty() {
                if cand.scope == q {
                    score += 100;
                } else if cand.scope.eq_ignore_ascii_case(q) {
                    score += 65;
                }
            }
        }
        let cand_lower = cand.relative_path.to_ascii_lowercase();
        for (inc_norm, inc_slash, inc_stem) in &self.includes {
            if cand_lower == *inc_norm || cand_lower.ends_with(inc_slash.as_str()) {
                score += 65;
                break;
            }
            if !inc_stem.is_empty()
                && file_stem(&cand_lower) == inc_stem.as_str()
                && is_cpp_source(file_ext(&cand_lower))
            {
                score += 55;
                break;
            }
        }
        if !self.usings.is_empty() {
            for (last_seg, last_seg_lower) in &self.usings {
                if !cand.scope.is_empty() && cand.scope.eq_ignore_ascii_case(last_seg) {
                    score += 55;
                    break;
                }
                if !last_seg_lower.is_empty() && cand_lower.contains(last_seg_lower.as_str()) {
                    score += 24;
                    break;
                }
            }
        }
        if !self.imports.is_empty() {
            let cand_stem_lower = file_stem(&cand_lower);
            for (imp_path, imp_last) in &self.imports {
                if cand_lower.contains(imp_path.as_str())
                    || (!cand_stem_lower.is_empty() && imp_last == cand_stem_lower)
                {
                    score += 58;
                    break;
                }
            }
        }
        let cur_ext = file_ext(ctx.current_rel_path);
        let cand_ext = file_ext(&cand.relative_path);
        let same_stem = !file_stem(ctx.current_rel_path).is_empty()
            && file_stem(ctx.current_rel_path).eq_ignore_ascii_case(file_stem(&cand.relative_path));
        if same_stem
            && ((is_cpp_header(cur_ext) && is_cpp_source(cand_ext))
                || (is_cpp_source(cur_ext) && is_cpp_header(cand_ext)))
        {
            score += 52;
        } else if same_file && !exact_self {
            score += 36;
        } else if file_dir(&cand.relative_path).eq_ignore_ascii_case(file_dir(ctx.current_rel_path))
        {
            score += 30;
        } else {
            score += shared_dir_depth(file_dir(&cand.relative_path), file_dir(ctx.current_rel_path));
        }
        score += if cand.is_definition { 22 } else { 4 };
        if ctx.qualifier.is_none()
            && matches!(
                cand.kind,
                SymbolKind::Class
                    | SymbolKind::Struct
                    | SymbolKind::Interface
                    | SymbolKind::Record
                    | SymbolKind::Enum
                    | SymbolKind::Trait
            )
        {
            score += 10;
        }
        score
    }
}

pub fn rank_and_finalize(
    candidates: Vec<CandidateSymbol>,
    ctx: &RankingContext<'_>,
    effective_root: &Path,
    limit: usize,
) -> Vec<SymbolMatch> {
    rank_and_finalize_opts(candidates, ctx, effective_root, limit, true)
}

pub fn rank_and_finalize_opts(
    candidates: Vec<CandidateSymbol>,
    ctx: &RankingContext<'_>,
    effective_root: &Path,
    limit: usize,
    load_previews: bool,
) -> Vec<SymbolMatch> {
    let prep = PreparedRankingContext::new(ctx);
    let mut scored: Vec<(i32, CandidateSymbol)> = candidates
        .into_iter()
        .map(|c| {
            let s = prep.score(&c);
            (s, c)
        })
        .collect();

    let cmp = |a: &(i32, CandidateSymbol), b: &(i32, CandidateSymbol)| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.relative_path.cmp(&b.1.relative_path))
            .then_with(|| a.1.line.cmp(&b.1.line))
    };
    let take_n = (limit.saturating_mul(2)).max(16).min(scored.len());
    if scored.len() > take_n {
        scored.select_nth_unstable_by(take_n, cmp);
        scored.truncate(take_n);
    }
    scored.sort_by(cmp);

    // Deduplicate identical (relative_path, line, name) entries
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(limit.min(scored.len()));
    for (score, cand) in scored {
        if !seen.insert((cand.relative_path.clone(), cand.line, cand.name.clone())) {
            continue;
        }
        let preview = if load_previews {
            read_line_preview(effective_root, &cand.relative_path, cand.line)
        } else {
            String::new()
        };
        out.push(SymbolMatch {
            name: cand.name,
            scope: cand.scope,
            kind: cand.kind,
            relative_path: cand.relative_path,
            line: cand.line,
            col: cand.col,
            is_definition: cand.is_definition,
            is_partial: cand.is_partial,
            score,
            preview,
        });
        if out.len() >= limit {
            break;
        }
    }
    out
}
