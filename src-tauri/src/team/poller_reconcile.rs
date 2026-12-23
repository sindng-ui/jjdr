use std::collections::BTreeMap;
#[cfg(not(test))]
use std::collections::{HashMap, HashSet};
#[cfg(not(test))]
use std::sync::atomic::Ordering;

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{info, warn};

use crate::store::projects::PersistenceStore;
use crate::store::team_settings::{ReviewModelTier, TeamOrchestrationSettings};
#[cfg(not(test))]
use crate::team::authored_tracker::TrackedAuthoredPr;
#[cfg(not(test))]
use crate::team::baseline::BASELINE_CLOCK_SKEW_GRACE_MS;
#[cfg(not(test))]
#[cfg(not(test))]
use crate::team::github_api::parse_rfc3339_ms;
#[cfg(not(test))]
use crate::team::github_api::{EtagFetch, GhRestIssueComment, GhRestPull, GhRestReview};
use crate::team::identity::resolve_preferred_github_host;
use crate::team::identity_probe::{
    probe_github_identity_with_fallback, record_identity_resolution_diagnostics,
};
#[cfg(not(test))]
use crate::team::marker::parse_jjdr_review_marker;
use crate::team::marker::JjdrReviewMarker;
use crate::team::poller::{GithubReviewPoller, HandledIncomingChecker};
#[cfg(not(test))]
use crate::team::poller::PollerOrchestratorEvent;
#[cfg(not(test))]
use crate::team::poller_cache::{
    classify_dropped_pr_detail, fetch_pr_reviews_strict, fetch_pr_reviews_with_cache,
    DroppedPrVerifyOutcome,
};
#[cfg(not(test))]
use crate::team::poller_classifier::should_cancel_dropped_incoming_review;
use crate::team::poller_discovery::normalize_watched_repo_entries;
#[cfg(not(test))]
use crate::team::rate_limit::{
    adjust_poll_interval_for_graphql_pressure, compute_adaptive_poll_interval_with_load_secs,
};
use crate::team::remotes::{
    scan_project_remotes, urls_from_scanned_remotes, urls_from_scanned_remotes_with_forks,
};
use crate::team::types::{normalize_github_id, GithubTestResult};

fn effective_host_override<'a>(
    host_override: Option<&'a str>,
    team: &'a TeamOrchestrationSettings,
) -> Option<&'a str> {
    host_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let saved = team.github_host_override.trim();
            (!saved.is_empty()).then_some(saved)
        })
}

impl GithubReviewPoller {
    pub fn set_handled_incoming_checker(&self, checker: HandledIncomingChecker) {
        if let Ok(mut g) = self.handled_incoming_checker.lock() {
            *g = Some(checker);
        }
    }

    pub fn track_authored_pr(&self, repo_url: &str, pr_number: u64, now_ms: i64) {
        if let Ok(mut guard) = self.authored_tracker.lock() {
            guard.track(repo_url, pr_number, now_ms);
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn track_authored_pr_with_meta(
        &self,
        repo_url: &str,
        pr_number: u64,
        reviewers: &[String],
        req_ts: i64,
        reviewer_tiers: Option<&BTreeMap<String, ReviewModelTier>>,
        head_sha: &str,
        now_ms: i64,
    ) {
        if let Ok(mut guard) = self.authored_tracker.lock() {
            guard.track_with_meta(
                repo_url,
                pr_number,
                reviewers,
                req_ts,
                reviewer_tiers,
                head_sha,
                now_ms,
            );
        }
    }

    pub fn sync_authored_pr_marker(
        &self,
        repo_url: &str,
        pr_number: u64,
        marker: &JjdrReviewMarker,
        head_sha: &str,
        now_ms: i64,
    ) {
        if let Ok(mut guard) = self.authored_tracker.lock() {
            guard.sync_from_marker(repo_url, pr_number, marker, head_sha, now_ms);
        }
    }

    pub fn remove_authored_pr_reviewer(&self, repo_url: &str, pr_number: u64, reviewer_id: &str) {
        if let Ok(mut guard) = self.authored_tracker.lock() {
            guard.remove_reviewer(repo_url, pr_number, reviewer_id);
        }
    }

    pub fn untrack_authored_pr(&self, repo_url: &str, pr_number: u64) {
        if let Ok(mut guard) = self.authored_tracker.lock() {
            guard.untrack(repo_url, pr_number);
        }
    }

    /// Return the persisted fallback `JjdrReviewMarker` for `(repo_url, pr_number)`, if tracked.
    pub fn tracked_fallback_marker(
        &self,
        repo_url: &str,
        pr_number: u64,
    ) -> Option<JjdrReviewMarker> {
        self.authored_tracker
            .lock()
            .ok()
            .and_then(|g| g.get(repo_url, pr_number).and_then(|t| t.to_fallback_marker()))
    }

    /// Clear per-PR sub-resource, missing-reconcile, and force-refresh cooldowns immediately after
    /// an explicit author mutation (`submit`, `rerequest`, `cancel`) so page-2+ or recently polled
    /// PRs verify promptly without waiting 5-10 minutes.
    pub fn clear_pr_poll_cooldowns(&self, repo_url: &str, pr_number: u64) {
        #[cfg(not(test))]
        {
            let key = (repo_url.trim().to_ascii_lowercase(), pr_number);
            if let Ok(mut g) = self.last_outgoing_sub_check.lock() {
                g.remove(&key);
            }
            if let Ok(mut g) = self.last_missing_reconcile.lock() {
                g.remove(&key);
            }
            if let Ok(mut g) = self.last_authored_force_refresh.lock() {
                g.remove(&key);
            }
        }
        #[cfg(test)]
        let _ = (repo_url, pr_number);
    }

    /// Clear discovered repo cache so role switches (`both` / `outgoing_only` / `receiving_only`)
    /// immediately reflect the new Search API query scope without stale repos.
    pub fn clear_discovery_cache(&self) {
        if let Ok(mut d) = self.discovery.lock() {
            d.clear();
        }
    }

    /// Reset sub-resource, single-PR detail, force-refresh, and discovery cooldowns for an explicit
    /// user-triggered `[Sync]` without clearing ETag caches (still gets 304 Not Modified when unchanged).
    pub fn reset_manual_sync_cooldowns(&self) {
        #[cfg(not(test))]
        {
            if let Ok(mut g) = self.last_outgoing_sub_check.lock() {
                g.clear();
            }
            if let Ok(mut g) = self.last_missing_reconcile.lock() {
                g.clear();
            }
            if let Ok(mut g) = self.last_review_detail_fetch.lock() {
                g.clear();
            }
            if let Ok(mut g) = self.last_authored_force_refresh.lock() {
                g.clear();
            }
        }
        if let Ok(mut d) = self.discovery.lock() {
            d.reset_cooldown();
        }
    }

    /// Clear cached GitHub identity, discovered repo cache, and ETags when the user changes
    /// `github_host_override` or `github_id_override` so polling immediately targets the new host/ID.
    pub async fn reset_identity_and_discovery_caches(&self, override_id: Option<&str>) {
        *self.detected_github_id.write().await = None;
        *self.resolved_fallback_host.write().await = None;
        {
            let mut snap = self.snapshot.write().await;
            snap.github_id = override_id.and_then(normalize_github_id);
        }
        if let Ok(mut d) = self.discovery.lock() {
            d.clear();
        }
        self.api.clear_etag_cache();
        self.reset_manual_sync_cooldowns();
    }

    /// Return any cached PR reviews and issue comments so optimistic updates preserve existing
    /// teammate verdicts while waiting for the next background GitHub poll.
    #[cfg(not(test))]
    pub async fn cached_reviews_and_comments(
        &self,
        repo_url: &str,
        pr_number: u64,
    ) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
        let key = (repo_url.to_ascii_lowercase(), pr_number);
        let reviews = self
            .reviews_cache
            .write()
            .await
            .get(&key)
            .unwrap_or_default();
        let comments = self
            .issue_comments_cache
            .write()
            .await
            .get(&key)
            .unwrap_or_default();
        (reviews, comments)
    }

    /// Fetch fresh PR reviews and issue comments while keeping `GithubApiClient` ETags and
    /// `reviews_cache` / `issue_comments_cache` strictly synchronized (prevents ETag 304 cache
    /// poisoning when author-side duplicate guard reads a `200 Modified` response).
    #[cfg(not(test))]
    pub async fn fetch_fresh_reviews_and_comments_synced(
        &self,
        repo_url: &str,
        pr_number: u64,
    ) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
        self.fetch_fresh_reviews_and_comments_inner(repo_url, pr_number, false)
            .await
    }

    /// ETag-bypass variant used on explicit manual `submit` / `rerequest` clicks so a stale 304
    /// never hides a just-posted review or issue comment from timestamp calculation or guard checks.
    #[cfg(not(test))]
    pub async fn fetch_fresh_reviews_and_comments_for_mutation(
        &self,
        repo_url: &str,
        pr_number: u64,
    ) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
        self.fetch_fresh_reviews_and_comments_inner(repo_url, pr_number, true)
            .await
    }

    #[cfg(not(test))]
    async fn fetch_fresh_reviews_and_comments_inner(
        &self,
        repo_url: &str,
        pr_number: u64,
        bypass_etag: bool,
    ) -> (Vec<GhRestReview>, Vec<GhRestIssueComment>) {
        if bypass_etag {
            if let Some(rev_url) = crate::team::github_api::pr_reviews_endpoint_url(repo_url, pr_number) {
                self.api.clear_etag_for_url(&rev_url);
            }
        }
        let (rev_res, comments) = tokio::join!(
            fetch_pr_reviews_with_cache(&self.api, &self.reviews_cache, repo_url, pr_number),
            self.fetch_pr_issue_comments_cached(repo_url, pr_number, 0, true, bypass_etag),
        );
        let reviews = match rev_res {
            Ok(fresh) => fresh,
            Err(_) => {
                let key = (repo_url.to_ascii_lowercase(), pr_number);
                self.reviews_cache
                    .write()
                    .await
                    .get(&key)
                    .unwrap_or_default()
            }
        };
        (reviews, comments)
    }

    pub async fn detect_github_id(&self, store: &PersistenceStore) -> Result<String, String> {
        self.detect_github_id_with_host(store, None).await
    }

    pub async fn detect_github_id_with_host(
        &self,
        store: &PersistenceStore,
        host_override: Option<&str>,
    ) -> Result<String, String> {
        let projects = store.list_projects().await;
        let scanned = scan_project_remotes(&projects).await;
        let mut local_repos = urls_from_scanned_remotes(&scanned);
        let team = store.get_settings().await.team;
        let effective_host = effective_host_override(host_override, &team);
        let pref_host = resolve_preferred_github_host(effective_host, &local_repos).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &pref_host) {
            if !local_repos.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                local_repos.push(explicit);
            }
        }

        let resolved =
            probe_github_identity_with_fallback(&self.api, &local_repos, effective_host, "")
                .await?;
        record_identity_resolution_diagnostics(&self.diagnostics, &resolved, false);
        let detected = resolved.github_id;
        let mut repos = urls_from_scanned_remotes_with_forks(&scanned, Some(&detected)).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &pref_host) {
            if !repos.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                repos.push(explicit);
            }
        }
        *self.detected_github_id.write().await = Some(detected.clone());
        {
            let mut snap = self.snapshot.write().await;
            snap.github_id = Some(detected.clone());
            snap.watched_repos = repos;
        }
        Ok(detected)
    }

    pub async fn resolve_github_id(
        &self,
        team: &TeamOrchestrationSettings,
        repos: &[String],
    ) -> Result<String, String> {
        if let Some(manual) = normalize_github_id(&team.github_id_override) {
            return Ok(manual);
        }
        if let Some(cached) = self.detected_github_id.read().await.clone() {
            return Ok(cached);
        }
        let host = (!team.github_host_override.trim().is_empty())
            .then_some(team.github_host_override.as_str());
        let resolved = probe_github_identity_with_fallback(
            &self.api,
            repos,
            host,
            &team.github_id_override,
        )
        .await?;
        let was_error = self.snapshot.read().await.state == "error";
        *self.detected_github_id.write().await = Some(resolved.github_id.clone());
        if resolved.fallback.is_some() {
            *self.resolved_fallback_host.write().await = Some(resolved.resolved_host.clone());
        }
        record_identity_resolution_diagnostics(&self.diagnostics, &resolved, was_error);
        Ok(resolved.github_id)
    }

    pub async fn test_github_connection(&self, store: &PersistenceStore) -> GithubTestResult {
        self.test_github_connection_with_host(store, None).await
    }

    pub async fn test_github_connection_with_host(
        &self,
        store: &PersistenceStore,
        host_override: Option<&str>,
    ) -> GithubTestResult {
        let projects = store.list_projects().await;
        let scanned = scan_project_remotes(&projects).await;
        let mut local_repos = urls_from_scanned_remotes(&scanned);
        let team = store.get_settings().await.team;
        let effective_host = effective_host_override(host_override, &team);
        let seed_host = resolve_preferred_github_host(effective_host, &local_repos).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &seed_host) {
            if !local_repos.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                local_repos.push(explicit);
            }
        }

        let gh_id = if let Some(manual) = normalize_github_id(&team.github_id_override) {
            Some(manual)
        } else if let Some(cached) = self.detected_github_id.read().await.clone() {
            Some(cached)
        } else if scanned.is_empty() {
            None
        } else {
            self.api
                .fetch_authenticated_user_login(&seed_host)
                .await
                .ok()
        };
        let mut watched = urls_from_scanned_remotes_with_forks(&scanned, gh_id.as_deref()).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &seed_host) {
            if !watched.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                watched.push(explicit);
            }
        }
        let preferred_host = resolve_preferred_github_host(effective_host, &watched).await;
        let res = self.api.test_connection(&preferred_host, watched.len()).await;
        if let Some(ref login) = res.github_id {
            *self.detected_github_id.write().await = Some(login.clone());
        }
        res
    }
}

#[cfg(not(test))]
pub(crate) fn build_repo_to_project_ids(
    scanned: &[crate::team::remotes::ProjectRemotes],
    projects: &[crate::store::projects::ProjectConfig],
) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for item in scanned {
        let item_path = item.repo_path.to_string_lossy();
        let matched_pids: Vec<String> = projects
            .iter()
            .filter(|p| p.repo_path.eq_ignore_ascii_case(item_path.as_ref()))
            .map(|p| p.id.clone())
            .collect();
        for r in &item.remotes {
            let key = r.normalized_url.to_ascii_lowercase();
            let list = map.entry(key).or_default();
            for pid in &matched_pids {
                if !list.contains(pid) {
                    list.push(pid.clone());
                }
            }
        }
    }
    map
}

#[cfg(not(test))]
impl GithubReviewPoller {
    /// Immediately clear in-memory Outgoing PR tracking state and emit empty snapshots to the UI
    /// when switching to Receiving-Only mode (`track_outgoing_prs = false`).
    pub async fn clear_outgoing_state(&self, app: &AppHandle) {
        let had_authored = {
            let mut guard = self.authored_reviews.write().await;
            let non_empty = !guard.is_empty();
            guard.clear();
            non_empty
        };
        if had_authored {
            let empty: Vec<crate::team::types::ReviewRequestWithAssignments> = Vec::new();
            let _ = app.emit_to("main", "jjdr:team-authored-changed", &empty);
        }
        let had_my_open = {
            let mut guard = self.my_open_prs.write().await;
            let non_empty = !guard.is_empty();
            guard.clear();
            non_empty
        };
        if had_my_open {
            let empty: Vec<crate::team::types::MyAuthoredOpenPr> = Vec::new();
            let _ = app.emit_to("main", "jjdr:team-my-open-prs-changed", &empty);
        }
        self.needs_fg_authored_reconcile
            .store(false, Ordering::Release);
        self.recent_optimistic_authored.write().await.clear();
        if let Ok(mut g) = self.last_outgoing_sub_check.lock() {
            g.clear();
        }
        if let Ok(mut g) = self.last_missing_reconcile.lock() {
            g.clear();
        }
        if let Ok(mut g) = self.last_authored_force_refresh.lock() {
            g.clear();
        }
    }

    pub(crate) fn seed_repo_baseline_if_needed(
        &self,
        repo_url: &str,
        pulls: &[GhRestPull],
        github_id: &str,
        cutoff_ms: i64,
    ) {
        let mut bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
        if bl.is_repo_seeded(repo_url) {
            return;
        }
        let mut seeded_count = 0usize;
        let cutoff_server_ms = cutoff_ms.saturating_add(self.api.server_clock_offset_ms());
        for pr in pulls {
            let requested_me = pr.requested_reviewers.iter().any(|u| {
                normalize_github_id(&u.login).as_deref() == Some(github_id)
            });
            if !requested_me {
                continue;
            }
            // Only PRs already carrying a jjdr marker for this reviewer at seed time need
            // baseline gating; non-jjdr PRs are ignored by extract_incoming_request_for_me
            // and must not poison baseline if a teammate sends a jjdr request shortly after enable.
            let Some(marker) = pr
                .body
                .as_deref()
                .and_then(parse_jjdr_review_marker)
                .filter(|m| m.includes_reviewer(github_id))
            else {
                continue;
            };
            let eff_ts = marker.effective_ts_for(github_id);
            let pr_updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(0);
            let is_post_enable = eff_ts > cutoff_server_ms + BASELINE_CLOCK_SKEW_GRACE_MS
                || (eff_ts >= cutoff_server_ms
                    && (pr_updated_ms == 0
                        || pr_updated_ms >= cutoff_server_ms.saturating_sub(1_000)))
                || (eff_ts >= cutoff_server_ms - BASELINE_CLOCK_SKEW_GRACE_MS
                    && pr_updated_ms >= cutoff_server_ms);
            if !is_post_enable {
                bl.record_skipped(repo_url, pr.number, &pr.head.sha);
                seeded_count += 1;
            }
        }
        bl.mark_repo_seeded(repo_url);
        if seeded_count > 0 {
            info!(
                "Seeded Auto-Review enable baseline for {} ({} pre-existing PR(s) skipped)",
                repo_url, seeded_count
            );
        }
    }

    /// Reconcile PRs that dropped from top-30 `requested_reviewers`.
    /// When a PR is absent from top-30 (`open_pr == None`), runs a one-shot `fetch_pr_detail`
    /// check so active PRs pushed to #31+ in busy repos are NEVER falsely cancelled.
    pub(crate) async fn reconcile_dropped_requested_prs(
        &self,
        mut current_requested_prs: HashMap<(String, u64), String>,
        github_id: &str,
        failed_repos: &HashSet<String>,
    ) {
        let removed: Vec<((String, u64), String)> = {
            let mut seen = self.seen_requested_prs.lock().unwrap_or_else(|e| e.into_inner());
            let dropped: Vec<((String, u64), String)> = seen
                .iter()
                .filter(|(pair, _)| !current_requested_prs.contains_key(*pair))
                .map(|(pair, sha)| (pair.clone(), sha.clone()))
                .collect();
            *seen = current_requested_prs.clone();
            dropped
        };

        let mut keep_alive: Vec<((String, u64), String)> = Vec::new();
        for ((repo_url, pr_number), tracked_sha) in removed {
            if failed_repos.contains(&repo_url.to_ascii_lowercase()) {
                keep_alive.push(((repo_url, pr_number), tracked_sha));
                continue;
            }
            let mut open_pr = self
                .pulls_by_repo
                .read()
                .await
                .get(&repo_url)
                .and_then(|list| list.iter().find(|p| p.number == pr_number).cloned());

            if open_pr.is_none() {
                match self.api.fetch_pr_detail(&repo_url, pr_number).await {
                    Ok(detail) => match classify_dropped_pr_detail(&detail, github_id) {
                        DroppedPrVerifyOutcome::StillOpenAndRequested => {
                            info!(
                                "PR #{} ({}) is still open and requesting @{} (pushed past top-30); keeping alive",
                                pr_number, repo_url, github_id
                            );
                            keep_alive.push(((repo_url, pr_number), detail.head.sha));
                            continue;
                        }
                        DroppedPrVerifyOutcome::OpenButUnrequested => {
                            open_pr = Some(detail);
                        }
                        DroppedPrVerifyOutcome::ClosedOrMerged => {}
                    },
                    Err(err) => {
                        warn!(
                            "Skipping cancel for PR #{} ({}) due to detail check error: {}",
                            pr_number, repo_url, err
                        );
                        keep_alive.push(((repo_url, pr_number), tracked_sha));
                        continue;
                    }
                }
            }

            if let Some(ref pr) = open_pr {
                let Ok(reviews) = fetch_pr_reviews_strict(
                    &self.api,
                    &self.reviews_cache,
                    &repo_url,
                    pr_number,
                )
                .await
                else {
                    keep_alive.push(((repo_url, pr_number), tracked_sha));
                    continue;
                };
                if !should_cancel_dropped_incoming_review(
                    Some(pr),
                    &reviews,
                    github_id,
                    Some(&tracked_sha),
                ) {
                    info!(
                        "PR #{} ({}) removed @{} from requested_reviewers after review submission; keeping local review job intact",
                        pr_number, repo_url, github_id
                    );
                    continue;
                }
            }

            info!(
                "PR #{} ({}) no longer requests @{}; cancelling local in-flight review",
                pr_number, repo_url, github_id
            );
            if let Ok(guard) = self.orchestrator_tx.lock() {
                if let Some(ref tx) = *guard {
                    let _ = tx.send(PollerOrchestratorEvent::ReviewCancelled {
                        repo_url,
                        pr_number,
                        reason: "PR closed or review request removed on GitHub".to_string(),
                    });
                }
            }
        }

        if !keep_alive.is_empty() {
            for (k, v) in keep_alive {
                current_requested_prs.insert(k, v);
            }
            let mut seen = self.seen_requested_prs.lock().unwrap_or_else(|e| e.into_inner());
            *seen = current_requested_prs;
        }
    }

    pub(crate) async fn update_snapshot_state(
        &self,
        app: &AppHandle,
        team: &TeamOrchestrationSettings,
        state: &str,
        github_id: Option<&str>,
        watched_repos: Option<Vec<String>>,
        last_error: Option<String>,
    ) {
        {
            let mut snap = self.snapshot.write().await;
            snap.enabled = state != "disabled" && team.enabled;
            snap.state = state.to_string();
            if let Some(id) = github_id {
                snap.github_id = Some(id.to_string());
            }
            if let Some(repos) = watched_repos {
                snap.watched_repos = repos;
            }
            snap.poll_interval_secs = team.effective_poll_interval_secs();
            if state != "disabled" {
                snap.last_poll_ms = Some(Utc::now().timestamp_millis());
            }
            snap.last_error = last_error;
        }
        self.update_snapshot_state_emit(app).await;
    }

    async fn update_snapshot_state_emit(&self, app: &AppHandle) {
        let snap = self.snapshot().await;
        let _ = app.emit_to("main", "jjdr:team-state-changed", snap);
    }

    pub(crate) fn compute_next_poll_interval_secs(&self, base_interval: u32, in_bg: bool) -> u32 {
        let active_workers = self
            .active_worker_counter
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|f| f())
            .unwrap_or(0);
        let rl = self.api.rate_limit_info();
        let rest_interval = compute_adaptive_poll_interval_with_load_secs(
            base_interval as u64,
            in_bg,
            rl.remaining,
            rl.reset_ms,
            self.api.blocked_until_ms(),
            self.api.estimated_server_now_ms(),
            active_workers,
        );
        adjust_poll_interval_for_graphql_pressure(
            rest_interval,
            rl.graphql_remaining,
            self.api.is_graphql_rate_limited_now().is_some(),
        ) as u32
    }

    /// Re-verify authored PRs absent from page 1 (top 100 open PRs) or restored from
    /// persistent `authored_tracker`. Preserves entries in background at 0 API cost (flagging
    /// immediate foreground wakeup if any tracked PR was unverified), never untracks an open PR
    /// even if its body marker was stripped, and never drops entries on transient errors.
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn reconcile_missing_authored_prs(
        &self,
        in_bg: bool,
        now_ms: i64,
        tracked_authored_map: &HashMap<(String, u64), TrackedAuthoredPr>,
        prev_authored_snapshot: &[crate::team::types::ReviewRequestWithAssignments],
        prev_authored_map: &HashMap<(String, u64), crate::team::types::ReviewRequestWithAssignments>,
        seen_authored_prs: &mut std::collections::HashSet<(String, u64)>,
        next_authored: &mut Vec<crate::team::types::ReviewRequestWithAssignments>,
    ) {
        if in_bg {
            for prev in prev_authored_snapshot {
                let key = (prev.request.repo_url.to_ascii_lowercase(), prev.request.pr_number);
                if seen_authored_prs.insert(key) {
                    next_authored.push(prev.clone());
                }
            }
            if tracked_authored_map
                .keys()
                .any(|k| !seen_authored_prs.contains(k))
            {
                self.needs_fg_authored_reconcile
                    .store(true, Ordering::Release);
            }
            return;
        }
        let mut candidates: Vec<(String, u64)> = Vec::new();
        // Prioritize newest tracked PRs first (`AuthoredPrTracker::list()` is sorted newest-first)
        if let Ok(tracker) = self.authored_tracker.lock() {
            for tracked in tracker.list() {
                let key = (tracked.repo_url, tracked.pr_number);
                if !seen_authored_prs.contains(&key) && !candidates.contains(&key) {
                    candidates.push(key);
                }
            }
        }
        for prev in prev_authored_snapshot {
            let key = (prev.request.repo_url.to_ascii_lowercase(), prev.request.pr_number);
            if !seen_authored_prs.contains(&key) && !candidates.contains(&key) {
                candidates.push(key);
            }
        }
        const MISSING_RECONCILE_COOLDOWN_MS: i64 = 5 * 60 * 1_000;
        const MAX_MISSING_RECONCILE_PER_CYCLE: usize = 5;
        let mut fallback_checked = 0usize;
        for (cand_repo, cand_pr) in candidates {
            let key = (cand_repo.clone(), cand_pr);
            let rate_limited = self.api.is_rate_limited_now().is_some();
            let recently_checked = self
                .last_missing_reconcile
                .lock()
                .ok()
                .and_then(|g| g.get(&key).copied())
                .map(|ts| now_ms.saturating_sub(ts) < MISSING_RECONCILE_COOLDOWN_MS)
                .unwrap_or(false);
            if rate_limited || recently_checked || fallback_checked >= MAX_MISSING_RECONCILE_PER_CYCLE {
                if let Some(prev) = prev_authored_map.get(&key) {
                    seen_authored_prs.insert(key);
                    next_authored.push(prev.clone());
                }
                continue;
            }
            if let Ok(mut g) = self.last_missing_reconcile.lock() {
                if g.len() >= 128 && !g.contains_key(&key) {
                    g.clear();
                }
                g.insert(key.clone(), now_ms);
            }
            fallback_checked += 1;
            let has_prev = prev_authored_map.contains_key(&key);
            let fetch_res = if has_prev {
                self.api.fetch_pr_detail_with_etag(&cand_repo, cand_pr).await
            } else {
                self.api
                    .fetch_pr_detail(&cand_repo, cand_pr)
                    .await
                    .map(EtagFetch::Modified)
            };
            match fetch_res {
                Ok(EtagFetch::NotModified) => {
                    if let Some(prev) = prev_authored_map.get(&key) {
                        // A reviewer posting via `gh pr comment` may leave `/pulls/{n}` ETag 304.
                        // Re-check pending PRs on every 5m cycle, and done PRs on the longer 12m/20m cadence.
                        let has_pending = prev.assignments.iter().any(|a| {
                            a.status == crate::team::types::ReviewAssignmentStatus::Requested
                        });
                        let last_sub = self
                            .last_outgoing_sub_check
                            .lock()
                            .ok()
                            .and_then(|g| g.get(&key).copied())
                            .unwrap_or(0);
                        let should_recheck_sub = has_pending
                            || crate::team::rate_limit::should_poll_unchanged_pr_subresources(
                                false, false, last_sub, now_ms, in_bg,
                            );
                        if should_recheck_sub {
                            let cached_pr = self
                                .pulls_by_repo
                                .read()
                                .await
                                .iter()
                                .find(|(k, _)| k.eq_ignore_ascii_case(&cand_repo))
                                .and_then(|(_, list)| list.iter().find(|p| p.number == cand_pr).cloned());
                            let pr_detail_with_freshness = match cached_pr {
                                Some(pr_detail) => Some((pr_detail, false)),
                                None if has_pending => {
                                    match self.api.fetch_pr_detail(&cand_repo, cand_pr).await {
                                        Ok(detail) => {
                                            self.upsert_pulls_by_repo_slot(&cand_repo, &detail).await;
                                            Some((detail, true))
                                        }
                                        Err(_) => None,
                                    }
                                }
                                None => None,
                            };
                            if let Some((pr_detail, detail_is_fresh)) = pr_detail_with_freshness {
                                let tracked_opt = tracked_authored_map.get(&key);
                                if let Some(entry) = self
                                    .evaluate_outgoing_pr(
                                        &cand_repo,
                                        &pr_detail,
                                        tracked_opt,
                                        detail_is_fresh,
                                        false,
                                        now_ms,
                                        prev_authored_map,
                                    )
                                    .await
                                {
                                    seen_authored_prs.insert(key);
                                    next_authored.push(entry);
                                    continue;
                                }
                            }
                        }
                        seen_authored_prs.insert(key);
                        next_authored.push(prev.clone());
                    }
                }
                Ok(EtagFetch::Modified(pr_detail)) => {
                    let is_open = pr_detail.state.trim().is_empty()
                        || pr_detail.state.eq_ignore_ascii_case("open");
                    if is_open {
                        self.upsert_pulls_by_repo_slot(&cand_repo, &pr_detail).await;
                        let tracked_opt = tracked_authored_map.get(&key);
                        if crate::team::poller_classifier::has_jjdr_requested_reviewers(&pr_detail)
                            || tracked_opt.is_some()
                        {
                            if let Some(entry) = self
                                .evaluate_outgoing_pr(
                                    &cand_repo,
                                    &pr_detail,
                                    tracked_opt,
                                    true,
                                    false,
                                    now_ms,
                                    prev_authored_map,
                                )
                                .await
                            {
                                seen_authored_prs.insert(key);
                                next_authored.push(entry);
                            }
                        }
                    } else {
                        self.untrack_authored_pr(&cand_repo, cand_pr);
                        self.diagnostics.record(
                            "poller",
                            "cancelled",
                            &cand_repo,
                            cand_pr,
                            "pr_closed_or_merged",
                            Some(format!(
                                "PR 상태 '{}' 확인으로 Outgoing 추적 종료",
                                pr_detail.state
                            )),
                        );
                    }
                }
                Err(err) => {
                    if err.contains("HTTP 404") || err.contains("HTTP 410") {
                        self.untrack_authored_pr(&cand_repo, cand_pr);
                        self.diagnostics.record(
                            "poller",
                            "cancelled",
                            &cand_repo,
                            cand_pr,
                            "pr_not_found_404",
                            Some("PR 조회 404/410 응답으로 Outgoing 추적 종료".to_string()),
                        );
                    } else if let Some(prev) = prev_authored_map.get(&key) {
                        seen_authored_prs.insert(key);
                        next_authored.push(prev.clone());
                    }
                }
            }
        }
    }
}
