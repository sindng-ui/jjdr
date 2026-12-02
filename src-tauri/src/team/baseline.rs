use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Clock-skew grace window (ms) when seeding the baseline snapshot right after enabling Auto-Review.
/// Any PR already open at enable time whose marker timestamp is at or within 5s of `cutoff_ms`
/// is captured into `skipped_keys` so pre-enable review requests never flood the reviewer.
pub const BASELINE_CLOCK_SKEW_GRACE_MS: i64 = 5_000;

const MAX_SKIPPED_KEYS: usize = 2_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct BaselineFile {
    #[serde(default)]
    enabled_since_ms: i64,
    #[serde(default)]
    cutoff_ms: i64,
    #[serde(default)]
    seeded_repos: Vec<String>,
    #[serde(default)]
    skipped_keys: Vec<String>,
}

/// Persistent baseline of pre-existing `(repo_url, pr_number, head_sha)` review requests
/// captured the first time each repository is polled after Auto-Review is enabled.
/// Stored at `%APPDATA%/jjdr/auto_review_baseline.json` so restarts never replay pre-enable PRs.
pub struct AutoReviewBaselineStore {
    path: PathBuf,
    enabled_since_ms: i64,
    cutoff_ms: i64,
    seeded_repos: HashSet<String>,
    skipped_keys: HashSet<String>,
}

pub fn make_baseline_key(repo_url: &str, pr_number: u64, head_sha: &str) -> String {
    format!(
        "{}#{}@{}",
        repo_url.trim().to_ascii_lowercase(),
        pr_number,
        head_sha.trim().to_ascii_lowercase()
    )
}

impl AutoReviewBaselineStore {
    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join("auto_review_baseline.json");
        let parsed = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<BaselineFile>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            enabled_since_ms: parsed.enabled_since_ms,
            cutoff_ms: parsed.cutoff_ms,
            seeded_repos: parsed.seeded_repos.into_iter().collect(),
            skipped_keys: parsed.skipped_keys.into_iter().collect(),
        }
    }

    /// Ensure the baseline state matches the active `enabled_since_ms` session.
    /// Returns the effective `cutoff_ms` to use for timestamp gating.
    pub fn ensure_session(&mut self, enabled_since_ms: Option<i64>, now_ms: i64) -> i64 {
        let session_key = enabled_since_ms.unwrap_or(0);
        if self.enabled_since_ms != session_key || self.cutoff_ms == 0 {
            self.enabled_since_ms = session_key;
            self.cutoff_ms = if session_key > 0 { session_key } else { now_ms };
            self.seeded_repos.clear();
            self.skipped_keys.clear();
            self.persist();
        }
        self.cutoff_ms
    }

    pub fn is_repo_seeded(&self, repo_url: &str) -> bool {
        self.seeded_repos
            .contains(&repo_url.trim().to_ascii_lowercase())
    }

    pub fn record_skipped(&mut self, repo_url: &str, pr_number: u64, head_sha: &str) {
        if self.skipped_keys.len() >= MAX_SKIPPED_KEYS {
            return;
        }
        self.skipped_keys
            .insert(make_baseline_key(repo_url, pr_number, head_sha));
    }

    pub fn mark_repo_seeded(&mut self, repo_url: &str) {
        self.seeded_repos
            .insert(repo_url.trim().to_ascii_lowercase());
        self.persist();
    }

    pub fn is_skipped(&self, repo_url: &str, pr_number: u64, head_sha: &str) -> bool {
        self.skipped_keys
            .contains(&make_baseline_key(repo_url, pr_number, head_sha))
    }

    fn persist(&self) {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let mut seeded_repos: Vec<String> = self.seeded_repos.iter().cloned().collect();
        seeded_repos.sort();
        let mut skipped_keys: Vec<String> = self.skipped_keys.iter().cloned().collect();
        skipped_keys.sort();
        let payload = BaselineFile {
            enabled_since_ms: self.enabled_since_ms,
            cutoff_ms: self.cutoff_ms,
            seeded_repos,
            skipped_keys,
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

    #[test]
    fn persists_baseline_and_resets_when_re_enabled() {
        let dir = std::env::temp_dir().join(format!(
            "jjdr_baseline_test_{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = fs::create_dir_all(&dir);

        {
            let mut store = AutoReviewBaselineStore::load(&dir);
            let cutoff = store.ensure_session(Some(1_000_000), 1_000_050);
            assert_eq!(cutoff, 1_000_000);
            assert!(!store.is_repo_seeded("github.com/org/app"));
            store.record_skipped("github.com/org/app", 12, "SHA_OLD");
            store.mark_repo_seeded("github.com/org/app");
        }

        // Reload from disk with the same enabled_since_ms -> preserved
        {
            let mut reloaded = AutoReviewBaselineStore::load(&dir);
            let cutoff = reloaded.ensure_session(Some(1_000_000), 2_000_000);
            assert_eq!(cutoff, 1_000_000);
            assert!(reloaded.is_repo_seeded("github.com/org/app"));
            assert!(reloaded.is_skipped("github.com/org/app", 12, "sha_old"));
            assert!(!reloaded.is_skipped("github.com/org/app", 12, "sha_new"));

            // Re-enabling Auto-Review at a later timestamp resets the baseline cleanly
            let new_cutoff = reloaded.ensure_session(Some(3_000_000), 3_000_010);
            assert_eq!(new_cutoff, 3_000_000);
            assert!(!reloaded.is_repo_seeded("github.com/org/app"));
            assert!(!reloaded.is_skipped("github.com/org/app", 12, "sha_old"));
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
