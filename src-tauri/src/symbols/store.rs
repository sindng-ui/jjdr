use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::{Mutex, RwLock};

use crate::git::inspect::normalize_path;
use crate::store::file_index::scan_directory_files;
use crate::symbols::cache::{clear_disk_cache_dir, measure_disk_cache, repo_cache_path};
use crate::symbols::indexer::{build_project_index_blocking, build_worktree_delta_async};
use crate::symbols::interner::StringInterner;
use crate::symbols::parser::{
    detect_symbol_lang, ReusableSymbolParser, MAX_INDEXABLE_FILE_BYTES,
};
use crate::symbols::ranking::{
    rank_and_finalize_opts, CandidateSymbol, RankingContext,
};
use crate::symbols::types::{
    CompactSymbol, SymbolCacheStats, SymbolIndexProgress, SymbolIndexStatus, SymbolKind,
    SymbolMatch,
};

pub use crate::symbols::indexer::{
    compute_file_outline, resolve_companion_file, resolve_import_or_include_file,
    resolve_include_file,
};

/// Keep at most 2 large projects (e.g. C# 20k + C++ 10k) resident in RAM at once.
const MAX_RAM_PROJECTS: usize = 2;
/// Refresh worktree dirty delta if older than 25s.
const WORKTREE_DELTA_TTL: Duration = Duration::from_secs(25);

pub(crate) fn now_epoch_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) struct WorktreeSymbolDelta {
    pub overridden_files: HashSet<String>,
    pub deleted_files: HashSet<String>,
    pub symbols_by_name: HashMap<String, Vec<CandidateSymbol>>,
    pub updated_at: Instant,
}

pub(crate) struct ProjectSymbolIndex {
    pub(crate) repo_path: String,
    pub(crate) interner: StringInterner,
    pub(crate) symbols: Vec<CompactSymbol>,
    pub(crate) by_name: HashMap<u32, Vec<u32>>,
    pub(crate) estimated_ram_bytes: u64,
    pub(crate) last_accessed: AtomicU64,
    pub(crate) worktree_deltas: std::sync::RwLock<HashMap<String, WorktreeSymbolDelta>>,
}

impl ProjectSymbolIndex {
    pub(crate) fn from_parts(
        repo_path: String,
        mut interner: StringInterner,
        file_count: usize,
        mut symbols: Vec<CompactSymbol>,
    ) -> Self {
        symbols.shrink_to_fit();
        let mut by_name: HashMap<u32, Vec<u32>> = HashMap::with_capacity(interner.len() / 3 + 16);
        let mut symbol_name_ids: HashSet<u32> = HashSet::with_capacity(interner.len() / 3 + 16);

        for (idx, sym) in symbols.iter().enumerate() {
            by_name.entry(sym.name_id).or_default().push(idx as u32);
            symbol_name_ids.insert(sym.name_id);
        }
        for vec in by_name.values_mut() {
            vec.shrink_to_fit();
        }
        by_name.shrink_to_fit();

        // Drop file paths & scope duplicates from interner reverse map (~40% RAM savings)
        interner.freeze_for_lookup(&symbol_name_ids);

        let sym_bytes = (symbols.capacity() * std::mem::size_of::<CompactSymbol>()) as u64;
        let inv_bytes = (by_name.capacity() * 32 + symbols.len() * 4) as u64;
        let file_bytes = (file_count * 8) as u64;
        let estimated_ram_bytes = interner.estimated_bytes() + sym_bytes + inv_bytes + file_bytes;

        Self {
            repo_path,
            interner,
            symbols,
            by_name,
            estimated_ram_bytes,
            last_accessed: AtomicU64::new(now_epoch_millis()),
            worktree_deltas: std::sync::RwLock::new(HashMap::new()),
        }
    }
}

pub type ProgressCallback = Arc<dyn Fn(SymbolIndexProgress) + Send + Sync>;

struct CurrentFileContextCache {
    abs_path: String,
    mtime_secs: u64,
    includes: Vec<String>,
    usings: Vec<String>,
    imports: Vec<String>,
}

const MAX_FILE_CTX_CACHE: usize = 16;

pub struct SymbolIndexStore {
    cache_dir: PathBuf,
    pub(crate) entries: RwLock<HashMap<String, Arc<ProjectSymbolIndex>>>,
    statuses: RwLock<HashMap<String, SymbolIndexStatus>>,
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    inflight_deltas: Mutex<HashMap<String, Arc<tokio::sync::Notify>>>,
    last_file_ctx: Mutex<Vec<CurrentFileContextCache>>,
}

impl SymbolIndexStore {
    pub fn new(local_dir: &Path) -> Self {
        let cache_dir = local_dir.join("symbol_cache");
        let _ = std::fs::create_dir_all(&cache_dir);
        Self {
            cache_dir,
            entries: RwLock::new(HashMap::new()),
            statuses: RwLock::new(HashMap::new()),
            active_jobs: Mutex::new(HashMap::new()),
            inflight_deltas: Mutex::new(HashMap::new()),
            last_file_ctx: Mutex::new(Vec::with_capacity(MAX_FILE_CTX_CACHE)),
        }
    }

    pub async fn get_status(&self, project_id: &str) -> SymbolIndexStatus {
        if let Some(st) = self.statuses.read().await.get(project_id) {
            return st.clone();
        }
        SymbolIndexStatus {
            project_id: project_id.to_string(),
            state: "idle".to_string(),
            indexed_files: 0,
            total_files: 0,
            symbol_count: 0,
            from_cache: false,
            estimated_ram_bytes: 0,
            elapsed_ms: 0,
            error: None,
        }
    }

    pub async fn cache_stats(&self) -> SymbolCacheStats {
        let entries = self.entries.read().await;
        let ram_projects = entries.len();
        let ram_symbols: usize = entries.values().map(|e| e.symbols.len()).sum();
        let ram_estimated_bytes: u64 = entries.values().map(|e| e.estimated_ram_bytes).sum();
        drop(entries);

        let active_jobs = self.active_jobs.lock().await.len();
        let cache_dir = self.cache_dir.clone();
        let (disk_cache_files, disk_cache_bytes) =
            tokio::task::spawn_blocking(move || measure_disk_cache(&cache_dir))
                .await
                .unwrap_or((0, 0));

        SymbolCacheStats {
            ram_projects,
            ram_symbols,
            ram_estimated_bytes,
            disk_cache_files,
            disk_cache_bytes,
            active_jobs,
        }
    }

    /// Cancel any active indexing job for `project_id` and evict it from RAM & status cache.
    pub async fn evict_project(&self, project_id: &str) {
        if let Some(token) = self.active_jobs.lock().await.remove(project_id) {
            token.store(true, Ordering::SeqCst);
        }
        self.entries.write().await.remove(project_id);
        self.statuses.write().await.remove(project_id);
        self.last_file_ctx.lock().await.clear();
    }

    /// Evict projects that have been idle in RAM longer than `max_idle_ms` (reclaims RAM when using core ADE only).
    /// Zero-cost instant return when no symbol indices are loaded.
    pub async fn evict_idle_projects(&self, max_idle_ms: u64) -> usize {
        {
            let entries = self.entries.read().await;
            if entries.is_empty() {
                return 0;
            }
        }
        let now = now_epoch_millis();
        let mut evicted_ids = Vec::new();
        let became_empty = {
            let mut entries = self.entries.write().await;
            entries.retain(|id, idx| {
                let last = idx.last_accessed.load(Ordering::Relaxed);
                if now.saturating_sub(last) >= max_idle_ms {
                    evicted_ids.push(id.clone());
                    false
                } else {
                    true
                }
            });
            entries.is_empty()
        };
        if !evicted_ids.is_empty() {
            let mut statuses = self.statuses.write().await;
            for id in &evicted_ids {
                statuses.remove(id);
            }
        }
        if became_empty {
            self.last_file_ctx.lock().await.clear();
            crate::symbols::type_infer::clear_type_infer_cache();
        }
        evicted_ids.len()
    }

    /// Evict a deleted worktree's dirty delta from RAM.
    pub async fn evict_worktree(&self, project_id: &str, norm_wt: &str) {
        let entries = self.entries.read().await;
        if let Some(entry) = entries.get(project_id) {
            if let Ok(mut deltas) = entry.worktree_deltas.write() {
                deltas.remove(norm_wt);
            }
        }
    }

    /// Cancel all background jobs, evict RAM immediately, and optionally delete disk cache files.
    pub async fn clear_cache(&self, clear_disk: bool) {
        {
            let mut jobs = self.active_jobs.lock().await;
            for (_, token) in jobs.drain() {
                token.store(true, Ordering::SeqCst);
            }
        }
        self.entries.write().await.clear();
        self.statuses.write().await.clear();
        self.last_file_ctx.lock().await.clear();
        crate::symbols::type_infer::clear_type_infer_cache();

        if clear_disk {
            let cache_dir = self.cache_dir.clone();
            let _ = tokio::task::spawn_blocking(move || clear_disk_cache_dir(&cache_dir)).await;
        }
    }

    /// Trigger lazy background symbol indexing for a single project (called when Settings ON + Ctrl+P opens).
    pub async fn warm_project(
        self: &Arc<Self>,
        project_id: String,
        repo_path: String,
        worktree_path: Option<String>,
        on_progress: Option<ProgressCallback>,
    ) -> SymbolIndexStatus {
        let norm_repo = normalize_path(&repo_path);

        // If already in RAM for the same repo, refresh LRU touch & optional worktree delta only
        {
            let entries = self.entries.read().await;
            if let Some(entry) = entries.get(&project_id) {
                if normalize_path(&entry.repo_path) == norm_repo {
                    entry.last_accessed.store(now_epoch_millis(), Ordering::Relaxed);
                    let status = self.get_status(&project_id).await;
                    drop(entries);
                    if let Some(wt) = worktree_path {
                        let store = self.clone();
                        let pid = project_id.clone();
                        let rp = repo_path.clone();
                        tokio::spawn(async move {
                            let _ = store.ensure_worktree_delta(&pid, &rp, &wt).await;
                        });
                    }
                    return status;
                }
            }
        }

        // Prevent duplicate concurrent indexing jobs for the same project
        let cancel_flag = {
            let mut jobs = self.active_jobs.lock().await;
            if jobs.contains_key(&project_id) {
                return self.get_status(&project_id).await;
            }
            let flag = Arc::new(AtomicBool::new(false));
            jobs.insert(project_id.clone(), flag.clone());
            flag
        };

        let initial_status = SymbolIndexStatus {
            project_id: project_id.clone(),
            state: "loading_cache".to_string(),
            indexed_files: 0,
            total_files: 0,
            symbol_count: 0,
            from_cache: false,
            estimated_ram_bytes: 0,
            elapsed_ms: 0,
            error: None,
        };
        self.update_status(&project_id, initial_status.clone(), on_progress.as_ref())
            .await;

        let store = self.clone();
        let pid = project_id.clone();
        let rp = repo_path.clone();
        let wt_opt = worktree_path.clone();

        tokio::spawn(async move {
            let started = Instant::now();
            let all_files = scan_directory_files(&rp).await.unwrap_or_default();
            let cache_path = repo_cache_path(&store.cache_dir, &normalize_path(&rp));
            let pid_worker = pid.clone();
            let rp_worker = rp.clone();
            let flag_worker = cancel_flag.clone();
            let cb_worker = on_progress.clone();

            let build_res = tokio::task::spawn_blocking(move || {
                build_project_index_blocking(
                    &pid_worker,
                    &rp_worker,
                    all_files,
                    &cache_path,
                    &flag_worker,
                    cb_worker,
                )
            })
            .await;

            store.active_jobs.lock().await.remove(&pid);

            if cancel_flag.load(Ordering::SeqCst) {
                let st = SymbolIndexStatus {
                    project_id: pid.clone(),
                    state: "cancelled".to_string(),
                    indexed_files: 0,
                    total_files: 0,
                    symbol_count: 0,
                    from_cache: false,
                    estimated_ram_bytes: 0,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    error: None,
                };
                store.update_status(&pid, st, on_progress.as_ref()).await;
                return;
            }

            match build_res {
                Ok(Ok(outcome)) => {
                    let sym_count = outcome.index.symbols.len();
                    let ram_bytes = outcome.index.estimated_ram_bytes;
                    let total_files = outcome.total_files;
                    let from_cache = outcome.from_cache;

                    let evicted_ids = {
                        let mut entries = store.entries.write().await;
                        entries.insert(pid.clone(), Arc::new(outcome.index));
                        evict_lru_projects(&mut entries, &pid)
                    };
                    if !evicted_ids.is_empty() {
                        let mut statuses = store.statuses.write().await;
                        for eid in evicted_ids {
                            statuses.remove(&eid);
                        }
                    }

                    if let Some(wt) = wt_opt {
                        let _ = store.ensure_worktree_delta(&pid, &rp, &wt).await;
                    }

                    let st = SymbolIndexStatus {
                        project_id: pid.clone(),
                        state: "ready".to_string(),
                        indexed_files: total_files,
                        total_files,
                        symbol_count: sym_count,
                        from_cache,
                        estimated_ram_bytes: ram_bytes,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        error: None,
                    };
                    store.update_status(&pid, st, on_progress.as_ref()).await;
                }
                Ok(Err(err_msg)) => {
                    let st = SymbolIndexStatus {
                        project_id: pid.clone(),
                        state: "error".to_string(),
                        indexed_files: 0,
                        total_files: 0,
                        symbol_count: 0,
                        from_cache: false,
                        estimated_ram_bytes: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        error: Some(err_msg),
                    };
                    store.update_status(&pid, st, on_progress.as_ref()).await;
                }
                Err(join_err) => {
                    let st = SymbolIndexStatus {
                        project_id: pid.clone(),
                        state: "error".to_string(),
                        indexed_files: 0,
                        total_files: 0,
                        symbol_count: 0,
                        from_cache: false,
                        estimated_ram_bytes: 0,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        error: Some(format!("Symbol indexer task panicked: {}", join_err)),
                    };
                    store.update_status(&pid, st, on_progress.as_ref()).await;
                }
            }
        });

        initial_status
    }

    async fn update_status(
        &self,
        project_id: &str,
        status: SymbolIndexStatus,
        cb: Option<&ProgressCallback>,
    ) {
        self.statuses
            .write()
            .await
            .insert(project_id.to_string(), status.clone());
        if let Some(callback) = cb {
            callback(status);
        }
    }

    pub(crate) async fn ensure_worktree_delta(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: &str,
    ) -> Result<(), String> {
        let norm_repo = normalize_path(repo_path);
        let norm_wt = normalize_path(worktree_path);
        if norm_wt.is_empty() || norm_wt == norm_repo {
            return Ok(());
        }

        let entry_arc = {
            let entries = self.entries.read().await;
            let Some(entry) = entries.get(project_id) else {
                return Ok(());
            };
            if let Ok(deltas) = entry.worktree_deltas.read() {
                if let Some(delta) = deltas.get(&norm_wt) {
                    if delta.updated_at.elapsed() < WORKTREE_DELTA_TTL {
                        return Ok(());
                    }
                }
            }
            Arc::clone(entry)
        };

        // Deduplicate concurrent delta builds for the same `(project_id, norm_wt)`
        let inflight_key = format!("{}::{}", project_id, norm_wt);
        let notify = {
            let mut map = self.inflight_deltas.lock().await;
            if let Some(existing) = map.get(&inflight_key) {
                let waiter = Arc::clone(existing);
                drop(map);
                waiter.notified().await;
                return Ok(());
            }
            let n = Arc::new(tokio::sync::Notify::new());
            map.insert(inflight_key.clone(), Arc::clone(&n));
            n
        };

        let delta = build_worktree_delta_async(repo_path, worktree_path).await;

        if let Ok(mut deltas) = entry_arc.worktree_deltas.write() {
            if !deltas.contains_key(&norm_wt) && deltas.len() >= 8 {
                if let Some(oldest) = deltas
                    .iter()
                    .min_by_key(|(_, d)| d.updated_at)
                    .map(|(k, _)| k.clone())
                {
                    deltas.remove(&oldest);
                }
            }
            deltas.insert(norm_wt, delta);
        }

        self.inflight_deltas.lock().await.remove(&inflight_key);
        notify.notify_waiters();
        Ok(())
    }

    async fn load_current_file_context(
        &self,
        effective_root_str: &str,
        current_rel_path: &str,
    ) -> (Vec<String>, Vec<String>, Vec<String>) {
        let cur_abs = Path::new(effective_root_str).join(current_rel_path);
        let cur_abs_str = cur_abs.to_string_lossy().to_string();
        let meta = tokio::fs::metadata(&cur_abs).await.ok();
        let cur_size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let cur_mtime = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        {
            let mut guard = self.last_file_ctx.lock().await;
            if let Some(pos) = guard
                .iter()
                .position(|c| c.abs_path == cur_abs_str && c.mtime_secs == cur_mtime)
            {
                let item = guard.remove(pos);
                let triple = (item.includes.clone(), item.usings.clone(), item.imports.clone());
                guard.push(item);
                return triple;
            }
        }

        if cur_size == 0 || cur_size > MAX_INDEXABLE_FILE_BYTES {
            return (Vec::new(), Vec::new(), Vec::new());
        }

        let cur_rel_owned = current_rel_path.replace('\\', "/");
        let cur_abs_parse = cur_abs.clone();
        let parsed_triple = tokio::task::spawn_blocking(move || {
            let Some(lang) = detect_symbol_lang(&cur_rel_owned) else {
                return (Vec::new(), Vec::new(), Vec::new());
            };
            let Ok(bytes) = std::fs::read(&cur_abs_parse) else {
                return (Vec::new(), Vec::new(), Vec::new());
            };
            let mut parser = ReusableSymbolParser::new();
            let parsed = parser.parse(lang, &bytes);
            (parsed.includes, parsed.usings, parsed.imports)
        })
        .await
        .unwrap_or_default();

        let mut guard = self.last_file_ctx.lock().await;
        guard.retain(|c| c.abs_path != cur_abs_str);
        if guard.len() >= MAX_FILE_CTX_CACHE {
            guard.remove(0);
        }
        guard.push(CurrentFileContextCache {
            abs_path: cur_abs_str,
            mtime_secs: cur_mtime,
            includes: parsed_triple.0.clone(),
            usings: parsed_triple.1.clone(),
            imports: parsed_triple.2.clone(),
        });
        parsed_triple
    }

    /// Look up symbol definitions across Base + optional Worktree Dirty Delta, ranked by C#/C++ context.
    #[allow(clippy::too_many_arguments)]
    pub async fn lookup_definitions(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
        current_rel_path: &str,
        current_line: u32,
        symbol_name: &str,
        qualifier: Option<&str>,
        limit: usize,
    ) -> Vec<SymbolMatch> {
        self.lookup_definitions_opts(
            project_id,
            repo_path,
            worktree_path,
            current_rel_path,
            current_line,
            symbol_name,
            qualifier,
            limit,
            true,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn lookup_definitions_opts(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
        current_rel_path: &str,
        current_line: u32,
        symbol_name: &str,
        qualifier: Option<&str>,
        limit: usize,
        load_previews: bool,
    ) -> Vec<SymbolMatch> {
        let trimmed = symbol_name.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }

        let effective_root_str = worktree_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(repo_path);
        let norm_repo = normalize_path(repo_path);
        let norm_wt = {
            let n = normalize_path(effective_root_str);
            if n == norm_repo {
                None
            } else {
                Some(n)
            }
        };

        if let Some(wt_str) = worktree_path {
            let _ = self.ensure_worktree_delta(project_id, repo_path, wt_str).await;
        }

        let (cur_includes, cur_usings, cur_imports) = self
            .load_current_file_context(effective_root_str, current_rel_path)
            .await;

        let entry_arc = {
            let entries = self.entries.read().await;
            entries.get(project_id).cloned()
        };
        let Some(entry) = entry_arc else {
            return Vec::new();
        };
        entry.last_accessed.store(now_epoch_millis(), Ordering::Relaxed);

        let candidates = collect_candidates_for_symbol(&entry, norm_wt.as_deref(), trimmed);
        if candidates.is_empty() {
            return Vec::new();
        }

        let root_path = PathBuf::from(effective_root_str);
        let cur_rel_for_rank = current_rel_path.replace('\\', "/");
        let qual_owned = qualifier.map(|s| s.to_string());
        let cap = limit.clamp(1, 50);

        tokio::task::spawn_blocking(move || {
            let effective_qual = qual_owned.as_deref().map(|raw_q| {
                let abs_cur = root_path.join(&cur_rel_for_rank);
                crate::symbols::type_infer::infer_receiver_type_blocking(
                    &abs_cur,
                    &cur_rel_for_rank,
                    current_line,
                    raw_q,
                )
                .unwrap_or_else(|| raw_q.to_string())
            });
            let ctx = RankingContext {
                current_rel_path: &cur_rel_for_rank,
                current_line,
                qualifier: effective_qual.as_deref(),
                current_includes: &cur_includes,
                current_usings: &cur_usings,
                current_imports: &cur_imports,
            };
            rank_and_finalize_opts(candidates, &ctx, &root_path, cap, load_previews)
        })
        .await
        .unwrap_or_default()
    }

    /// Batch lookup for Outgoing Call Hierarchy (1 worktree delta check, 1 file context load, 1 spawn_blocking).
    #[allow(clippy::too_many_arguments)]
    pub async fn lookup_definitions_batch(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
        current_rel_path: &str,
        queries: Vec<(String, u32)>,
    ) -> Vec<(u32, SymbolMatch)> {
        if queries.is_empty() {
            return Vec::new();
        }
        let effective_root_str = worktree_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(repo_path);
        let norm_repo = normalize_path(repo_path);
        let norm_wt = {
            let n = normalize_path(effective_root_str);
            if n == norm_repo {
                None
            } else {
                Some(n)
            }
        };

        if let Some(wt_str) = worktree_path {
            let _ = self.ensure_worktree_delta(project_id, repo_path, wt_str).await;
        }

        let (cur_includes, cur_usings, cur_imports) = self
            .load_current_file_context(effective_root_str, current_rel_path)
            .await;

        let entry_arc = {
            let entries = self.entries.read().await;
            entries.get(project_id).cloned()
        };
        let Some(entry) = entry_arc else {
            return Vec::new();
        };
        entry.last_accessed.store(now_epoch_millis(), Ordering::Relaxed);

        let root_path = PathBuf::from(effective_root_str);
        let cur_rel_for_rank = current_rel_path.replace('\\', "/");

        tokio::task::spawn_blocking(move || {
            let mut out = Vec::with_capacity(queries.len());
            for (callee, call_line) in queries {
                let candidates = collect_candidates_for_symbol(&entry, norm_wt.as_deref(), &callee);
                if candidates.is_empty() {
                    continue;
                }
                let ctx = RankingContext {
                    current_rel_path: &cur_rel_for_rank,
                    current_line: call_line,
                    qualifier: None,
                    current_includes: &cur_includes,
                    current_usings: &cur_usings,
                    current_imports: &cur_imports,
                };
                if let Some(top) = rank_and_finalize_opts(candidates, &ctx, &root_path, 1, true)
                    .into_iter()
                    .next()
                {
                    out.push((call_line, top));
                }
            }
            out
        })
        .await
        .unwrap_or_default()
    }
}

fn collect_candidates_for_symbol(
    entry: &ProjectSymbolIndex,
    norm_wt: Option<&str>,
    trimmed: &str,
) -> Vec<CandidateSymbol> {
    let mut candidates = Vec::new();
    let deltas_guard = entry.worktree_deltas.read().ok();
    let delta_opt = norm_wt.and_then(|k| deltas_guard.as_ref().and_then(|g| g.get(k)));

    let mut name_ids: Vec<u32> = Vec::new();
    if let Some(exact_id) = entry.interner.lookup(trimmed) {
        name_ids.push(exact_id);
    } else {
        for &nid in entry.by_name.keys() {
            if entry.interner.get(nid).eq_ignore_ascii_case(trimmed) {
                name_ids.push(nid);
            }
        }
    }

    for nid in name_ids {
        if let Some(indices) = entry.by_name.get(&nid) {
            for &sym_idx in indices {
                let sym = entry.symbols[sym_idx as usize];
                let rel = entry.interner.get(sym.file_id);
                if let Some(delta) = delta_opt {
                    if delta.overridden_files.contains(rel) || delta.deleted_files.contains(rel) {
                        continue;
                    }
                }
                candidates.push(CandidateSymbol {
                    name: entry.interner.get(sym.name_id).to_string(),
                    scope: entry.interner.get(sym.scope_id).to_string(),
                    kind: SymbolKind::from_u8(sym.kind),
                    relative_path: rel.to_string(),
                    line: sym.line,
                    col: sym.col,
                    is_definition: sym.is_definition(),
                    is_partial: sym.is_partial(),
                });
            }
        }
    }

    if let Some(delta) = delta_opt {
        if let Some(list) = delta.symbols_by_name.get(trimmed) {
            for c in list {
                candidates.push(CandidateSymbol {
                    name: c.name.clone(),
                    scope: c.scope.clone(),
                    kind: c.kind,
                    relative_path: c.relative_path.clone(),
                    line: c.line,
                    col: c.col,
                    is_definition: c.is_definition,
                    is_partial: c.is_partial,
                });
            }
        }
    }
    candidates
}

fn evict_lru_projects(
    entries: &mut HashMap<String, Arc<ProjectSymbolIndex>>,
    keep_id: &str,
) -> Vec<String> {
    let mut evicted = Vec::new();
    while entries.len() > MAX_RAM_PROJECTS {
        let oldest = entries
            .iter()
            .filter(|(id, _)| id.as_str() != keep_id)
            .min_by_key(|(_, e)| e.last_accessed.load(Ordering::Relaxed))
            .map(|(id, _)| id.clone());
        match oldest {
            Some(evict_id) => {
                entries.remove(&evict_id);
                evicted.push(evict_id);
            }
            None => break,
        }
    }
    evicted
}
