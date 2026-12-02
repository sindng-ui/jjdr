use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Bounded cap on persisted dismissed `(repo, pr, sha) -> marker_ts` entries (~25KB max on disk).
pub const MAX_DISMISSED_ENTRIES: usize = 500;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DismissedFile {
    #[serde(default)]
    entries: HashMap<String, i64>,
}

pub fn make_dismissed_key(repo_url: &str, pr_number: u64, head_sha: &str) -> String {
    format!(
        "{}#{}#{}",
        repo_url.trim().to_ascii_lowercase(),
        pr_number,
        head_sha.trim().to_ascii_lowercase()
    )
}

/// Persistent disk store (`%APPDATA%/jjdr/auto_review_dismissed.json`) tracking locally cancelled
/// or history-deleted `(repo_url, pr_number, head_sha)` items along with the request timestamp
/// (`requested_at_ms`) they were dismissed at.
///
/// - Prevents `Delete`/`Clear` of Completed history from re-triggering old `gh pr comment` PRs.
/// - Survives app restarts so locally cancelled reviews don't suddenly re-run after reboot.
/// - Automatically unblocks when the PR author explicitly re-requests the reviewer with a newer
///   `requested_at_ms > dismissed_ts`.
pub struct DismissedReviewStore {
    path: PathBuf,
    entries: HashMap<String, i64>,
}

impl DismissedReviewStore {
    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join("auto_review_dismissed.json");
        let parsed = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<DismissedFile>(&raw).ok())
            .unwrap_or_default();
        let mut store = Self {
            path,
            entries: parsed.entries,
        };
        store.prune_if_needed();
        store
    }

    /// Returns true if `(repo_url, pr_number, head_sha)` was dismissed at or after `requested_at_ms`.
    /// When the author later re-requests with a strictly newer `requested_at_ms > dismissed_ts`,
    /// returns `false` so the explicit re-request is honored.
    pub fn is_dismissed(
        &self,
        repo_url: &str,
        pr_number: u64,
        head_sha: &str,
        requested_at_ms: i64,
    ) -> bool {
        let key = make_dismissed_key(repo_url, pr_number, head_sha);
        let Some(&dismissed_ts) = self.entries.get(&key) else {
            return false;
        };
        if requested_at_ms <= 0 {
            return true;
        }
        requested_at_ms <= dismissed_ts
    }

    /// Record a local cancellation or history deletion at `dismissed_ts_ms`.
    pub fn record(
        &mut self,
        repo_url: &str,
        pr_number: u64,
        head_sha: &str,
        dismissed_ts_ms: i64,
    ) {
        let key = make_dismissed_key(repo_url, pr_number, head_sha);
        let effective = dismissed_ts_ms.max(1);
        let entry = self.entries.entry(key).or_insert(effective);
        if effective > *entry {
            *entry = effective;
        }
        self.prune_if_needed();
        self.persist();
    }

    pub fn clear(&mut self, repo_url: &str, pr_number: u64, head_sha: &str) {
        let key = make_dismissed_key(repo_url, pr_number, head_sha);
        if self.entries.remove(&key).is_some() {
            self.persist();
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn prune_if_needed(&mut self) {
        if self.entries.len() <= MAX_DISMISSED_ENTRIES {
            return;
        }
        let mut pairs: Vec<(i64, String)> = self
            .entries
            .iter()
            .map(|(k, &ts)| (ts, k.clone()))
            .collect();
        pairs.sort_by_key(|(ts, _)| *ts);
        let drop_count = self.entries.len() - MAX_DISMISSED_ENTRIES;
        for (_, key) in pairs.into_iter().take(drop_count) {
            self.entries.remove(&key);
        }
    }

    fn persist(&self) {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let payload = DismissedFile {
            entries: self.entries.clone(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&payload) {
            let tmp_path = self.path.with_extension("json.tmp");
            if fs::write(&tmp_path, &json).is_ok() {
                if fs::rename(&tmp_path, &self.path).is_err() {
                    let _ = fs::write(&self.path, &json);
                    let _ = fs::remove_file(&tmp_path);
                }
            } else {
                let _ = fs::write(&self.path, &json);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn persists_dismissed_timestamps_and_unblocks_newer_rerequests() {
        let dir = std::env::temp_dir().join(format!("jjdr_dismissed_test_{}", Uuid::new_v4()));
        {
            let mut store = DismissedReviewStore::load(&dir);
            store.record("github.corp.com/org/app", 42, "SHA_V1", 10_000);
            assert!(store.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 10_000));
            assert!(store.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 9_500));
            // Explicit author re-request with newer marker timestamp unblocks automatically!
            assert!(!store.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 10_001));
            // Different SHA is unaffected
            assert!(!store.is_dismissed("github.corp.com/org/app", 42, "sha_v2", 10_000));
        }

        // Reload from disk verifies persistence across restarts
        let mut reloaded = DismissedReviewStore::load(&dir);
        assert!(reloaded.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 10_000));
        assert!(!reloaded.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 15_000));

        reloaded.clear("github.corp.com/org/app", 42, "sha_v1");
        assert!(!reloaded.is_dismissed("github.corp.com/org/app", 42, "sha_v1", 10_000));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enforces_bounded_entry_cap_evicting_oldest() {
        let dir = std::env::temp_dir().join(format!("jjdr_dismissed_cap_{}", Uuid::new_v4()));
        let mut store = DismissedReviewStore::load(&dir);
        for i in 0..(MAX_DISMISSED_ENTRIES + 10) {
            store.record("github.corp.com/org/app", i as u64, "sha", (i + 1) as i64);
        }
        assert_eq!(store.len(), MAX_DISMISSED_ENTRIES);
        // Oldest entry (pr 0, ts 1) should be evicted while newest survives
        assert!(!store.is_dismissed("github.corp.com/org/app", 0, "sha", 1));
        assert!(store.is_dismissed(
            "github.corp.com/org/app",
            (MAX_DISMISSED_ENTRIES + 9) as u64,
            "sha",
            (MAX_DISMISSED_ENTRIES + 10) as i64
        ));
        let _ = fs::remove_dir_all(&dir);
    }
}
