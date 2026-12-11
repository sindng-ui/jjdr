use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::team::disk_io::schedule_atomic_json_write;

pub const AUTHORED_TRACKER_FILENAME: &str = "authored_prs.json";
pub const MAX_TRACKED_AUTHORED_PRS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackedAuthoredPr {
    pub repo_url: String,
    pub pr_number: u64,
    pub tracked_at_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedAuthoredTracker {
    #[serde(default)]
    items: Vec<TrackedAuthoredPr>,
}

/// Persistent registry of open PRs requested through `jjdr` (`%APPDATA%/jjdr/authored_prs.json`).
/// Guarantees authored PRs pushed beyond page 1 or living on fork/upstream repos survive app
/// restarts, background polling, and transient GitHub API errors until explicitly closed/merged
/// or stripped of all `jjdr` reviewers.
pub struct AuthoredPrTracker {
    path: PathBuf,
    items: Vec<TrackedAuthoredPr>,
}

impl AuthoredPrTracker {
    pub fn load(config_dir: &Path) -> Self {
        let path = config_dir.join(AUTHORED_TRACKER_FILENAME);
        let mut items = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<PersistedAuthoredTracker>(&raw).ok())
            .map(|p| p.items)
            .unwrap_or_default();

        // Normalize and deduplicate on load
        let mut deduped: Vec<TrackedAuthoredPr> = Vec::with_capacity(items.len());
        for mut item in items.drain(..) {
            item.repo_url = item.repo_url.trim().to_ascii_lowercase();
            if item.repo_url.is_empty() || item.pr_number == 0 {
                continue;
            }
            if let Some(existing) = deduped
                .iter_mut()
                .find(|e| e.repo_url == item.repo_url && e.pr_number == item.pr_number)
            {
                if item.tracked_at_ms > existing.tracked_at_ms {
                    existing.tracked_at_ms = item.tracked_at_ms;
                }
            } else {
                deduped.push(item);
            }
        }
        let mut tracker = Self {
            path,
            items: deduped,
        };
        tracker.prune_to_cap();
        tracker
    }

    pub fn track(&mut self, repo_url: &str, pr_number: u64, now_ms: i64) -> bool {
        let norm = repo_url.trim().to_ascii_lowercase();
        if norm.is_empty() || pr_number == 0 {
            return false;
        }
        if let Some(existing) = self
            .items
            .iter_mut()
            .find(|e| e.repo_url == norm && e.pr_number == pr_number)
        {
            if now_ms > existing.tracked_at_ms {
                existing.tracked_at_ms = now_ms;
            }
            return false;
        }
        self.items.push(TrackedAuthoredPr {
            repo_url: norm,
            pr_number,
            tracked_at_ms: now_ms,
        });
        self.prune_to_cap();
        self.save();
        true
    }

    pub fn untrack(&mut self, repo_url: &str, pr_number: u64) -> bool {
        let norm = repo_url.trim().to_ascii_lowercase();
        let before = self.items.len();
        self.items
            .retain(|e| !(e.repo_url == norm && e.pr_number == pr_number));
        if self.items.len() != before {
            self.save();
            true
        } else {
            false
        }
    }

    pub fn list(&self) -> Vec<TrackedAuthoredPr> {
        self.items.clone()
    }

    pub fn watched_repos(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for item in &self.items {
            if !out.iter().any(|r| r == &item.repo_url) {
                out.push(item.repo_url.clone());
            }
        }
        out
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    fn prune_to_cap(&mut self) {
        if self.items.len() > MAX_TRACKED_AUTHORED_PRS {
            self.items
                .sort_by(|a, b| b.tracked_at_ms.cmp(&a.tracked_at_ms));
            self.items.truncate(MAX_TRACKED_AUTHORED_PRS);
        }
    }

    fn save(&self) {
        let payload = PersistedAuthoredTracker {
            items: self.items.clone(),
        };
        if let Ok(json) = serde_json::to_string_pretty(&payload) {
            schedule_atomic_json_write(self.path.clone(), json);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_persists_dedups_untracks_and_caps_at_64() {
        let dir = std::env::temp_dir().join(format!(
            "jjdr_authored_tracker_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut tracker = AuthoredPrTracker::load(&dir);
        assert!(tracker.is_empty());

        assert!(tracker.track("GitHub.Corp.Com/Org/App", 10, 1_000));
        // Duplicate track returns false (no redundant disk write)
        assert!(!tracker.track("github.corp.com/org/app", 10, 2_000));
        assert!(tracker.track("github.corp.com/org/fork-upstream", 25, 3_000));
        assert_eq!(tracker.len(), 2);
        assert_eq!(
            tracker.watched_repos(),
            vec![
                "github.corp.com/org/app".to_string(),
                "github.corp.com/org/fork-upstream".to_string()
            ]
        );

        // Reload from disk verifies persistence
        let mut reloaded = AuthoredPrTracker::load(&dir);
        assert_eq!(reloaded.len(), 2);
        assert!(reloaded.untrack("github.corp.com/org/app", 10));
        assert!(!reloaded.untrack("github.corp.com/org/app", 10));
        assert_eq!(reloaded.len(), 1);

        // Exceed cap -> keeps newest 64 entries
        for i in 1..=80u64 {
            reloaded.track("github.corp.com/org/app", i, 10_000 + i as i64);
        }
        assert_eq!(reloaded.len(), MAX_TRACKED_AUTHORED_PRS);
        assert!(reloaded.list().iter().any(|it| it.pr_number == 80));
        assert!(!reloaded.list().iter().any(|it| it.pr_number == 1));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
