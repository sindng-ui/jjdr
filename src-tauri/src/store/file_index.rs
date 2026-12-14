use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

use tokio::sync::{Mutex, RwLock};

use crate::git::inspect::normalize_path;

pub use super::file_matcher::{
    fuzzy_score_path, scan_directory_files, score_and_collect, FileMatchItem, FileSearchResult,
};

const MAX_CACHED_PROJECTS: usize = 6;
const MAX_CACHED_WORKTREE_DELTAS: usize = 8;
const BASE_TTL: Duration = Duration::from_secs(90);
const DELTA_TTL: Duration = Duration::from_secs(25);

pub struct WorktreeDelta {
    pub added: Arc<Vec<String>>,
    pub removed: Arc<HashSet<String>>,
    updated_at: Instant,
}

struct ProjectFileCacheEntry {
    repo_path: String,
    base_files: Arc<Vec<String>>,
    updated_at: Instant,
    last_accessed: AtomicU64,
    worktree_deltas: HashMap<String, WorktreeDelta>,
}

/// Memory-efficient LRU file index:
/// - Lazily warms only projects the user has actually focused.
/// - Stores one shared `base_files` list per project and `Arc`-shared `added/removed` deltas
///   for sibling worktrees of the same project (zero per-keystroke clones).
pub struct FileIndexStore {
    entries: RwLock<HashMap<String, ProjectFileCacheEntry>>,
    inflight: Mutex<HashSet<String>>,
    base_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl FileIndexStore {
    pub fn new() -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
            inflight: Mutex::new(HashSet::new()),
            base_locks: Mutex::new(HashMap::new()),
        }
    }

    async fn project_base_lock(&self, project_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.base_locks.lock().await;
        if guard.len() > 64 && !guard.contains_key(project_id) {
            guard.retain(|_, v| Arc::strong_count(v) > 1);
        }
        guard
            .entry(project_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn warm_background(
        self: &Arc<Self>,
        project_id: String,
        repo_path: String,
        worktree_path: Option<String>,
    ) {
        let store = self.clone();
        tokio::spawn(async move {
            let norm_repo = normalize_path(&repo_path);
            let norm_wt = worktree_path
                .as_deref()
                .map(normalize_path)
                .filter(|p| !p.is_empty() && p != &norm_repo);

            {
                let guard = store.entries.read().await;
                if let Some(entry) = guard.get(&project_id) {
                    let base_fresh = entry.updated_at.elapsed() < BASE_TTL;
                    let delta_fresh = match &norm_wt {
                        None => true,
                        Some(wt_key) => entry
                            .worktree_deltas
                            .get(wt_key)
                            .map(|d| d.updated_at.elapsed() < DELTA_TTL)
                            .unwrap_or(false),
                    };
                    if base_fresh && delta_fresh {
                        return;
                    }
                }
            }

            let lock_key = format!("{}::{}", project_id, norm_wt.as_deref().unwrap_or("base"));
            {
                let mut inflight = store.inflight.lock().await;
                if !inflight.insert(lock_key.clone()) {
                    return;
                }
            }

            let _ = store
                .ensure_indexed(&project_id, &repo_path, worktree_path.as_deref())
                .await;

            store.inflight.lock().await.remove(&lock_key);
        });
    }

    pub async fn search(
        self: &Arc<Self>,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
        query: &str,
        limit: usize,
        use_regex: bool,
    ) -> Result<FileSearchResult, String> {
        let effective_root = worktree_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(repo_path);
        let norm_repo = normalize_path(repo_path);
        let norm_wt = {
            let n = normalize_path(effective_root);
            if n == norm_repo {
                None
            } else {
                Some(n)
            }
        };

        let mut from_cache = false;
        let snapshot: Option<(
            Arc<Vec<String>>,
            Option<(Arc<Vec<String>>, Arc<HashSet<String>>)>,
            bool,
        )> = {
            let guard = self.entries.read().await;
            if let Some(entry) = guard.get(project_id) {
                entry.last_accessed.store(now_epoch_ms(), Ordering::Relaxed);
                let base_stale = entry.updated_at.elapsed() >= BASE_TTL;
                match &norm_wt {
                    None => {
                        from_cache = true;
                        Some((entry.base_files.clone(), None, base_stale))
                    }
                    Some(wt_key) => {
                        if let Some(delta) = entry.worktree_deltas.get(wt_key) {
                            from_cache = true;
                            let delta_stale = base_stale || delta.updated_at.elapsed() >= DELTA_TTL;
                            Some((
                                entry.base_files.clone(),
                                Some((delta.added.clone(), delta.removed.clone())),
                                delta_stale,
                            ))
                        } else {
                            None
                        }
                    }
                }
            } else {
                None
            }
        };

        let (base_files, delta_opt) = match snapshot {
            Some((base, delta, stale)) => {
                if stale {
                    self.warm_background(
                        project_id.to_string(),
                        repo_path.to_string(),
                        worktree_path.map(String::from),
                    );
                }
                (base, delta)
            }
            None => {
                self.ensure_indexed(project_id, repo_path, worktree_path)
                    .await?;
                let guard = self.entries.read().await;
                let entry = guard
                    .get(project_id)
                    .ok_or_else(|| "Failed to load file index".to_string())?;
                let delta = norm_wt.as_ref().and_then(|k| {
                    entry
                        .worktree_deltas
                        .get(k)
                        .map(|d| (d.added.clone(), d.removed.clone()))
                });
                (entry.base_files.clone(), delta)
            }
        };

        let limit = limit.clamp(1, 200);
        let query_owned = query.to_string();
        let collected = tokio::task::spawn_blocking(move || {
            let delta_ref = delta_opt
                .as_ref()
                .map(|(a, r)| (a.as_slice(), r.as_ref()));
            score_and_collect(&base_files, delta_ref, &query_owned, limit, use_regex)
        })
        .await
        .map_err(|e| format!("File search worker failed: {}", e))?;

        Ok(FileSearchResult {
            root_path: effective_root.to_string(),
            total_indexed: collected.total_indexed,
            matches: collected.matches,
            from_cache,
            match_mode: collected.match_mode,
            regex_error: collected.regex_error,
        })
    }

    pub async fn stats(&self) -> (usize, usize) {
        let map = self.entries.read().await;
        let projects = map.len();
        let files: usize = map.values().map(|e| e.base_files.len()).sum();
        (projects, files)
    }

    pub async fn evict_project(&self, project_id: &str) {
        self.entries.write().await.remove(project_id);
    }

    pub async fn evict_worktree(&self, project_id: &str, norm_wt: &str) {
        let mut guard = self.entries.write().await;
        if let Some(entry) = guard.get_mut(project_id) {
            entry.worktree_deltas.remove(norm_wt);
        }
    }

    async fn ensure_indexed(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
    ) -> Result<(), String> {
        let norm_repo = normalize_path(repo_path);
        let need_base = {
            let guard = self.entries.read().await;
            guard
                .get(project_id)
                .map(|e| {
                    e.updated_at.elapsed() >= BASE_TTL || normalize_path(&e.repo_path) != norm_repo
                })
                .unwrap_or(true)
        };

        if need_base {
            let base_lock = self.project_base_lock(project_id).await;
            let _base_guard = base_lock.lock().await;
            let still_need_base = {
                let guard = self.entries.read().await;
                guard
                    .get(project_id)
                    .map(|e| {
                        e.updated_at.elapsed() >= BASE_TTL
                            || normalize_path(&e.repo_path) != norm_repo
                    })
                    .unwrap_or(true)
            };
            if still_need_base {
                let files = scan_directory_files(repo_path).await?;
                let now = Instant::now();
                let mut guard = self.entries.write().await;
                let preserved_deltas = guard
                    .remove(project_id)
                    .filter(|prev| normalize_path(&prev.repo_path) == norm_repo)
                    .map(|prev| {
                        prev.worktree_deltas
                            .into_iter()
                            .filter(|(_, d)| d.updated_at.elapsed() < DELTA_TTL)
                            .collect()
                    })
                    .unwrap_or_default();
                guard.insert(
                    project_id.to_string(),
                    ProjectFileCacheEntry {
                        repo_path: repo_path.to_string(),
                        base_files: Arc::new(files),
                        updated_at: now,
                        last_accessed: AtomicU64::new(now_epoch_ms()),
                        worktree_deltas: preserved_deltas,
                    },
                );
                evict_lru_if_needed(&mut guard, project_id);
            }
        }

        if let Some(wt_path) = worktree_path.filter(|s| !s.trim().is_empty()) {
            let norm_wt = normalize_path(wt_path);
            if norm_wt != norm_repo {
                let base_files_opt = {
                    let guard = self.entries.read().await;
                    guard.get(project_id).map(|e| e.base_files.clone())
                };
                if let Some(base_files) = base_files_opt {
                    let wt_files = scan_directory_files(wt_path).await?;
                    let delta = tokio::task::spawn_blocking(move || {
                        compute_worktree_delta(&base_files, wt_files)
                    })
                    .await
                    .map_err(|e| format!("Delta worker failed: {}", e))?;
                    let mut guard = self.entries.write().await;
                    if let Some(entry) = guard.get_mut(project_id) {
                        entry.last_accessed.store(now_epoch_ms(), Ordering::Relaxed);
                        if !entry.worktree_deltas.contains_key(&norm_wt)
                            && entry.worktree_deltas.len() >= MAX_CACHED_WORKTREE_DELTAS
                        {
                            if let Some(oldest) = entry
                                .worktree_deltas
                                .iter()
                                .min_by_key(|(_, d)| d.updated_at)
                                .map(|(k, _)| k.clone())
                            {
                                entry.worktree_deltas.remove(&oldest);
                            }
                        }
                        entry.worktree_deltas.insert(norm_wt, delta);
                    }
                }
            }
        }

        Ok(())
    }
}

fn evict_lru_if_needed(map: &mut HashMap<String, ProjectFileCacheEntry>, keep_id: &str) {
    while map.len() > MAX_CACHED_PROJECTS {
        let oldest = map
            .iter()
            .filter(|(k, _)| k.as_str() != keep_id)
            .min_by_key(|(_, v)| v.last_accessed.load(Ordering::Relaxed))
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest {
            map.remove(&k);
        } else {
            break;
        }
    }
}

pub fn compute_worktree_delta(
    base_files: &[String],
    mut wt_files: Vec<String>,
) -> WorktreeDelta {
    wt_files.sort_unstable();
    wt_files.dedup();

    let mut added = Vec::new();
    for f in &wt_files {
        if base_files.binary_search(f).is_err() {
            added.push(f.clone());
        }
    }
    let mut removed = HashSet::new();
    for base_f in base_files {
        if wt_files.binary_search(base_f).is_err() {
            removed.insert(base_f.clone());
        }
    }
    WorktreeDelta {
        added: Arc::new(added),
        removed: Arc::new(removed),
        updated_at: Instant::now(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_minimal_delta_for_sibling_worktree() {
        let base: Vec<String> = ["README.md", "src/App.tsx", "src/old.ts"]
            .into_iter()
            .map(String::from)
            .collect();
        let wt = vec![
            "README.md".into(),
            "src/App.tsx".into(),
            "src/new_feature.ts".into(),
        ];
        let delta = compute_worktree_delta(&base, wt);
        assert_eq!(delta.added.as_slice(), &["src/new_feature.ts".to_string()]);
        assert!(delta.removed.contains("src/old.ts"));
        assert_eq!(delta.removed.len(), 1);
    }
}
