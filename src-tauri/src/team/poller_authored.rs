use std::collections::HashMap;
#[cfg(not(test))]
use std::sync::atomic::Ordering;

#[cfg(not(test))]
use chrono::{DateTime, Utc};
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};

#[cfg(not(test))]
use crate::team::authored_tracker::TrackedAuthoredPr;
use crate::team::github_api::{GhRestIssueComment, GhRestPull, GhRestReview};
#[cfg(not(test))]
use crate::team::github_api::{
    parse_rfc3339_ms, pr_issue_comments_endpoint_url, pr_reviews_endpoint_url, EtagFetch,
};
use crate::team::marker::JjdrReviewMarker;
#[cfg(not(test))]
use crate::team::marker::{parse_jjdr_review_marker, remove_reviewer_from_jjdr_marker};
#[cfg(not(test))]
use crate::team::poller::GithubReviewPoller;
#[cfg(not(test))]
use crate::team::poller_cache::{
    clear_etags_for_evicted_issue_comments, clear_etags_for_evicted_reviews,
    fetch_pr_reviews_with_cache,
};
use crate::team::poller_cache::merge_issue_comments_by_id;
#[cfg(not(test))]
use crate::team::poller_classifier::build_authored_review_entry_with_fallback_marker_at;
#[cfg(not(test))]
use crate::team::rate_limit::should_poll_unchanged_pr_subresources;
use crate::team::types::{
    normalize_github_id, ReviewAssignmentStatus, ReviewRequestWithAssignments,
};

#[cfg(not(test))]
const AUTHORED_FORCE_REFRESH_COOLDOWN_MS: i64 = 120_000;
#[cfg(not(test))]
const AUTHORED_FORCE_REFRESH_MAX_BACKOFF_MS: i64 = 600_000;
#[cfg(not(test))]
const MAX_AUTHORED_FORCE_REFRESH_ENTRIES: usize = 128;
#[cfg(not(test))]
const MAX_CACHED_PULLS_PER_REPO: usize = 150;

/// Returns true if any non-author reviewer in `marker.reviewers` is absent from all three GitHub
/// surfaces (`pr.requested_reviewers`, `reviews`, and `issue_comments`), indicating a possible
/// `/pulls` or `/reviews` ETag 304 / read-replica desync worth a single cooldown-guarded bypass.
pub(crate) fn has_unconfirmed_marker_reviewer(
    pr: &GhRestPull,
    marker: &JjdrReviewMarker,
    reviews: &[GhRestReview],
    issue_comments: &[GhRestIssueComment],
) -> bool {
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();

    for raw_rev in &marker.reviewers {
        let Some(login) = normalize_github_id(raw_rev) else {
            continue;
        };
        if login == author_id {
            continue;
        }
        let in_requested = pr
            .requested_reviewers
            .iter()
            .any(|u| normalize_github_id(&u.login).as_deref() == Some(login.as_str()));
        if in_requested {
            continue;
        }
        let in_reviews = reviews.iter().any(|rev| {
            rev.user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(login.as_str())
        });
        if in_reviews {
            continue;
        }
        let in_comments = issue_comments.iter().any(|cmt| {
            cmt.user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(login.as_str())
        });
        if !in_comments {
            return true;
        }
    }
    false
}

/// Returns true when an Outgoing PR still has an awaiting (`Requested`) reviewer and should
/// continue ETag-conditional `/issues/{n}/comments` polling even while the main window is in
/// the background (HTTP 304 costs 0 GitHub rate-limit quota and guarantees `gh pr comment`
/// reviews trigger immediate author notifications without waiting for window focus).
pub(crate) fn should_fetch_issue_comments_in_bg(
    pr: &GhRestPull,
    marker: Option<&JjdrReviewMarker>,
    prev_entry: Option<&ReviewRequestWithAssignments>,
) -> bool {
    if let Some(prev) = prev_entry {
        if prev
            .assignments
            .iter()
            .any(|a| a.status == ReviewAssignmentStatus::Requested)
        {
            return true;
        }
    } else {
        return true;
    }
    if let Some(m) = marker {
        let has_requested_marker_reviewer = pr.requested_reviewers.iter().any(|u| {
            normalize_github_id(&u.login)
                .map(|id| m.includes_reviewer(&id))
                .unwrap_or(false)
        });
        if has_requested_marker_reviewer {
            return true;
        }
    }
    false
}

/// Apply any optimistic author mutations (`Some(upsert)` or `None(cancel-all)`) whose generation
/// strictly post-dates `cycle_start_gen` so an in-flight `run_poll_cycle` can never clobber a
/// review request/re-request/cancellation submitted concurrently by the user.
pub(crate) fn merge_concurrent_optimistic_authored(
    next_authored: &mut Vec<ReviewRequestWithAssignments>,
    optimistic: &HashMap<(String, u64), (u64, Option<ReviewRequestWithAssignments>)>,
    cycle_start_gen: u64,
) {
    for ((repo_lower, pr_number), (mut_gen, opt_entry)) in optimistic {
        if *mut_gen <= cycle_start_gen {
            continue;
        }
        next_authored.retain(|existing| {
            !(existing.request.repo_url.eq_ignore_ascii_case(repo_lower)
                && existing.request.pr_number == *pr_number)
        });
        if let Some(entry) = opt_entry {
            next_authored.push(entry.clone());
        }
    }
}

#[cfg(not(test))]
impl GithubReviewPoller {
    /// Optimistically upsert an authored PR entry immediately after Request Review / Re-request
    /// so `My Open PRs` reflects it at 0ms even before GitHub's list endpoint finishes propagating,
    /// and record the mutation generation so any in-flight `run_poll_cycle` cannot clobber it.
    pub async fn upsert_authored_review_optimistic(
        &self,
        app: &AppHandle,
        entry: ReviewRequestWithAssignments,
        pr_cache_update: Option<&GhRestPull>,
    ) {
        let key = (
            entry.request.repo_url.to_ascii_lowercase(),
            entry.request.pr_number,
        );
        let gen = self.authored_mutation_gen.fetch_add(1, Ordering::AcqRel) + 1;
        {
            let mut opt_guard = self.recent_optimistic_authored.write().await;
            if opt_guard.len() >= 64 && !opt_guard.contains_key(&key) {
                if let Some(oldest_key) = opt_guard
                    .iter()
                    .min_by_key(|(_, (g, _))| *g)
                    .map(|(k, _)| k.clone())
                {
                    opt_guard.remove(&oldest_key);
                }
            }
            opt_guard.insert(key, (gen, Some(entry.clone())));
        }
        if let Some(fresh_pr) = pr_cache_update {
            self.upsert_pulls_by_repo_slot(&entry.request.repo_url, fresh_pr)
                .await;
        }
        let next_list = {
            let mut guard = self.authored_reviews.write().await;
            guard.retain(|existing| {
                !(existing.request.repo_url.eq_ignore_ascii_case(&entry.request.repo_url)
                    && existing.request.pr_number == entry.request.pr_number)
            });
            guard.push(entry);
            guard.sort_by(|a, b| b.request.updated_ms.cmp(&a.request.updated_ms));
            guard.clone()
        };
        let _ = app.emit_to("main", "jjdr:team-authored-changed", &next_list);
    }

    /// Optimistically remove a cancelled reviewer from `authored_reviews` and `pulls_by_repo`
    /// while bumping `authored_mutation_gen` so an in-flight poll cycle cannot resurrect it.
    pub async fn remove_authored_reviewer_optimistic(
        &self,
        app: &AppHandle,
        repo_url: &str,
        pr_number: u64,
        reviewer_id: &str,
        updated_body: Option<&str>,
    ) {
        let Some(norm_rev) = normalize_github_id(reviewer_id) else {
            return;
        };
        let key = (repo_url.to_ascii_lowercase(), pr_number);
        let gen = self.authored_mutation_gen.fetch_add(1, Ordering::AcqRel) + 1;

        {
            let mut pulls_guard = self.pulls_by_repo.write().await;
            if let Some(repo_key) = pulls_guard
                .keys()
                .find(|k| k.eq_ignore_ascii_case(repo_url))
                .cloned()
            {
                if let Some(list) = pulls_guard.get_mut(&repo_key) {
                    if let Some(slot) = list.iter_mut().find(|p| p.number == pr_number) {
                        slot.requested_reviewers.retain(|u| {
                            normalize_github_id(&u.login).as_deref() != Some(norm_rev.as_str())
                        });
                        if let Some(body) = updated_body {
                            slot.body = Some(body.to_string());
                        } else if let Some(ref cur) = slot.body {
                            slot.body = Some(remove_reviewer_from_jjdr_marker(
                                cur,
                                &norm_rev,
                                Utc::now().timestamp_millis(),
                            ));
                        }
                    }
                }
            }
        }

        let (next_list, updated_entry) = {
            let mut guard = self.authored_reviews.write().await;
            let mut remaining_entry: Option<ReviewRequestWithAssignments> = None;
            let mut idx_to_remove: Option<usize> = None;
            for (idx, item) in guard.iter_mut().enumerate() {
                if item.request.repo_url.eq_ignore_ascii_case(repo_url)
                    && item.request.pr_number == pr_number
                {
                    item.assignments.retain(|a| {
                        normalize_github_id(&a.reviewer_id).as_deref() != Some(norm_rev.as_str())
                    });
                    if item.assignments.is_empty() {
                        idx_to_remove = Some(idx);
                    } else {
                        remaining_entry = Some(item.clone());
                    }
                    break;
                }
            }
            if let Some(idx) = idx_to_remove {
                guard.remove(idx);
            }
            (guard.clone(), remaining_entry)
        };

        {
            let mut opt_guard = self.recent_optimistic_authored.write().await;
            if opt_guard.len() >= 64 && !opt_guard.contains_key(&key) {
                if let Some(oldest_key) = opt_guard
                    .iter()
                    .min_by_key(|(_, (g, _))| *g)
                    .map(|(k, _)| k.clone())
                {
                    opt_guard.remove(&oldest_key);
                }
            }
            opt_guard.insert(key, (gen, updated_entry));
        }

        let _ = app.emit_to("main", "jjdr:team-authored-changed", &next_list);
    }

    /// Update or insert a single PR inside `pulls_by_repo` so optimistic mutations and single-PR
    /// detail fetches immediately keep cached pull metadata aligned with GitHub.
    pub(crate) async fn upsert_pulls_by_repo_slot(&self, repo_url: &str, fresh_pr: &GhRestPull) {
        let mut guard = self.pulls_by_repo.write().await;
        let existing_key = guard
            .keys()
            .find(|k| k.eq_ignore_ascii_case(repo_url))
            .cloned();
        let Some(key) = existing_key else {
            return;
        };
        if let Some(list) = guard.get_mut(&key) {
            if let Some(slot) = list.iter_mut().find(|p| p.number == fresh_pr.number) {
                *slot = fresh_pr.clone();
            } else if (fresh_pr.state.trim().is_empty()
                || fresh_pr.state.eq_ignore_ascii_case("open"))
                && list.len() < MAX_CACHED_PULLS_PER_REPO
            {
                list.push(fresh_pr.clone());
            }
        }
    }

    pub(crate) async fn fetch_pr_issue_comments_cached(
        &self,
        repo_url: &str,
        pr_number: u64,
        earliest_marker_ts: i64,
        pulls_fresh: bool,
        force_bypass_etag: bool,
    ) -> Vec<GhRestIssueComment> {
        let key = (repo_url.to_ascii_lowercase(), pr_number);
        let cached_len = {
            let guard = self.issue_comments_cache.read().await;
            guard.len_of(&key).unwrap_or(0)
        };
        if force_bypass_etag {
            if let Some(url) = pr_issue_comments_endpoint_url(repo_url, pr_number) {
                self.api.clear_etag_for_url(&url);
            }
        }
        let bypass_etag = force_bypass_etag || (pulls_fresh && cached_len >= 100);
        let mut comments = match self
            .api
            .fetch_pr_issue_comments_with_etag(repo_url, pr_number, !bypass_etag)
            .await
        {
            Ok(EtagFetch::Modified(list)) => {
                let evicted = {
                    let mut cache = self.issue_comments_cache.write().await;
                    cache.insert(key.clone(), list.clone())
                };
                if !evicted.is_empty() {
                    clear_etags_for_evicted_issue_comments(&self.api, &evicted);
                }
                list
            }
            Ok(EtagFetch::NotModified) => {
                if let Some(cached) = self.issue_comments_cache.write().await.get(&key) {
                    cached
                } else {
                    if let Some(url) = pr_issue_comments_endpoint_url(repo_url, pr_number) {
                        self.api.clear_etag_for_url(&url);
                    }
                    match self
                        .api
                        .fetch_pr_issue_comments_with_etag(repo_url, pr_number, false)
                        .await
                    {
                        Ok(EtagFetch::Modified(list)) => {
                            let evicted = {
                                let mut cache = self.issue_comments_cache.write().await;
                                cache.insert(key.clone(), list.clone())
                            };
                            if !evicted.is_empty() {
                                clear_etags_for_evicted_issue_comments(&self.api, &evicted);
                            }
                            list
                        }
                        _ => Vec::new(),
                    }
                }
            }
            Err(_) => self
                .issue_comments_cache
                .write()
                .await
                .get(&key)
                .unwrap_or_default(),
        };

        // For large PRs with >= 100 issue comments (where ascending page 1..3 caps at 300 oldest
        // comments), supplement with a 1-call `?since=` tail query so recent `gh pr comment` reviews
        // are never missed (this helper is already gated by `poll_subresources` cooldown).
        if comments.len() >= 100 {
            let tail_since_ms = comments
                .iter()
                .filter_map(|c| {
                    parse_rfc3339_ms(&c.created_at).or_else(|| parse_rfc3339_ms(&c.updated_at))
                })
                .max()
                .map(|ts| ts.saturating_sub(1_000))
                .or_else(|| (earliest_marker_ts > 0).then(|| earliest_marker_ts.saturating_sub(60_000)));
            if let Some(since_ms) = tail_since_ms {
                if let Some(dt) = DateTime::from_timestamp_millis(since_ms) {
                    let since_iso = dt.to_rfc3339();
                    if let Ok(extra) = self
                        .api
                        .fetch_pr_issue_comments_since(repo_url, pr_number, &since_iso)
                        .await
                    {
                        if !extra.is_empty() {
                            comments = merge_issue_comments_by_id(comments, extra);
                            let evicted = {
                                let mut cache = self.issue_comments_cache.write().await;
                                cache.insert(key, comments.clone())
                            };
                            if !evicted.is_empty() {
                                clear_etags_for_evicted_issue_comments(&self.api, &evicted);
                            }
                        }
                    }
                }
            }
        }

        comments
    }

    fn try_consume_force_refresh_cooldown(&self, key: &(String, u64), now_ms: i64) -> bool {
        let Ok(mut guard) = self.last_authored_force_refresh.lock() else {
            return false;
        };
        let next_attempts = if let Some(&(last_ms, attempts)) = guard.get(key) {
            let cooldown_ms = if attempts <= 1 {
                AUTHORED_FORCE_REFRESH_COOLDOWN_MS
            } else {
                AUTHORED_FORCE_REFRESH_MAX_BACKOFF_MS
            };
            if now_ms.saturating_sub(last_ms) < cooldown_ms {
                return false;
            }
            attempts.saturating_add(1)
        } else {
            1
        };
        if guard.len() >= MAX_AUTHORED_FORCE_REFRESH_ENTRIES && !guard.contains_key(key) {
            guard.retain(|_, (ts, _)| {
                now_ms.saturating_sub(*ts) < AUTHORED_FORCE_REFRESH_MAX_BACKOFF_MS * 2
            });
            if guard.len() >= MAX_AUTHORED_FORCE_REFRESH_ENTRIES {
                guard.clear();
            }
        }
        guard.insert(key.clone(), (now_ms, next_attempts));
        true
    }

    fn reset_force_refresh_cooldown(&self, key: &(String, u64)) {
        if let Ok(mut guard) = self.last_authored_force_refresh.lock() {
            guard.remove(key);
        }
    }

    /// Evaluate a single open Outgoing PR with fallback-marker restoration, stale-review detail
    /// refresh, and cooldown-guarded non-ETag self-healing when a marker reviewer is missing
    /// from GitHub's cached surfaces.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn evaluate_outgoing_pr(
        &self,
        repo_url: &str,
        pr: &GhRestPull,
        tracked: Option<&TrackedAuthoredPr>,
        pulls_fresh: bool,
        in_bg: bool,
        now_ms: i64,
        prev_authored_map: &HashMap<(String, u64), ReviewRequestWithAssignments>,
    ) -> Option<ReviewRequestWithAssignments> {
        let pr_key = (repo_url.to_ascii_lowercase(), pr.number);
        let body_marker = pr
            .body
            .as_deref()
            .and_then(parse_jjdr_review_marker)
            .filter(|m| !m.reviewers.is_empty());

        let mut fallback_marker = tracked.and_then(|t| t.to_fallback_marker());
        if body_marker.is_none() && fallback_marker.is_none() {
            // Legacy `authored_prs.json` compatibility: if tracked without stored reviewers yet,
            // synthesize a temporary marker from current `requested_reviewers` so it never drops.
            if let Some(t) = tracked {
                let author_norm = pr
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login))
                    .unwrap_or_default();
                let legacy_revs: Vec<String> = pr
                    .requested_reviewers
                    .iter()
                    .filter_map(|u| normalize_github_id(&u.login))
                    .filter(|id| id != &author_norm)
                    .collect();
                if !legacy_revs.is_empty() {
                    fallback_marker = Some(JjdrReviewMarker {
                        v: 2,
                        reviewers: legacy_revs,
                        sha: pr.head.sha.trim().to_ascii_lowercase(),
                        ts: t.tracked_at_ms,
                        reviewer_ts: std::collections::BTreeMap::new(),
                        reviewer_tiers: std::collections::BTreeMap::new(),
                        reviewer_sha: std::collections::BTreeMap::new(),
                    });
                } else {
                    return prev_authored_map.get(&pr_key).cloned();
                }
            } else {
                return None;
            }
        }

        if let Some(ref live_marker) = body_marker {
            self.sync_authored_pr_marker(repo_url, pr.number, live_marker, &pr.head.sha, now_ms);
        } else {
            self.diagnostics.record(
                "poller",
                "authored_recovered",
                repo_url,
                pr.number,
                "marker_missing_fallback",
                Some("PR 본문 jjdr 마커 유실 감지 · 로컬 추적 메타로 복원 유지".to_string()),
            );
        }

        let effective_marker_ref = body_marker.as_ref().or(fallback_marker.as_ref());
        let earliest_marker_ts = effective_marker_ref
            .map(|m| {
                m.reviewers
                    .iter()
                    .map(|r| m.effective_ts_for(r))
                    .filter(|&ts| ts > 0)
                    .min()
                    .unwrap_or(m.ts)
            })
            .unwrap_or(0);

        let prev_entry = prev_authored_map.get(&pr_key);
        if self.api.is_rate_limited_now().is_some() {
            if let Some(prev) = prev_entry {
                return Some(prev.clone());
            }
            let synthesized = build_authored_review_entry_with_fallback_marker_at(
                repo_url,
                pr,
                &[],
                &[],
                fallback_marker.as_ref(),
                self.api.estimated_server_now_ms(),
            );
            return (!synthesized.assignments.is_empty()).then_some(synthesized);
        }
        let has_pending_requested =
            should_fetch_issue_comments_in_bg(pr, effective_marker_ref, prev_entry);
        let last_sub_check = self
            .last_outgoing_sub_check
            .lock()
            .ok()
            .and_then(|g| g.get(&pr_key).copied())
            .unwrap_or(0);
        let poll_subresources = should_poll_unchanged_pr_subresources(
            pulls_fresh,
            has_pending_requested,
            last_sub_check,
            now_ms,
            in_bg,
        );

        // O(1) zero-allocation reuse when `/pulls` was 304 Not Modified within cooldown and
        // `prev_entry` already matches this PR's SHA, updated_at, and populated review cache.
        if !poll_subresources {
            if let Some(prev) = prev_entry {
                let pr_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(0);
                let sha_matches = prev
                    .request
                    .head_sha
                    .eq_ignore_ascii_case(pr.head.sha.trim());
                let cache_warm = self.reviews_cache.read().await.len_of(&pr_key).is_some();
                if sha_matches && prev.request.updated_ms >= pr_updated_ms && cache_warm {
                    return Some(prev.clone());
                }
            }
        }

        if let Ok(mut g) = self.last_outgoing_sub_check.lock() {
            if g.len() >= 256 && !g.contains_key(&pr_key) {
                g.clear();
            }
            g.insert(pr_key.clone(), now_ms);
        }
        let mut reviews = match fetch_pr_reviews_with_cache(
            &self.api,
            &self.reviews_cache,
            repo_url,
            pr.number,
        )
        .await
        {
            Ok(list) => list,
            Err(_) => {
                if let Some(prev) = prev_authored_map.get(&pr_key) {
                    return Some(prev.clone());
                }
                let synthesized = build_authored_review_entry_with_fallback_marker_at(
                    repo_url,
                    pr,
                    &[],
                    &[],
                    fallback_marker.as_ref(),
                    self.api.estimated_server_now_ms(),
                );
                return (!synthesized.assignments.is_empty()).then_some(synthesized);
            }
        };
        let pr_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(0);
        let latest_review_ts = reviews
            .iter()
            .filter_map(|rev| rev.submitted_at.as_deref().and_then(parse_rfc3339_ms))
            .max()
            .unwrap_or(0);
        let already_fetched_ts = self
            .last_review_detail_fetch
            .lock()
            .ok()
            .and_then(|g| g.get(&pr_key).copied())
            .unwrap_or(0);
        let has_newer_review =
            !pulls_fresh && latest_review_ts > pr_updated_ms && latest_review_ts > already_fetched_ts;
        let mut refreshed_pr = if has_newer_review {
            if let Ok(mut g) = self.last_review_detail_fetch.lock() {
                if g.len() >= 128 && !g.contains_key(&pr_key) {
                    g.clear();
                }
                g.insert(pr_key.clone(), latest_review_ts);
            }
            match self.api.fetch_pr_detail(repo_url, pr.number).await {
                Ok(fresh_pr) => {
                    self.upsert_pulls_by_repo_slot(repo_url, &fresh_pr).await;
                    Some(fresh_pr)
                }
                Err(_) => None,
            }
        } else {
            None
        };
        let mut issue_comments = if in_bg && !has_pending_requested {
            self.needs_fg_authored_reconcile.store(true, Ordering::Release);
            self.cached_reviews_and_comments(repo_url, pr.number).await.1
        } else {
            self.fetch_pr_issue_comments_cached(
                repo_url,
                pr.number,
                earliest_marker_ts,
                pulls_fresh,
                false,
            )
            .await
        };

        // Targeted ETag-bypass self-heal: if any marker reviewer is missing from all three GitHub
        // surfaces in foreground, perform one cooldown-guarded non-ETag refresh of PR detail,
        // reviews, and issue comments to immediately cure 304/replica desyncs.
        if !in_bg {
            if let Some(marker) = effective_marker_ref {
                let current_pr_ref = refreshed_pr.as_ref().unwrap_or(pr);
                if !has_unconfirmed_marker_reviewer(current_pr_ref, marker, &reviews, &issue_comments)
                {
                    self.reset_force_refresh_cooldown(&pr_key);
                } else if self.try_consume_force_refresh_cooldown(&pr_key, now_ms) {
                    if let Ok(fresh_pr) = self.api.fetch_pr_detail(repo_url, pr.number).await {
                        self.upsert_pulls_by_repo_slot(repo_url, &fresh_pr).await;
                        refreshed_pr = Some(fresh_pr);
                    }
                    if let Some(rev_url) = pr_reviews_endpoint_url(repo_url, pr.number) {
                        self.api.clear_etag_for_url(&rev_url);
                    }
                    if let Ok(EtagFetch::Modified(fresh_reviews)) = self
                        .api
                        .fetch_pr_reviews_with_etag(repo_url, pr.number, false)
                        .await
                    {
                        let evicted = {
                            let mut cache = self.reviews_cache.write().await;
                            cache.insert(pr_key.clone(), fresh_reviews.clone())
                        };
                        if !evicted.is_empty() {
                            clear_etags_for_evicted_reviews(&self.api, &evicted);
                        }
                        reviews = fresh_reviews;
                    }
                    issue_comments = self
                        .fetch_pr_issue_comments_cached(repo_url, pr.number, earliest_marker_ts, true, true)
                        .await;
                    self.diagnostics.record(
                        "poller",
                        "authored_recovered",
                        repo_url,
                        pr.number,
                        "etag_desync_healed",
                        Some(
                            "ETag 304/리플리카 지연 감지로 단건 PR·리뷰·코멘트 강제 동기화 수행"
                                .to_string(),
                        ),
                    );
                }
            }
        }

        let effective_pr = refreshed_pr.as_ref().unwrap_or(pr);
        let entry = build_authored_review_entry_with_fallback_marker_at(
            repo_url,
            effective_pr,
            &reviews,
            &issue_comments,
            fallback_marker.as_ref(),
            self.api.estimated_server_now_ms(),
        );
        if !entry.assignments.is_empty() {
            Some(entry)
        } else {
            prev_authored_map.get(&pr_key).cloned()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::team_settings::ReviewModelTier;
    use crate::team::github_api::{GhRestBranchRef, GhRestUser};
    use crate::team::types::{ReviewAssignmentStatus, ReviewAssignmentView, ReviewRequestPayload};

    fn mk_comment(id: u64, login: &str, created_at: &str, body: &str) -> GhRestIssueComment {
        GhRestIssueComment {
            id,
            user: Some(GhRestUser {
                login: login.into(),
                name: None,
                avatar_url: None,
            }),
            body: Some(body.into()),
            created_at: created_at.into(),
            updated_at: created_at.into(),
        }
    }

    fn mk_pr(author: &str, requested: &[&str]) -> GhRestPull {
        GhRestPull {
            number: 42,
            html_url: "https://github.corp.com/org/app/pull/42".into(),
            title: "Test PR".into(),
            body: None,
            state: "open".into(),
            draft: false,
            created_at: "2026-12-01T10:00:00Z".into(),
            updated_at: "2026-12-01T10:05:00Z".into(),
            user: Some(GhRestUser {
                login: author.into(),
                name: None,
                avatar_url: None,
            }),
            base: GhRestBranchRef::default(),
            head: GhRestBranchRef::default(),
            labels: vec![],
            requested_reviewers: requested
                .iter()
                .map(|r| GhRestUser {
                    login: (*r).into(),
                    name: None,
                    avatar_url: None,
                })
                .collect(),
        }
    }

    fn mk_entry(repo: &str, pr_number: u64, reviewer: &str) -> ReviewRequestWithAssignments {
        let req_id = format!("gh:{}#{}@abc123", repo, pr_number);
        ReviewRequestWithAssignments {
            request: ReviewRequestPayload {
                request_id: req_id.clone(),
                repo_url: repo.into(),
                pr_number,
                pr_url: format!("https://{}/pull/{}", repo, pr_number),
                pr_title: format!("PR #{}", pr_number),
                base_branch: "main".into(),
                head_branch: "feat/x".into(),
                head_sha: "abc123".into(),
                author_id: "alice".into(),
                created_ms: 1000,
                updated_ms: 2000,
                is_draft: false,
                labels: vec![],
                is_rereview: false,
                review_round: 1,
                previous_reviewed_sha: None,
                requested_at_ms: 2000,
                requested_tier: ReviewModelTier::Medium,
            },
            assignments: vec![ReviewAssignmentView {
                request_id: req_id,
                reviewer_id: reviewer.into(),
                status: ReviewAssignmentStatus::Requested,
                detail: None,
                updated_ms: 2000,
                requested_at_ms: 2000,
                requested_tier: Some(ReviewModelTier::Medium),
            }],
        }
    }

    #[test]
    fn merges_issue_comments_by_id_deduplicating_and_updating_in_place() {
        let base = vec![
            mk_comment(1, "bob", "2026-12-01T10:00:00Z", "first"),
            mk_comment(2, "bob", "2026-12-01T10:05:00Z", "second"),
        ];
        let extra = vec![
            mk_comment(2, "bob", "2026-12-01T10:05:00Z", "second edited"),
            mk_comment(3, "charlie", "2026-12-01T10:10:00Z", "third"),
        ];
        let merged = merge_issue_comments_by_id(base, extra);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].id, 1);
        assert_eq!(merged[1].body.as_deref(), Some("second edited"));
        assert_eq!(merged[2].id, 3);
    }

    #[test]
    fn detects_unconfirmed_marker_reviewer_across_all_github_surfaces() {
        let marker = JjdrReviewMarker {
            v: 2,
            reviewers: vec!["bob".into(), "charlie".into()],
            sha: "abc".into(),
            ts: 1000,
            reviewer_ts: std::collections::BTreeMap::new(),
            reviewer_tiers: std::collections::BTreeMap::new(),
            reviewer_sha: std::collections::BTreeMap::new(),
        };
        let pr_only_bob = mk_pr("alice", &["bob"]);
        assert!(has_unconfirmed_marker_reviewer(&pr_only_bob, &marker, &[], &[]));

        let comments = vec![mk_comment(10, "charlie", "2026-12-01T10:06:00Z", "LGTM")];
        assert!(!has_unconfirmed_marker_reviewer(
            &pr_only_bob,
            &marker,
            &[],
            &comments
        ));
    }

    #[test]
    fn merges_concurrent_optimistic_upserts_and_cancellations_by_generation() {
        let mut next = vec![
            mk_entry("github.corp.com/org/app", 10, "bob"),
            mk_entry("github.corp.com/org/app", 20, "bob"),
        ];
        let mut optimistic = HashMap::new();
        // Older mutation (gen <= 5) MUST NOT override fresh poll result
        optimistic.insert(
            ("github.corp.com/org/app".into(), 10),
            (4u64, Some(mk_entry("github.corp.com/org/app", 10, "stale"))),
        );
        // Newer optimistic request (gen > 5) MUST be preserved
        optimistic.insert(
            ("github.corp.com/org/app".into(), 30),
            (6u64, Some(mk_entry("github.corp.com/org/app", 30, "charlie"))),
        );
        // Newer optimistic cancellation (gen > 5, None) MUST remove PR #20
        optimistic.insert(("github.corp.com/org/app".into(), 20), (7u64, None));

        merge_concurrent_optimistic_authored(&mut next, &optimistic, 5);
        assert_eq!(next.len(), 2);
        let pr10 = next.iter().find(|e| e.request.pr_number == 10).unwrap();
        assert_eq!(pr10.assignments[0].reviewer_id, "bob");
        assert!(next.iter().all(|e| e.request.pr_number != 20));
        let pr30 = next.iter().find(|e| e.request.pr_number == 30).unwrap();
        assert_eq!(pr30.assignments[0].reviewer_id, "charlie");
    }

    #[test]
    fn fetches_issue_comments_in_bg_only_while_a_reviewer_is_still_requested() {
        let marker = JjdrReviewMarker {
            v: 2,
            reviewers: vec!["bob".into()],
            sha: "abc".into(),
            ts: 1000,
            reviewer_ts: std::collections::BTreeMap::new(),
            reviewer_tiers: std::collections::BTreeMap::new(),
            reviewer_sha: std::collections::BTreeMap::new(),
        };
        let pr_req = mk_pr("alice", &["bob"]);
        let entry_req = mk_entry("github.corp.com/org/app", 42, "bob");
        assert!(should_fetch_issue_comments_in_bg(&pr_req, Some(&marker), Some(&entry_req)));

        let mut entry_done = entry_req.clone();
        entry_done.assignments[0].status = ReviewAssignmentStatus::Commented;
        let pr_none_req = mk_pr("alice", &[]);
        assert!(!should_fetch_issue_comments_in_bg(
            &pr_none_req,
            Some(&marker),
            Some(&entry_done)
        ));
        // Still fetches if no previous snapshot exists yet
        assert!(should_fetch_issue_comments_in_bg(&pr_none_req, Some(&marker), None));
    }
}
