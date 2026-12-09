use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

const MAX_PR_MARKER_LOCKS: usize = 64;

/// Return a bounded per-PR async mutex to serialize concurrent PR body marker
/// read-modify-write sequences (`submit`, `rerequest`, `cancel`) on the same PR.
pub(crate) fn pr_marker_lock(norm_repo: &str, pr_number: u64) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<(String, u64), Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    let map_lock = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (norm_repo.to_ascii_lowercase(), pr_number);
    let mut guard = map_lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = guard.get(&key) {
        return Arc::clone(existing);
    }
    if guard.len() >= MAX_PR_MARKER_LOCKS {
        // Evict idle locks that have no active external holders
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    let entry = Arc::new(tokio::sync::Mutex::new(()));
    guard.insert(key, Arc::clone(&entry));
    entry
}
