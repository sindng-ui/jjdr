use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::store::team_settings::ReviewModelTier;
use crate::team::disk_io::schedule_atomic_json_write;
use crate::team::marker::JjdrReviewMarker;
use crate::team::poller_classifier::AUTHORED_REQUEST_LAG_GRACE_MS;
use crate::team::types::normalize_github_id;

pub const AUTHORED_TRACKER_FILENAME: &str = "authored_prs.json";
pub const MAX_TRACKED_AUTHORED_PRS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackedAuthoredPr {
    pub repo_url: String,
    pub pr_number: u64,
    pub tracked_at_ms: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviewers: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_ts: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_tiers: BTreeMap<String, ReviewModelTier>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub reviewer_sha: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub head_sha: String,
}

impl TrackedAuthoredPr {
    /// Synthesize a fallback `JjdrReviewMarker` from locally persisted metadata so an open
    /// PR never disappears even if its GitHub body marker is overwritten or stripped.
    pub fn to_fallback_marker(&self) -> Option<JjdrReviewMarker> {
        if self.reviewers.is_empty() {
            return None;
        }
        Some(JjdrReviewMarker {
            v: 2,
            reviewers: self.reviewers.clone(),
            sha: self.head_sha.clone(),
            ts: self.tracked_at_ms,
            reviewer_ts: self.reviewer_ts.clone(),
            reviewer_tiers: self.reviewer_tiers.clone(),
            reviewer_sha: self.reviewer_sha.clone(),
            reviewer_force_ts: BTreeMap::new(),
        })
    }

    fn normalize_in_place(&mut self) {
        self.repo_url = self.repo_url.trim().to_ascii_lowercase();
        self.head_sha = self.head_sha.trim().to_ascii_lowercase();

        let mut deduped = Vec::with_capacity(self.reviewers.len());
        for raw in &self.reviewers {
            if let Some(norm) = normalize_github_id(raw) {
                if !deduped.iter().any(|r| r == &norm) {
                    deduped.push(norm);
                }
            }
        }
        self.reviewers = deduped;

        let mut norm_ts = BTreeMap::new();
        for (k, &v) in &self.reviewer_ts {
            if let Some(nk) = normalize_github_id(k) {
                if v > 0 && self.reviewers.iter().any(|r| r == &nk) {
                    norm_ts.insert(nk, v);
                }
            }
        }
        self.reviewer_ts = norm_ts;

        let mut norm_tiers = BTreeMap::new();
        for (k, &tier) in &self.reviewer_tiers {
            if let Some(nk) = normalize_github_id(k) {
                if self.reviewers.iter().any(|r| r == &nk) {
                    norm_tiers.insert(nk, tier);
                }
            }
        }
        self.reviewer_tiers = norm_tiers;

        let mut norm_shas = BTreeMap::new();
        for (k, sha) in &self.reviewer_sha {
            if let Some(nk) = normalize_github_id(k) {
                let clean = sha.trim().to_ascii_lowercase();
                if !clean.is_empty() && self.reviewers.iter().any(|r| r == &nk) {
                    norm_shas.insert(nk, clean);
                }
            }
        }
        self.reviewer_sha = norm_shas;
    }

    fn merge_from(&mut self, other: TrackedAuthoredPr) {
        if other.tracked_at_ms > self.tracked_at_ms {
            self.tracked_at_ms = other.tracked_at_ms;
        }
        if !other.head_sha.is_empty() && (self.head_sha.is_empty() || other.tracked_at_ms >= self.tracked_at_ms) {
            self.head_sha = other.head_sha;
        }
        for r in other.reviewers {
            if !self.reviewers.iter().any(|e| e == &r) {
                self.reviewers.push(r);
            }
        }
        for (k, v) in other.reviewer_ts {
            self.reviewer_ts
                .entry(k)
                .and_modify(|cur| {
                    if v > *cur {
                        *cur = v;
                    }
                })
                .or_insert(v);
        }
        for (k, tier) in other.reviewer_tiers {
            self.reviewer_tiers.entry(k).or_insert(tier);
        }
        for (k, sha) in other.reviewer_sha {
            self.reviewer_sha.entry(k).or_insert(sha);
        }
        self.normalize_in_place();
    }
}

/// Merge a live PR body marker with recently recorded local tracker metadata so GitHub `/pulls`
/// read-replica lag right after `Request` / `Re-req` never regresses a reviewer's `reviewer_ts`,
/// `reviewer_tiers`, or `reviewer_sha` backwards within the 180s lag grace window.
/// Returns `(effective_marker, body_marker_lagged)`.
pub fn merge_body_marker_with_recent_tracker(
    body_marker: &JjdrReviewMarker,
    tracked: &TrackedAuthoredPr,
    now_server_ms: i64,
) -> (JjdrReviewMarker, bool) {
    merge_body_marker_with_recent_tracker_with_pr_state(body_marker, tracked, 0, &[], now_server_ms)
}

/// PR-state-aware variant of `merge_body_marker_with_recent_tracker` that avoids resurrecting a
/// reviewer who was explicitly cancelled on another PC (evidenced by `pr_updated_ms > tracked_ts + 5s`
/// AND absence from both the live body marker and GitHub's `requested_reviewers`), while still
/// preserving full 180s monotonic read-replica lag protection when the PR snapshot is older.
pub fn merge_body_marker_with_recent_tracker_with_pr_state(
    body_marker: &JjdrReviewMarker,
    tracked: &TrackedAuthoredPr,
    pr_updated_ms: i64,
    live_requested_reviewers: &[String],
    now_server_ms: i64,
) -> (JjdrReviewMarker, bool) {
    let mut merged = body_marker.clone();
    let mut lagged = false;
    for raw_rev in &tracked.reviewers {
        let Some(rev) = normalize_github_id(raw_rev) else {
            continue;
        };
        let tracked_ts = tracked.reviewer_ts.get(&rev).copied().unwrap_or(0);
        if tracked_ts <= 0 {
            continue;
        }
        let within_grace = now_server_ms.saturating_sub(tracked_ts) <= AUTHORED_REQUEST_LAG_GRACE_MS;
        if !within_grace {
            continue;
        }
        let body_has_rev = merged.includes_reviewer(&rev);
        if !body_has_rev
            && pr_updated_ms > tracked_ts.saturating_add(5_000)
            && !live_requested_reviewers
                .iter()
                .any(|r| r.eq_ignore_ascii_case(&rev))
        {
            // GitHub processed a strictly newer PR update after our local request and the reviewer
            // is absent from both body marker and requested_reviewers -> cancelled on another PC.
            continue;
        }
        let body_ts = if body_has_rev {
            merged.effective_ts_for(&rev)
        } else {
            0
        };
        if !body_has_rev || tracked_ts > body_ts {
            lagged = true;
            if !body_has_rev {
                merged.reviewers.push(rev.clone());
            }
            merged.reviewer_ts.insert(rev.clone(), tracked_ts);
            if let Some(&tier) = tracked.reviewer_tiers.get(&rev) {
                merged.reviewer_tiers.insert(rev.clone(), tier);
            }
            let tracked_sha = tracked
                .reviewer_sha
                .get(&rev)
                .map(|s| s.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(tracked.head_sha.as_str())
                .trim()
                .to_ascii_lowercase();
            if !tracked_sha.is_empty() {
                merged.reviewer_sha.insert(rev, tracked_sha);
            }
        }
    }
    (merged, lagged)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedAuthoredTracker {
    #[serde(default)]
    items: Vec<TrackedAuthoredPr>,
}

/// Persistent registry of open PRs requested through `jjdr` (`%APPDATA%/jjdr/authored_prs.json`).
/// Guarantees authored PRs pushed beyond page 1, living on fork/upstream repos, or temporarily
/// missing their PR body marker survive app restarts, background polling, and transient GitHub
/// API errors until explicitly closed/merged or stripped of all `jjdr` reviewers in `jjdr`.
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

        // Normalize and deduplicate on load while preserving reviewer metadata
        let mut deduped: Vec<TrackedAuthoredPr> = Vec::with_capacity(items.len());
        for mut item in items.drain(..) {
            item.normalize_in_place();
            if item.repo_url.is_empty() || item.pr_number == 0 {
                continue;
            }
            if let Some(existing) = deduped
                .iter_mut()
                .find(|e| e.repo_url == item.repo_url && e.pr_number == item.pr_number)
            {
                existing.merge_from(item);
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
            reviewers: Vec::new(),
            reviewer_ts: BTreeMap::new(),
            reviewer_tiers: BTreeMap::new(),
            reviewer_sha: BTreeMap::new(),
            head_sha: String::new(),
        });
        self.prune_to_cap();
        self.save();
        true
    }

    /// Track or merge per-reviewer metadata from a `submit_team_review_request` / `rerequest`
    /// mutation. Writes to disk only when the entry is new or any metadata field changed.
    #[allow(clippy::too_many_arguments)]
    pub fn track_with_meta(
        &mut self,
        repo_url: &str,
        pr_number: u64,
        reviewers: &[String],
        req_ts: i64,
        reviewer_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
        head_sha: &str,
        now_ms: i64,
    ) -> bool {
        let norm = repo_url.trim().to_ascii_lowercase();
        if norm.is_empty() || pr_number == 0 {
            return false;
        }
        let norm_sha = head_sha.trim().to_ascii_lowercase();
        let mut norm_reviewers: Vec<String> = Vec::new();
        for raw in reviewers {
            if let Some(id) = normalize_github_id(raw) {
                if !norm_reviewers.iter().any(|r| r == &id) {
                    norm_reviewers.push(id);
                }
            }
        }
        let mut norm_tiers: BTreeMap<String, ReviewModelTier> = BTreeMap::new();
        if let Some(tiers) = reviewer_tiers {
            for (k, &v) in tiers {
                if let Some(nk) = normalize_github_id(k) {
                    norm_tiers.insert(nk, v);
                }
            }
        }

        let effective_ts = req_ts.max(now_ms);
        if let Some(existing) = self
            .items
            .iter_mut()
            .find(|e| e.repo_url == norm && e.pr_number == pr_number)
        {
            let before = existing.clone();
            if effective_ts > existing.tracked_at_ms {
                existing.tracked_at_ms = effective_ts;
            }
            if !norm_sha.is_empty() {
                existing.head_sha = norm_sha.clone();
            }
            for r in &norm_reviewers {
                if !existing.reviewers.iter().any(|e| e == r) {
                    existing.reviewers.push(r.clone());
                }
                if req_ts > 0 {
                    existing.reviewer_ts.insert(r.clone(), req_ts);
                }
                if let Some(&tier) = norm_tiers.get(r) {
                    existing.reviewer_tiers.insert(r.clone(), tier);
                }
                if !norm_sha.is_empty() {
                    existing.reviewer_sha.insert(r.clone(), norm_sha.clone());
                }
            }
            existing.normalize_in_place();
            let meta_changed = existing.reviewers != before.reviewers
                || existing.reviewer_ts != before.reviewer_ts
                || existing.reviewer_tiers != before.reviewer_tiers
                || existing.reviewer_sha != before.reviewer_sha
                || existing.head_sha != before.head_sha;
            if meta_changed {
                self.save();
                return true;
            }
            return false;
        }

        let mut entry = TrackedAuthoredPr {
            repo_url: norm,
            pr_number,
            tracked_at_ms: effective_ts,
            reviewers: norm_reviewers.clone(),
            reviewer_ts: BTreeMap::new(),
            reviewer_tiers: BTreeMap::new(),
            reviewer_sha: BTreeMap::new(),
            head_sha: norm_sha.clone(),
        };
        for r in &norm_reviewers {
            if req_ts > 0 {
                entry.reviewer_ts.insert(r.clone(), req_ts);
            }
            if let Some(&tier) = norm_tiers.get(r) {
                entry.reviewer_tiers.insert(r.clone(), tier);
            }
            if !norm_sha.is_empty() {
                entry.reviewer_sha.insert(r.clone(), norm_sha.clone());
            }
        }
        entry.normalize_in_place();
        self.items.push(entry);
        self.prune_to_cap();
        self.save();
        true
    }

    /// Synchronize local tracker metadata from a live `<!-- jjdr:auto-review ... -->` PR marker
    /// observed during polling. Writes to disk only when newly inserted or metadata changed.
    pub fn sync_from_marker(
        &mut self,
        repo_url: &str,
        pr_number: u64,
        marker: &JjdrReviewMarker,
        head_sha: &str,
        now_ms: i64,
    ) -> bool {
        let norm = repo_url.trim().to_ascii_lowercase();
        if norm.is_empty() || pr_number == 0 || marker.reviewers.is_empty() {
            return false;
        }
        let eff_sha = if !head_sha.trim().is_empty() {
            head_sha.trim().to_ascii_lowercase()
        } else {
            marker.sha.trim().to_ascii_lowercase()
        };
        let mut next_ts = BTreeMap::new();
        let mut next_sha = BTreeMap::new();
        for r in &marker.reviewers {
            let t = marker.effective_ts_for(r);
            if t > 0 {
                next_ts.insert(r.clone(), t);
            }
            let s = marker.effective_sha_for(r).trim().to_ascii_lowercase();
            if !s.is_empty() {
                next_sha.insert(r.clone(), s);
            }
        }
        let max_marker_ts = next_ts.values().copied().max().unwrap_or(marker.ts).max(now_ms);

        if let Some(existing) = self
            .items
            .iter_mut()
            .find(|e| e.repo_url == norm && e.pr_number == pr_number)
        {
            let before = existing.clone();
            let mut merged_reviewers = marker.reviewers.clone();
            let mut merged_ts = next_ts;
            let mut merged_tiers = marker.reviewer_tiers.clone();
            let mut merged_sha = next_sha;

            // Monotonic read-replica lag guard: never regress a locally re-requested reviewer's
            // timestamp, tier, or SHA backwards to a stale `/pulls` snapshot within 180s.
            for prev_rev in &before.reviewers {
                let prev_ts = before.reviewer_ts.get(prev_rev).copied().unwrap_or(0);
                if prev_ts <= 0
                    || now_ms.saturating_sub(prev_ts) > AUTHORED_REQUEST_LAG_GRACE_MS
                {
                    continue;
                }
                let live_ts = merged_ts.get(prev_rev).copied().unwrap_or(0);
                if prev_ts > live_ts {
                    if !merged_reviewers.iter().any(|r| r == prev_rev) {
                        merged_reviewers.push(prev_rev.clone());
                    }
                    merged_ts.insert(prev_rev.clone(), prev_ts);
                    if let Some(&tier) = before.reviewer_tiers.get(prev_rev) {
                        merged_tiers.insert(prev_rev.clone(), tier);
                    }
                    if let Some(sha) = before.reviewer_sha.get(prev_rev) {
                        if !sha.is_empty() {
                            merged_sha.insert(prev_rev.clone(), sha.clone());
                        }
                    }
                }
            }

            existing.tracked_at_ms = existing.tracked_at_ms.max(max_marker_ts);
            existing.reviewers = merged_reviewers;
            existing.reviewer_ts = merged_ts;
            existing.reviewer_tiers = merged_tiers;
            existing.reviewer_sha = merged_sha;
            if !eff_sha.is_empty() {
                existing.head_sha = eff_sha;
            }
            existing.normalize_in_place();
            let meta_changed = existing.reviewers != before.reviewers
                || existing.reviewer_ts != before.reviewer_ts
                || existing.reviewer_tiers != before.reviewer_tiers
                || existing.reviewer_sha != before.reviewer_sha
                || existing.head_sha != before.head_sha;
            if meta_changed {
                self.save();
                return true;
            }
            return false;
        }

        let mut entry = TrackedAuthoredPr {
            repo_url: norm,
            pr_number,
            tracked_at_ms: max_marker_ts,
            reviewers: marker.reviewers.clone(),
            reviewer_ts: next_ts,
            reviewer_tiers: marker.reviewer_tiers.clone(),
            reviewer_sha: next_sha,
            head_sha: eff_sha,
        };
        entry.normalize_in_place();
        self.items.push(entry);
        self.prune_to_cap();
        self.save();
        true
    }

    /// Remove a cancelled reviewer from the tracked PR entry. Untracks the entire PR when
    /// no reviewers remain.
    pub fn remove_reviewer(&mut self, repo_url: &str, pr_number: u64, reviewer_id: &str) -> bool {
        let norm = repo_url.trim().to_ascii_lowercase();
        let Some(target) = normalize_github_id(reviewer_id) else {
            return false;
        };
        let Some(idx) = self
            .items
            .iter()
            .position(|e| e.repo_url == norm && e.pr_number == pr_number)
        else {
            return false;
        };
        let entry = &mut self.items[idx];
        let had_reviewers = !entry.reviewers.is_empty();
        let before_len = entry.reviewers.len();
        entry.reviewers.retain(|r| r != &target);
        entry.reviewer_ts.remove(&target);
        entry.reviewer_tiers.remove(&target);
        entry.reviewer_sha.remove(&target);
        let removed_any = entry.reviewers.len() != before_len;

        if !had_reviewers || entry.reviewers.is_empty() {
            self.items.remove(idx);
            self.save();
            return true;
        }
        if removed_any {
            self.save();
            true
        } else {
            false
        }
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

    /// Return tracked PRs ordered newest-first (`tracked_at_ms` descending) so recent PRs are
    /// always prioritized first during reconciliation.
    pub fn list(&self) -> Vec<TrackedAuthoredPr> {
        let mut out = self.items.clone();
        out.sort_by(|a, b| {
            b.tracked_at_ms
                .cmp(&a.tracked_at_ms)
                .then_with(|| b.pr_number.cmp(&a.pr_number))
        });
        out
    }

    /// Borrow-only lookup for a single tracked `(repo_url, pr_number)` without cloning the whole map.
    pub fn get(&self, repo_url: &str, pr_number: u64) -> Option<&TrackedAuthoredPr> {
        let norm = repo_url.trim().to_ascii_lowercase();
        self.items
            .iter()
            .find(|item| item.repo_url == norm && item.pr_number == pr_number)
    }

    /// Snapshot into an O(1) `(normalized_repo_url, pr_number)` lookup map for one poll cycle.
    pub fn snapshot_map(&self) -> HashMap<(String, u64), TrackedAuthoredPr> {
        self.items
            .iter()
            .map(|item| ((item.repo_url.clone(), item.pr_number), item.clone()))
            .collect()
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
        // Newest-first ordering in list()
        let listed = tracker.list();
        assert_eq!(listed[0].pr_number, 25);
        assert_eq!(listed[1].pr_number, 10);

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
        assert_eq!(reloaded.list()[0].pr_number, 80);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_reviewer_meta_builds_fallback_marker_and_removes_reviewers() {
        let dir = std::env::temp_dir().join(format!(
            "jjdr_authored_tracker_meta_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut tracker = AuthoredPrTracker::load(&dir);
        let mut tiers = BTreeMap::new();
        tiers.insert("@Bob".into(), ReviewModelTier::High);
        tiers.insert("charlie".into(), ReviewModelTier::Low);

        assert!(tracker.track_with_meta(
            "GitHub.Corp.Com/Org/App",
            42,
            &["@Bob".into(), "charlie".into()],
            5_000,
            Some(&tiers),
            "SHA_V1",
            5_000
        ));
        // Re-tracking identical metadata returns false (0 redundant disk writes)
        assert!(!tracker.track_with_meta(
            "github.corp.com/org/app",
            42,
            &["bob".into(), "charlie".into()],
            5_000,
            Some(&tiers),
            "sha_v1",
            5_500
        ));

        let reloaded = AuthoredPrTracker::load(&dir);
        let snap = reloaded.snapshot_map();
        let entry = snap
            .get(&("github.corp.com/org/app".to_string(), 42))
            .expect("persisted entry");
        let fallback = entry.to_fallback_marker().expect("fallback marker");
        assert_eq!(fallback.reviewers, vec!["bob", "charlie"]);
        assert_eq!(fallback.effective_ts_for("bob"), 5_000);
        assert_eq!(fallback.effective_tier_for("bob"), ReviewModelTier::High);
        assert_eq!(fallback.effective_tier_for("charlie"), ReviewModelTier::Low);
        assert_eq!(fallback.sha, "sha_v1");

        // Removing one reviewer keeps PR tracked with remaining reviewer
        let mut mut_tracker = AuthoredPrTracker::load(&dir);
        assert!(mut_tracker.remove_reviewer("github.corp.com/org/app", 42, "charlie"));
        assert_eq!(mut_tracker.len(), 1);
        assert_eq!(mut_tracker.list()[0].reviewers, vec!["bob"]);

        // Removing last reviewer untracks the PR completely
        assert!(mut_tracker.remove_reviewer("github.corp.com/org/app", 42, "bob"));
        assert!(mut_tracker.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loads_legacy_json_without_reviewer_meta_and_syncs_from_live_marker() {
        let dir = std::env::temp_dir().join(format!(
            "jjdr_authored_tracker_legacy_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let legacy_json = r#"{"items":[{"repo_url":"github.corp.com/org/app","pr_number":7,"tracked_at_ms":1000}]}"#;
        std::fs::write(dir.join(AUTHORED_TRACKER_FILENAME), legacy_json).unwrap();

        let mut tracker = AuthoredPrTracker::load(&dir);
        assert_eq!(tracker.len(), 1);
        assert!(tracker.list()[0].to_fallback_marker().is_none());

        let mut rts = BTreeMap::new();
        rts.insert("alice".into(), 9_000);
        let mut rtiers = BTreeMap::new();
        rtiers.insert("alice".into(), ReviewModelTier::High);
        let live_marker = JjdrReviewMarker {
            v: 2,
            reviewers: vec!["alice".into()],
            sha: "abc999".into(),
            ts: 9_000,
            reviewer_ts: rts,
            reviewer_tiers: rtiers,
            reviewer_sha: BTreeMap::new(),
            reviewer_force_ts: BTreeMap::new(),
        };
        assert!(tracker.sync_from_marker("github.corp.com/org/app", 7, &live_marker, "abc999", 9_500));
        assert!(!tracker.sync_from_marker("github.corp.com/org/app", 7, &live_marker, "abc999", 10_000));

        let reloaded = AuthoredPrTracker::load(&dir);
        let fb = reloaded.list()[0].to_fallback_marker().expect("synced fallback");
        assert_eq!(fb.reviewers, vec!["alice"]);
        assert_eq!(fb.effective_tier_for("alice"), ReviewModelTier::High);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn s18_other_pc_cancellation_is_not_resurrected_while_replica_lag_stays_protected() {
        let mut rts = BTreeMap::new();
        rts.insert("alice".into(), 100_000);
        rts.insert("bob".into(), 100_000);
        let tracked = TrackedAuthoredPr {
            repo_url: "github.corp.com/org/app".into(),
            pr_number: 42,
            tracked_at_ms: 100_000,
            reviewers: vec!["alice".into(), "bob".into()],
            head_sha: "sha_v1".into(),
            reviewer_ts: rts,
            reviewer_tiers: BTreeMap::new(),
            reviewer_sha: BTreeMap::new(),
        };
        let mut body_rts = BTreeMap::new();
        body_rts.insert("alice".into(), 100_000);
        let body_without_bob = JjdrReviewMarker {
            v: 2,
            reviewers: vec!["alice".into()],
            sha: "sha_v1".into(),
            ts: 100_000,
            reviewer_ts: body_rts,
            reviewer_tiers: BTreeMap::new(),
            reviewer_sha: BTreeMap::new(),
            reviewer_force_ts: BTreeMap::new(),
        };

        // Case 1 (Another PC cancelled bob): pr_updated_ms > tracked_ts + 5s AND bob absent from requested_reviewers
        let (merged_cancel, lagged_cancel) = merge_body_marker_with_recent_tracker_with_pr_state(
            &body_without_bob,
            &tracked,
            115_000,
            &["alice".into()],
            120_000,
        );
        assert!(!lagged_cancel);
        assert!(!merged_cancel.includes_reviewer("bob"));

        // Case 2 (Stale read-replica): pr_updated_ms <= tracked_ts -> 180s monotonic lag protection preserves bob
        let (merged_lag, lagged_lag) = merge_body_marker_with_recent_tracker_with_pr_state(
            &body_without_bob,
            &tracked,
            95_000,
            &["alice".into()],
            120_000,
        );
        assert!(lagged_lag);
        assert!(merged_lag.includes_reviewer("bob"));
    }
}
