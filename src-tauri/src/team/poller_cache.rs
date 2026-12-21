use std::collections::HashMap;
use std::sync::Arc;

use tokio::sync::RwLock;

#[cfg(not(test))]
use crate::team::github_api::EtagFetch;
use crate::team::github_api::{
    pr_issue_comments_endpoint_url, pr_reviews_endpoint_url, GhRestIssueComment, GhRestPull,
    GhRestReview, GithubApiClient,
};

/// Shared read/write cache handles owned by `GithubReviewPoller` and borrowed by
/// `AutoReviewOrchestrator` without circular `Arc` references.
#[derive(Clone)]
pub struct PollerSharedCaches {
    pub pulls_by_repo: Arc<RwLock<HashMap<String, Vec<GhRestPull>>>>,
    pub reviews_cache: Arc<RwLock<PrReviewCache>>,
    pub issue_comments_cache: Arc<RwLock<PrIssueCommentCache>>,
}

/// Bounded capacity for cached per-PR review/comment lists (synchronized with ETag eviction).
pub const MAX_CACHED_PR_REVIEWS: usize = 256;

/// Bounded LRU-approximate cache for `(repo_url, pr_number) -> Vec<T>`.
///
/// Unlike a naive `HashMap::clear()`, evicts only the oldest half when exceeding capacity AND
/// returns the evicted `(repo_url, pr_number)` keys so the caller clears their matching ETags
/// in `GithubApiClient`, preventing HTTP 304 cache-miss bugs.
pub struct LruPrListCache<T> {
    seq: u64,
    cap: usize,
    entries: HashMap<(String, u64), (u64, Vec<T>)>,
}

impl<T: Clone> Default for LruPrListCache<T> {
    fn default() -> Self {
        Self::with_capacity(MAX_CACHED_PR_REVIEWS)
    }
}

impl<T: Clone> LruPrListCache<T> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_capacity(cap: usize) -> Self {
        Self {
            seq: 0,
            cap: cap.max(2),
            entries: HashMap::new(),
        }
    }

    pub fn len_of(&self, key: &(String, u64)) -> Option<usize> {
        self.entries.get(key).map(|(_, v)| v.len())
    }

    pub fn get(&mut self, key: &(String, u64)) -> Option<Vec<T>> {
        self.seq = self.seq.wrapping_add(1);
        let next_seq = self.seq;
        let entry = self.entries.get_mut(key)?;
        entry.0 = next_seq;
        Some(entry.1.clone())
    }

    /// Insert or update items for `key`, returning any evicted `(repo_url, pr_number)` keys
    /// whose ETags should also be cleared from `GithubApiClient`.
    pub fn insert(&mut self, key: (String, u64), items: Vec<T>) -> Vec<(String, u64)> {
        let mut evicted = Vec::new();
        if self.entries.len() >= self.cap && !self.entries.contains_key(&key) {
            let mut order: Vec<(u64, (String, u64))> = self
                .entries
                .iter()
                .map(|(k, (s, _))| (*s, k.clone()))
                .collect();
            order.sort_by_key(|(s, _)| *s);
            let drop_count = (self.cap / 2).max(1);
            for (_, old_key) in order.into_iter().take(drop_count) {
                if self.entries.remove(&old_key).is_some() {
                    evicted.push(old_key);
                }
            }
        }
        self.seq = self.seq.wrapping_add(1);
        self.entries.insert(key, (self.seq, items));
        evicted
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

pub type PrReviewCache = LruPrListCache<GhRestReview>;
pub type PrIssueCommentCache = LruPrListCache<GhRestIssueComment>;

/// Clear matching GitHub ETag entries for any evicted `(repo_url, pr_number)` cache entries.
pub fn clear_etags_for_evicted_reviews(api: &GithubApiClient, evicted: &[(String, u64)]) {
    for (repo_url, pr_number) in evicted {
        if let Some(url) = pr_reviews_endpoint_url(repo_url, *pr_number) {
            api.clear_etag_for_url(&url);
        }
    }
}

/// Clear matching GitHub ETag entries for evicted PR issue-comment cache entries.
pub fn clear_etags_for_evicted_issue_comments(api: &GithubApiClient, evicted: &[(String, u64)]) {
    for (repo_url, pr_number) in evicted {
        if let Some(url) = pr_issue_comments_endpoint_url(repo_url, *pr_number) {
            api.clear_etag_for_url(&url);
        }
    }
}

/// Decide whether a `/reviews` fetch error may fall back to cached reviews (`allow_stale_on_error`)
/// or must propagate `Err` (strict mode for cancellation & incoming review safety paths).
pub fn resolve_pr_reviews_fetch_error(
    allow_stale_on_error: bool,
    cached: Option<Vec<GhRestReview>>,
    err: String,
) -> Result<Vec<GhRestReview>, String> {
    if allow_stale_on_error {
        if let Some(list) = cached {
            return Ok(list);
        }
    }
    Err(err)
}

/// Fetch PR reviews with synchronized ETag + LRU cache.
/// Returns `Err` on network/HTTP failures (when no cached entry exists) so callers never mistake
/// a transient API failure for an empty review list.
#[cfg(not(test))]
pub async fn fetch_pr_reviews_with_cache(
    api: &GithubApiClient,
    cache: &RwLock<PrReviewCache>,
    repo_url: &str,
    pr_number: u64,
) -> Result<Vec<GhRestReview>, String> {
    fetch_pr_reviews_with_cache_mode(api, cache, repo_url, pr_number, true, false).await
}

/// Strict variant that NEVER returns stale cached reviews on transient API/rate-limit errors.
/// Must be used for cancellation reconciliation, launch baseline capture, and incoming review
/// gating so an error never masquerades as stale `vec![]`.
#[cfg(not(test))]
pub async fn fetch_pr_reviews_strict(
    api: &GithubApiClient,
    cache: &RwLock<PrReviewCache>,
    repo_url: &str,
    pr_number: u64,
) -> Result<Vec<GhRestReview>, String> {
    fetch_pr_reviews_with_cache_mode(api, cache, repo_url, pr_number, false, false).await
}

/// Authoritative completion-verification variant: bypasses ETag (`use_etag = false`) so
/// GitHub read-replica 304 lag can never hide a freshly posted review, NEVER falls back to
/// stale cache on API error, and still refreshes `reviews_cache` on success.
#[cfg(not(test))]
pub async fn fetch_pr_reviews_uncached_strict(
    api: &GithubApiClient,
    cache: &RwLock<PrReviewCache>,
    repo_url: &str,
    pr_number: u64,
) -> Result<Vec<GhRestReview>, String> {
    fetch_pr_reviews_with_cache_mode(api, cache, repo_url, pr_number, false, true).await
}

/// Strict ETag-validated fetch for PR issue comments (`gh pr comment` path).
/// Returns HTTP 304 (0 quota) when unchanged while immediately refreshing on new comments,
/// and propagates `Err` on API failure instead of silently returning stale data.
#[cfg(not(test))]
pub async fn fetch_pr_issue_comments_strict_etag(
    api: &GithubApiClient,
    cache: &RwLock<PrIssueCommentCache>,
    repo_url: &str,
    pr_number: u64,
) -> Result<Vec<GhRestIssueComment>, String> {
    let key = (repo_url.to_ascii_lowercase(), pr_number);
    let bypass_etag = {
        let guard = cache.read().await;
        guard.len_of(&key).map(|n| n >= 100).unwrap_or(false)
    };
    match api
        .fetch_pr_issue_comments_with_etag(repo_url, pr_number, !bypass_etag)
        .await?
    {
        EtagFetch::Modified(list) => {
            let evicted = {
                let mut guard = cache.write().await;
                guard.insert(key, list.clone())
            };
            if !evicted.is_empty() {
                clear_etags_for_evicted_issue_comments(api, &evicted);
            }
            Ok(list)
        }
        EtagFetch::NotModified => {
            if let Some(cached) = cache.write().await.get(&key) {
                return Ok(cached);
            }
            if let Some(url) = pr_issue_comments_endpoint_url(repo_url, pr_number) {
                api.clear_etag_for_url(&url);
            }
            match api
                .fetch_pr_issue_comments_with_etag(repo_url, pr_number, false)
                .await?
            {
                EtagFetch::Modified(list) => {
                    let evicted = {
                        let mut guard = cache.write().await;
                        guard.insert(key, list.clone())
                    };
                    if !evicted.is_empty() {
                        clear_etags_for_evicted_issue_comments(api, &evicted);
                    }
                    Ok(list)
                }
                EtagFetch::NotModified => Ok(Vec::new()),
            }
        }
    }
}

#[cfg(not(test))]
async fn fetch_pr_reviews_with_cache_mode(
    api: &GithubApiClient,
    cache: &RwLock<PrReviewCache>,
    repo_url: &str,
    pr_number: u64,
    allow_stale_on_error: bool,
    force_bypass_etag: bool,
) -> Result<Vec<GhRestReview>, String> {
    let key = (repo_url.to_ascii_lowercase(), pr_number);
    // Bypass page-1 ETag for large PRs (>= 100 cached reviews) via read lock with 0-clone len_of()
    let bypass_etag = force_bypass_etag || {
        let guard = cache.read().await;
        guard.len_of(&key).map(|n| n >= 100).unwrap_or(false)
    };
    match api
        .fetch_pr_reviews_with_etag(repo_url, pr_number, !bypass_etag)
        .await
    {
        Ok(EtagFetch::Modified(list)) => {
            let evicted = {
                let mut guard = cache.write().await;
                guard.insert(key, list.clone())
            };
            if !evicted.is_empty() {
                clear_etags_for_evicted_reviews(api, &evicted);
            }
            Ok(list)
        }
        Ok(EtagFetch::NotModified) => {
            if let Some(cached) = cache.write().await.get(&key) {
                return Ok(cached);
            }
            // Rare race: ETag survived while cache was cleared -> clear ETag and fetch fresh once
            if let Some(url) = pr_reviews_endpoint_url(repo_url, pr_number) {
                api.clear_etag_for_url(&url);
            }
            match api.fetch_pr_reviews_with_etag(repo_url, pr_number, false).await? {
                EtagFetch::Modified(list) => {
                    let evicted = {
                        let mut guard = cache.write().await;
                        guard.insert(key, list.clone())
                    };
                    if !evicted.is_empty() {
                        clear_etags_for_evicted_reviews(api, &evicted);
                    }
                    Ok(list)
                }
                EtagFetch::NotModified => Ok(Vec::new()),
            }
        }
        Err(err) => {
            let cached = if allow_stale_on_error {
                cache.write().await.get(&key)
            } else {
                None
            };
            resolve_pr_reviews_fetch_error(allow_stale_on_error, cached, err)
        }
    }
}

/// Pure decision helper for a previously tracked PR that disappeared from the top-30 open pulls
/// list: inspects a one-shot `GET /pulls/{n}` detail response to distinguish genuine close/unrequest
/// from simply being pushed past page 1 (>30 active open PRs in a busy repo).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DroppedPrVerifyOutcome {
    /// Still open and still requesting `my_github_id` -> pushed off page 1 (>30 open PRs); DO NOT cancel!
    StillOpenAndRequested,
    /// Open, no longer requesting `my_github_id` -> check if I just submitted a review before cancelling.
    OpenButUnrequested,
    /// PR is closed or merged -> safe to cancel (subject to report safety net in lifecycle).
    ClosedOrMerged,
}

pub fn classify_dropped_pr_detail(
    pr: &crate::team::github_api::GhRestPull,
    my_github_id: &str,
) -> DroppedPrVerifyOutcome {
    if !pr.state.eq_ignore_ascii_case("open") {
        return DroppedPrVerifyOutcome::ClosedOrMerged;
    }
    let still_requested = pr.requested_reviewers.iter().any(|u| {
        crate::team::types::normalize_github_id(&u.login).as_deref() == Some(my_github_id)
    });
    if still_requested {
        DroppedPrVerifyOutcome::StillOpenAndRequested
    } else {
        DroppedPrVerifyOutcome::OpenButUnrequested
    }
}

/// Deduplicate and merge issue comments by `id` (keeping the latest entry for matching positive
/// IDs and preserving chronological order) so `?since=` tail fetches supplement page 1..3 cleanly.
pub(crate) fn merge_issue_comments_by_id(
    base: Vec<GhRestIssueComment>,
    extra: Vec<GhRestIssueComment>,
) -> Vec<GhRestIssueComment> {
    if extra.is_empty() {
        return base;
    }
    if base.is_empty() {
        return extra;
    }
    let mut out = base;
    let mut index_by_id: HashMap<u64, usize> = HashMap::with_capacity(out.len());
    for (idx, cmt) in out.iter().enumerate() {
        if cmt.id > 0 {
            index_by_id.insert(cmt.id, idx);
        }
    }
    for cmt in extra {
        if cmt.id > 0 {
            if let Some(&existing_idx) = index_by_id.get(&cmt.id) {
                out[existing_idx] = cmt;
                continue;
            }
            let next_idx = out.len();
            index_by_id.insert(cmt.id, next_idx);
            out.push(cmt);
        } else {
            out.push(cmt);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::{GhRestBranchRef, GhRestPull, GhRestUser};

    #[test]
    fn evicts_oldest_half_and_returns_evicted_keys_for_etag_sync() {
        let mut cache = PrReviewCache::new();
        for i in 0..MAX_CACHED_PR_REVIEWS {
            let evicted = cache.insert(("github.corp.com/org/app".into(), i as u64), vec![]);
            assert!(evicted.is_empty());
        }
        assert_eq!(cache.len(), MAX_CACHED_PR_REVIEWS);

        // Touch PR #0 so it becomes newest and survives eviction
        assert!(cache.get(&("github.corp.com/org/app".into(), 0)).is_some());

        // Inserting one more evicts half (128 oldest entries, excluding #0)
        let evicted = cache.insert(
            ("github.corp.com/org/app".into(), 999),
            vec![],
        );
        assert_eq!(evicted.len(), MAX_CACHED_PR_REVIEWS / 2);
        assert!(!evicted.iter().any(|(_, n)| *n == 0));
        assert!(cache.get(&("github.corp.com/org/app".into(), 0)).is_some());
        assert!(cache.get(&("github.corp.com/org/app".into(), 999)).is_some());
        assert_eq!(cache.len(), (MAX_CACHED_PR_REVIEWS / 2) + 1);
    }

    #[test]
    fn distinguishes_30_plus_overflow_open_pr_from_closed_or_unrequested() {
        let mk_pr = |state: &str, reviewers: &[&str]| GhRestPull {
            number: 31,
            html_url: "https://github.corp.com/org/app/pull/31".into(),
            title: "Busy repo PR".into(),
            body: None,
            state: state.into(),
            draft: false,
            created_at: String::new(),
            updated_at: String::new(),
            user: None,
            base: GhRestBranchRef::default(),
            head: GhRestBranchRef::default(),
            labels: vec![],
            requested_reviewers: reviewers
                .iter()
                .map(|r| GhRestUser {
                    login: (*r).into(),
                    name: None,
                    avatar_url: None,
                })
                .collect(),
        };

        assert_eq!(
            classify_dropped_pr_detail(&mk_pr("open", &["Bob"]), "bob"),
            DroppedPrVerifyOutcome::StillOpenAndRequested
        );
        assert_eq!(
            classify_dropped_pr_detail(&mk_pr("open", &["alice"]), "bob"),
            DroppedPrVerifyOutcome::OpenButUnrequested
        );
        assert_eq!(
            classify_dropped_pr_detail(&mk_pr("closed", &["bob"]), "bob"),
            DroppedPrVerifyOutcome::ClosedOrMerged
        );
    }

    #[test]
    fn issue_comment_cache_respects_custom_capacity_and_evicts_oldest_half() {
        let mut cache = PrIssueCommentCache::with_capacity(4);
        for pr in 1..=4 {
            assert!(cache.insert(("github.com/org/repo".into(), pr), vec![]).is_empty());
        }
        assert!(cache.get(&("github.com/org/repo".into(), 1)).is_some());
        let evicted = cache.insert(("github.com/org/repo".into(), 5), vec![]);
        assert_eq!(evicted.len(), 2);
        assert!(!evicted.iter().any(|(_, n)| *n == 1));
        assert!(cache.get(&("github.com/org/repo".into(), 1)).is_some());
        assert!(cache.get(&("github.com/org/repo".into(), 5)).is_some());
    }
}
