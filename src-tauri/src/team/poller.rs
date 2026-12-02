#[cfg(not(test))]
use std::collections::HashSet;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
#[cfg(not(test))]
use std::time::Duration;

use chrono::Utc;
use tokio::sync::{mpsc, watch, RwLock};

use crate::store::projects::PersistenceStore;
use crate::store::team_settings::TeamOrchestrationSettings;
#[cfg(not(test))]
use crate::team::baseline::AutoReviewBaselineStore;
use crate::team::baseline::BASELINE_CLOCK_SKEW_GRACE_MS;
#[cfg(not(test))]
use crate::team::github_api::EtagFetch;
use crate::team::github_api::{parse_rfc3339_ms, GhRestPull, GhRestReview, GithubApiClient};
use crate::team::identity::{detect_github_id_via_gh_with_host, resolve_preferred_github_host};
use crate::team::marker::parse_jjdr_review_marker;
use crate::team::remotes::{
    scan_project_remotes, urls_from_scanned_remotes, urls_from_scanned_remotes_with_forks,
};
use crate::team::types::{
    make_github_request_id, normalize_github_id, GithubTestResult, ReviewAssignmentStatus,
    ReviewAssignmentView, ReviewRequestPayload, ReviewRequestWithAssignments, TeamStatusSnapshot,
};

#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{debug, info, warn};

/// Events pushed from `GithubReviewPoller` to `AutoReviewOrchestrator`.
#[derive(Debug, Clone)]
pub enum PollerOrchestratorEvent {
    ReviewAssigned(ReviewRequestPayload),
    ReviewCancelled {
        repo_url: String,
        pr_number: u64,
        reason: String,
    },
}

/// Pure classifier: convert a GitHub REST Pull + its reviews into a `ReviewRequestWithAssignments`
/// for the author's Outgoing Reviews dashboard & card status bar.
pub fn build_authored_review_entry(
    repo_url: &str,
    pr: &GhRestPull,
    reviews: &[GhRestReview],
) -> ReviewRequestWithAssignments {
    let created_ms = parse_rfc3339_ms(&pr.created_at).unwrap_or_else(|| Utc::now().timestamp_millis());
    let updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(created_ms);
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    let request_id = make_github_request_id(repo_url, pr.number, &pr.head.sha);

    let mut latest_by_reviewer: HashMap<String, (ReviewAssignmentStatus, i64, Option<String>)> =
        HashMap::new();

    // 1. Apply submitted GitHub reviews in chronological order (latest verdict wins per reviewer)
    for rev in reviews {
        let Some(login) = rev.user.as_ref().and_then(|u| normalize_github_id(&u.login)) else {
            continue;
        };
        if login == author_id {
            continue;
        }
        let status = match rev.state.trim().to_ascii_uppercase().as_str() {
            "APPROVED" => ReviewAssignmentStatus::Approved,
            "CHANGES_REQUESTED" => ReviewAssignmentStatus::ChangesRequested,
            "COMMENTED" => ReviewAssignmentStatus::Commented,
            "DISMISSED" => ReviewAssignmentStatus::Dismissed,
            _ => continue,
        };
        let ts = rev
            .submitted_at
            .as_deref()
            .and_then(parse_rfc3339_ms)
            .unwrap_or(updated_ms);
        let commit_matches = rev
            .commit_id
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(&pr.head.sha))
            .unwrap_or(true);
        let detail = if commit_matches {
            None
        } else {
            Some("Reviewed older commit".to_string())
        };
        match latest_by_reviewer.get(&login) {
            Some((_, prev_ts, _)) if *prev_ts > ts => {}
            _ => {
                latest_by_reviewer.insert(login, (status, ts, detail));
            }
        }
    }

    // 2. Any currently pending `requested_reviewers` override older verdicts back to `Requested`
    //    (e.g. author re-requested review after pushing fixes).
    for req_user in &pr.requested_reviewers {
        let Some(login) = normalize_github_id(&req_user.login) else {
            continue;
        };
        if login == author_id {
            continue;
        }
        latest_by_reviewer.insert(login, (ReviewAssignmentStatus::Requested, updated_ms, None));
    }

    let mut assignments: Vec<ReviewAssignmentView> = latest_by_reviewer
        .into_iter()
        .map(|(reviewer_id, (status, ts, detail))| ReviewAssignmentView {
            request_id: request_id.clone(),
            reviewer_id,
            status,
            detail,
            updated_ms: ts,
        })
        .collect();
    assignments.sort_by(|a, b| a.reviewer_id.cmp(&b.reviewer_id));

    let request = ReviewRequestPayload {
        request_id,
        repo_url: repo_url.to_string(),
        pr_number: pr.number,
        pr_url: pr.html_url.clone(),
        pr_title: pr.title.clone(),
        base_branch: pr.base.ref_name.clone(),
        head_branch: pr.head.ref_name.clone(),
        head_sha: pr.head.sha.clone(),
        author_id,
        created_ms,
        updated_ms,
        is_draft: pr.draft,
        labels: pr.labels.iter().map(|l| l.name.clone()).collect(),
    };

    ReviewRequestWithAssignments {
        request,
        assignments,
    }
}

/// Pure check: returns true if `me` already submitted a non-dismissed review on `head_sha`.
pub fn has_already_reviewed_sha(
    reviews: &[GhRestReview],
    my_github_id: &str,
    head_sha: &str,
) -> bool {
    reviews.iter().any(|r| {
        let same_user = r
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_github_id);
        let same_sha = r
            .commit_id
            .as_deref()
            .map(|c| c.eq_ignore_ascii_case(head_sha))
            .unwrap_or(false);
        let substantive = matches!(
            r.state.trim().to_ascii_uppercase().as_str(),
            "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"
        );
        same_user && same_sha && substantive
    })
}

/// Pure check: extract incoming `ReviewRequestPayload` if and only if:
/// 1. `pr` is open, authored by someone else, and currently requests `my_github_id` on GitHub.
/// 2. `pr.body` carries a hidden `<!-- jjdr:auto-review {...} -->` marker that includes `my_github_id`
///    (guaranteeing manual GitHub Web review requests never trigger automated AI reviews).
/// 3. The request occurred at/after `enabled_since_ms` (or a new commit was pushed after enable on
///    an already-marked PR) and was not captured in the pre-enable baseline snapshot.
pub fn extract_incoming_request_for_me(
    repo_url: &str,
    pr: &GhRestPull,
    my_github_id: &str,
    now_ms: i64,
    enabled_since_ms: Option<i64>,
    is_baseline_skipped: bool,
) -> Option<ReviewRequestPayload> {
    if !pr.state.eq_ignore_ascii_case("open") || pr.number == 0 || pr.head.sha.trim().is_empty() {
        return None;
    }
    let author_id = pr
        .user
        .as_ref()
        .and_then(|u| normalize_github_id(&u.login))
        .unwrap_or_default();
    if author_id == my_github_id {
        return None;
    }

    let requested_me = pr.requested_reviewers.iter().any(|u| {
        normalize_github_id(&u.login).as_deref() == Some(my_github_id)
    });
    if !requested_me {
        return None;
    }

    // Only PRs explicitly requested via `jjdr` (hidden HTML comment marker) qualify for auto-review.
    let marker = pr.body.as_deref().and_then(parse_jjdr_review_marker)?;
    if !marker.includes_reviewer(my_github_id) {
        return None;
    }

    let created_ms = parse_rfc3339_ms(&pr.created_at).unwrap_or(now_ms);
    let updated_ms = parse_rfc3339_ms(&pr.updated_at).unwrap_or(created_ms);

    if let Some(cutoff_ms) = enabled_since_ms {
        let fresh_explicit_request = marker.ts > cutoff_ms + BASELINE_CLOCK_SKEW_GRACE_MS;
        if is_baseline_skipped && !fresh_explicit_request {
            return None;
        }
        let is_fresh_marker = marker.ts >= cutoff_ms;
        let is_new_commit_after_enable = !marker.sha.is_empty()
            && !marker.sha.eq_ignore_ascii_case(&pr.head.sha)
            && updated_ms >= cutoff_ms;
        if !is_fresh_marker && !is_new_commit_after_enable {
            return None;
        }
    } else if is_baseline_skipped {
        return None;
    }

    let request_id = make_github_request_id(repo_url, pr.number, &pr.head.sha);
    Some(ReviewRequestPayload {
        request_id,
        repo_url: repo_url.to_string(),
        pr_number: pr.number,
        pr_url: pr.html_url.clone(),
        pr_title: pr.title.clone(),
        base_branch: pr.base.ref_name.clone(),
        head_branch: pr.head.ref_name.clone(),
        head_sha: pr.head.sha.clone(),
        author_id,
        created_ms,
        updated_ms,
        is_draft: pr.draft,
        labels: pr.labels.iter().map(|l| l.name.clone()).collect(),
    })
}

/// Background GitHub / GHE ETag polling runtime for automated team PR reviews.
pub struct GithubReviewPoller {
    api: Arc<GithubApiClient>,
    snapshot: RwLock<TeamStatusSnapshot>,
    detected_github_id: RwLock<Option<String>>,
    /// Per-repo latest open pulls snapshot cached in memory so `304 Not Modified` preserves state.
    #[allow(dead_code)]
    pulls_by_repo: RwLock<HashMap<String, Vec<GhRestPull>>>,
    /// Per `(repo, pr_number)` latest GitHub reviews cached in memory so `304` preserves state.
    #[allow(dead_code)]
    reviews_by_pr: RwLock<HashMap<(String, u64), Vec<GhRestReview>>>,
    /// Latest authored PRs with reviewer statuses exposed to frontend.
    authored_reviews: RwLock<Vec<ReviewRequestWithAssignments>>,
    /// Track PRs that were previously requested to `me` so unrequest/close triggers auto-cancel.
    #[cfg(not(test))]
    seen_requested_prs: Mutex<HashSet<(String, u64)>>,
    /// Persistent first-enable baseline preventing any pre-enable review requests from flooding.
    #[cfg(not(test))]
    baseline: Mutex<AutoReviewBaselineStore>,
    orchestrator_tx: Mutex<Option<mpsc::UnboundedSender<PollerOrchestratorEvent>>>,
    wakeup_tx: watch::Sender<u64>,
    #[allow(dead_code)]
    wakeup_rx: watch::Receiver<u64>,
}

impl GithubReviewPoller {
    #[allow(unused_variables)]
    pub fn new(config_dir: &Path, api: Arc<GithubApiClient>) -> Arc<Self> {
        let (wakeup_tx, wakeup_rx) = watch::channel(0u64);
        Arc::new(Self {
            api,
            snapshot: RwLock::new(TeamStatusSnapshot {
                enabled: false,
                state: "disabled".to_string(),
                github_id: None,
                watched_repos: Vec::new(),
                poll_interval_secs: 60,
                last_poll_ms: None,
                etag_hit_count: 0,
                total_poll_requests: 0,
                rate_limit_remaining: None,
                rate_limit_reset_ms: None,
                last_error: None,
            }),
            detected_github_id: RwLock::new(None),
            pulls_by_repo: RwLock::new(HashMap::new()),
            reviews_by_pr: RwLock::new(HashMap::new()),
            authored_reviews: RwLock::new(Vec::new()),
            #[cfg(not(test))]
            seen_requested_prs: Mutex::new(HashSet::new()),
            #[cfg(not(test))]
            baseline: Mutex::new(AutoReviewBaselineStore::load(config_dir)),
            orchestrator_tx: Mutex::new(None),
            wakeup_tx,
            wakeup_rx,
        })
    }

    pub fn api(&self) -> &Arc<GithubApiClient> {
        &self.api
    }

    pub fn attach_orchestrator_tx(&self, tx: mpsc::UnboundedSender<PollerOrchestratorEvent>) {
        if let Ok(mut g) = self.orchestrator_tx.lock() {
            *g = Some(tx);
        }
    }

    /// Wake the background poller immediately (on settings save, project change, or manual Refresh).
    pub fn notify_wakeup(&self, clear_etags: bool) {
        if clear_etags {
            self.api.clear_etag_cache();
        }
        let next = self.wakeup_tx.borrow().wrapping_add(1);
        let _ = self.wakeup_tx.send(next);
    }

    pub async fn snapshot(&self) -> TeamStatusSnapshot {
        let mut snap = self.snapshot.read().await.clone();
        snap.etag_hit_count = self.api.etag_hit_count();
        snap.total_poll_requests = self.api.total_request_count();
        let rl = self.api.rate_limit_info();
        snap.rate_limit_remaining = rl.remaining;
        snap.rate_limit_reset_ms = rl.reset_ms;
        snap
    }

    pub async fn list_authored_reviews(&self) -> Vec<ReviewRequestWithAssignments> {
        self.authored_reviews.read().await.clone()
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
        let local_repos = urls_from_scanned_remotes(&scanned);
        let team = store.get_settings().await.team;
        let effective_host_override = host_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let saved = team.github_host_override.trim();
                (!saved.is_empty()).then_some(saved)
            });

        let detected =
            detect_github_id_via_gh_with_host(&local_repos, effective_host_override).await?;
        let repos = urls_from_scanned_remotes_with_forks(&scanned, Some(&detected)).await;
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
        let host_override = (!team.github_host_override.trim().is_empty())
            .then_some(team.github_host_override.as_str());
        let detected = detect_github_id_via_gh_with_host(repos, host_override).await?;
        *self.detected_github_id.write().await = Some(detected.clone());
        Ok(detected)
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
        let local_repos = urls_from_scanned_remotes(&scanned);
        let team = store.get_settings().await.team;

        let effective_host_override = host_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let saved = team.github_host_override.trim();
                (!saved.is_empty()).then_some(saved)
            });

        let gh_id = if local_repos.is_empty() {
            None
        } else if let Some(manual) = normalize_github_id(&team.github_id_override) {
            Some(manual)
        } else if let Some(cached) = self.detected_github_id.read().await.clone() {
            Some(cached)
        } else {
            detect_github_id_via_gh_with_host(&local_repos, effective_host_override)
                .await
                .ok()
        };
        let watched = urls_from_scanned_remotes_with_forks(&scanned, gh_id.as_deref()).await;

        let preferred_host =
            resolve_preferred_github_host(effective_host_override, &watched).await;

        let res = self.api.test_connection(&preferred_host, watched.len()).await;
        if let Some(ref login) = res.github_id {
            *self.detected_github_id.write().await = Some(login.clone());
        }
        res
    }

    #[cfg(not(test))]
    pub fn spawn_supervisor(
        self: &Arc<Self>,
        app: AppHandle,
        store: Arc<PersistenceStore>,
    ) {
        let poller = Arc::clone(self);
        let mut rx = self.wakeup_rx.clone();

        tauri::async_runtime::spawn(async move {
            loop {
                let team = store.get_settings().await.team;
                if !team.enabled {
                    poller.set_disabled_state(&app, &team).await;
                    if rx.changed().await.is_err() {
                        break;
                    }
                    continue;
                }

                let interval_secs = poller.run_poll_cycle(&app, &store, &team).await;

                // Small deterministic jitter (0..=2s) avoids thundering herd when teams start together
                let jitter_ms = (Utc::now().timestamp_millis().unsigned_abs() % 2_000) as u64;
                let sleep_dur = Duration::from_secs(interval_secs as u64)
                    + Duration::from_millis(jitter_ms);

                tokio::select! {
                    _ = tokio::time::sleep(sleep_dur) => {},
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                    }
                }
            }
        });
    }

    /// Execute one full ETag-conditional poll cycle across all watched repositories (including forks).
    /// Returns the recommended next sleep interval in seconds (backing off if rate limit is low).
    #[cfg(not(test))]
    pub async fn run_poll_cycle(
        &self,
        app: &AppHandle,
        store: &PersistenceStore,
        team: &TeamOrchestrationSettings,
    ) -> u32 {
        let base_interval = team.effective_poll_interval_secs();
        let projects = store.list_projects().await;
        let scanned = scan_project_remotes(&projects).await;
        let local_repos = urls_from_scanned_remotes(&scanned);

        let github_id = match self.resolve_github_id(team, &local_repos).await {
            Ok(id) => id,
            Err(err) => {
                self.set_error_state(
                    app,
                    team,
                    local_repos,
                    format!("GitHub ID detection failed: {}", err),
                )
                .await;
                return base_interval;
            }
        };

        // Include fork parent / upstream repos so fork users receive & track upstream PRs seamlessly!
        let watched_repos =
            urls_from_scanned_remotes_with_forks(&scanned, Some(&github_id)).await;

        if watched_repos.is_empty() {
            self.set_active_state(app, team, &github_id, watched_repos, None)
                .await;
            return base_interval;
        }

        let mut last_error: Option<String> = None;
        let mut any_repo_changed = false;
        let mut current_requested_prs: HashSet<(String, u64)> = HashSet::new();
        let mut next_authored: Vec<ReviewRequestWithAssignments> = Vec::new();
        let now_ms = Utc::now().timestamp_millis();
        let cutoff_ms = {
            let mut bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
            bl.ensure_session(team.enabled_since_ms, now_ms)
        };

        // Prune stale repos that are no longer registered in jjdr
        {
            let watched_set: HashSet<&str> = watched_repos.iter().map(|s| s.as_str()).collect();
            let mut pulls_guard = self.pulls_by_repo.write().await;
            pulls_guard.retain(|k, _| watched_set.contains(k.as_str()));
        }

        for repo_url in &watched_repos {
            let repo_fetch_ok = match self.api.fetch_open_pulls_with_etag(repo_url, true).await {
                Ok(EtagFetch::NotModified) => {
                    debug!("GitHub ETag 304 Not Modified for {}", repo_url);
                    true
                }
                Ok(EtagFetch::Modified(pulls)) => {
                    any_repo_changed = true;
                    let mut guard = self.pulls_by_repo.write().await;
                    guard.insert(repo_url.clone(), pulls);
                    true
                }
                Err(err) => {
                    warn!("GitHub poll error for {}: {}", repo_url, err);
                    last_error = Some(err);
                    false
                }
            };

            let cached_pulls = {
                self.pulls_by_repo
                    .read()
                    .await
                    .get(repo_url)
                    .cloned()
                    .unwrap_or_default()
            };

            // First poll for this repo in the current enable session: snapshot all pre-existing
            // open PRs requesting `github_id` into the persistent baseline so pre-enable requests never flood.
            if repo_fetch_ok {
                let mut bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
                if !bl.is_repo_seeded(repo_url) {
                    let mut seeded_count = 0usize;
                    for pr in &cached_pulls {
                        let requested_me = pr.requested_reviewers.iter().any(|u| {
                            normalize_github_id(&u.login).as_deref() == Some(github_id.as_str())
                        });
                        if !requested_me {
                            continue;
                        }
                        let is_clearly_post_enable = pr
                            .body
                            .as_deref()
                            .and_then(parse_jjdr_review_marker)
                            .map(|m| m.ts > cutoff_ms + BASELINE_CLOCK_SKEW_GRACE_MS)
                            .unwrap_or(false);
                        if !is_clearly_post_enable {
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
            }

            for pr in &cached_pulls {
                let author_id = pr
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login))
                    .unwrap_or_default();

                // A) Outgoing PRs authored by me
                if author_id == github_id {
                    let reviews = self
                        .fetch_pr_reviews_cached(repo_url, pr.number)
                        .await;
                    next_authored.push(build_authored_review_entry(repo_url, pr, &reviews));
                    continue;
                }

                // B) Incoming PRs where I am requested as reviewer
                let requested_me = pr.requested_reviewers.iter().any(|u| {
                    normalize_github_id(&u.login).as_deref() == Some(github_id.as_str())
                });
                if !requested_me {
                    continue;
                }
                current_requested_prs.insert((repo_url.clone(), pr.number));

                if team.auto_review_paused {
                    continue;
                }

                let is_baseline_skipped = {
                    let bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
                    bl.is_skipped(repo_url, pr.number, &pr.head.sha)
                };

                let Some(payload) = extract_incoming_request_for_me(
                    repo_url,
                    pr,
                    &github_id,
                    now_ms,
                    Some(cutoff_ms),
                    is_baseline_skipped,
                ) else {
                    continue;
                };

                // Check if I already reviewed this exact commit on GitHub Web / another PC
                let reviews = self
                    .fetch_pr_reviews_cached(repo_url, pr.number)
                    .await;
                if has_already_reviewed_sha(&reviews, &github_id, &payload.head_sha) {
                    debug!(
                        "Skipping PR #{} ({}): @{} already reviewed SHA {}",
                        payload.pr_number, repo_url, github_id, payload.head_sha
                    );
                    continue;
                }

                if let Ok(guard) = self.orchestrator_tx.lock() {
                    if let Some(ref tx) = *guard {
                        let _ = tx.send(PollerOrchestratorEvent::ReviewAssigned(payload));
                    }
                }
            }
        }

        // Detect PRs that were previously requested to me and are now closed/merged/unrequested
        if last_error.is_none() {
            let removed: Vec<(String, u64)> = {
                let mut seen = self.seen_requested_prs.lock().unwrap_or_else(|e| e.into_inner());
                let dropped: Vec<(String, u64)> = seen
                    .iter()
                    .filter(|pair| !current_requested_prs.contains(*pair))
                    .cloned()
                    .collect();
                *seen = current_requested_prs;
                dropped
            };
            for (repo_url, pr_number) in removed {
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
        }

        // Update authored reviews and emit event only if changed
        next_authored.sort_by(|a, b| b.request.updated_ms.cmp(&a.request.updated_ms));
        let authored_changed = {
            let mut guard = self.authored_reviews.write().await;
            if *guard != next_authored {
                *guard = next_authored.clone();
                true
            } else {
                false
            }
        };
        if authored_changed || any_repo_changed {
            let _ = app.emit_to("main", "jjdr:team-authored-changed", &next_authored);
        }

        self.set_active_state(app, team, &github_id, watched_repos, last_error)
            .await;

        // Adaptive backoff if GitHub API rate limit is running low
        let rl = self.api.rate_limit_info();
        if let Some(rem) = rl.remaining {
            if rem < 50 {
                return base_interval.max(180);
            }
            if rem < 200 {
                return base_interval.max(120);
            }
        }
        base_interval
    }

    #[cfg(not(test))]
    async fn fetch_pr_reviews_cached(&self, repo_url: &str, pr_number: u64) -> Vec<GhRestReview> {
        let key = (repo_url.to_string(), pr_number);
        match self.api.fetch_pr_reviews_with_etag(repo_url, pr_number, true).await {
            Ok(EtagFetch::Modified(list)) => {
                let mut guard = self.reviews_by_pr.write().await;
                if guard.len() > 256 && !guard.contains_key(&key) {
                    guard.clear();
                }
                guard.insert(key, list.clone());
                list
            }
            Ok(EtagFetch::NotModified) | Err(_) => self
                .reviews_by_pr
                .read()
                .await
                .get(&key)
                .cloned()
                .unwrap_or_default(),
        }
    }

    #[cfg(not(test))]
    async fn emit_snapshot(&self, app: &AppHandle) {
        let snap = self.snapshot().await;
        let _ = app.emit_to("main", "jjdr:team-state-changed", snap);
    }

    #[cfg(not(test))]
    async fn set_disabled_state(&self, app: &AppHandle, team: &TeamOrchestrationSettings) {
        {
            let mut snap = self.snapshot.write().await;
            snap.enabled = false;
            snap.state = "disabled".to_string();
            snap.poll_interval_secs = team.effective_poll_interval_secs();
            snap.last_error = None;
        }
        self.emit_snapshot(app).await;
    }

    #[cfg(not(test))]
    async fn set_error_state(
        &self,
        app: &AppHandle,
        team: &TeamOrchestrationSettings,
        watched_repos: Vec<String>,
        err: String,
    ) {
        {
            let mut snap = self.snapshot.write().await;
            snap.enabled = team.enabled;
            snap.state = "error".to_string();
            snap.watched_repos = watched_repos;
            snap.poll_interval_secs = team.effective_poll_interval_secs();
            snap.last_poll_ms = Some(Utc::now().timestamp_millis());
            snap.last_error = Some(err);
        }
        self.emit_snapshot(app).await;
    }

    #[cfg(not(test))]
    async fn set_active_state(
        &self,
        app: &AppHandle,
        team: &TeamOrchestrationSettings,
        github_id: &str,
        watched_repos: Vec<String>,
        last_error: Option<String>,
    ) {
        {
            let mut snap = self.snapshot.write().await;
            snap.enabled = team.enabled;
            snap.state = if last_error.is_some() {
                "error".to_string()
            } else if team.auto_review_paused {
                "paused".to_string()
            } else {
                "active".to_string()
            };
            snap.github_id = Some(github_id.to_string());
            snap.watched_repos = watched_repos;
            snap.poll_interval_secs = team.effective_poll_interval_secs();
            snap.last_poll_ms = Some(Utc::now().timestamp_millis());
            snap.last_error = last_error;
        }
        self.emit_snapshot(app).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::{GhRestBranchRef, GhRestUser};
    use crate::team::marker::upsert_jjdr_review_marker;

    fn sample_pull(
        author: &str,
        reviewers: &[&str],
        updated_at: &str,
        head_sha: &str,
        body: Option<String>,
    ) -> GhRestPull {
        GhRestPull {
            number: 42,
            html_url: "https://github.corp.com/org/app/pull/42".into(),
            title: "Add ETag polling".into(),
            state: "open".into(),
            draft: false,
            body,
            created_at: updated_at.into(),
            updated_at: updated_at.into(),
            user: Some(GhRestUser {
                login: author.into(),
                name: None,
                avatar_url: None,
            }),
            base: GhRestBranchRef {
                ref_name: "main".into(),
                sha: "base111".into(),
            },
            head: GhRestBranchRef {
                ref_name: "feat/etag".into(),
                sha: head_sha.into(),
            },
            labels: vec![],
            requested_reviewers: reviewers
                .iter()
                .map(|r| GhRestUser {
                    login: (*r).into(),
                    name: None,
                    avatar_url: None,
                })
                .collect(),
        }
    }

    #[test]
    fn requires_jjdr_marker_and_blocks_pre_enable_or_manual_github_requests() {
        let enabled_ms = parse_rfc3339_ms("2026-12-01T12:00:00Z").unwrap();
        let now_ms = enabled_ms + 60_000;

        // 1. Plain PR requested on GitHub Web (no jjdr hidden marker) -> REJECTED
        let manual_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:30Z", "head999", Some("Plain PR".into()));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &manual_pr, "bob", now_ms, Some(enabled_ms), false).is_none());

        // 2. PR with jjdr marker only for bob, while charlie was added on GitHub Web -> bob OK, charlie REJECTED
        let post_body = upsert_jjdr_review_marker("Summary", &["bob".into()], "head999", enabled_ms + 10_000);
        let post_pr = sample_pull("alice", &["bob", "charlie"], "2026-12-01T12:00:10Z", "head999", Some(post_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &post_pr, "bob", now_ms, Some(enabled_ms), false).is_some());
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &post_pr, "charlie", now_ms, Some(enabled_ms), false).is_none());

        // 3. Pre-enable jjdr PR (ts < enabled_ms, same SHA), even if commented later -> REJECTED
        let pre_body = upsert_jjdr_review_marker("Old PR", &["bob".into()], "head999", enabled_ms - 60_000);
        let pre_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:45Z", "head999", Some(pre_body.clone()));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &pre_pr, "bob", now_ms, Some(enabled_ms), false).is_none());
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &pre_pr, "bob", now_ms, Some(enabled_ms), true).is_none());

        // 4. 2nd review round: author pushes new commit `head_v2` after enable -> ACCEPTED
        let round2_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:45Z", "head_v2", Some(pre_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &round2_pr, "bob", now_ms, Some(enabled_ms), false).is_some());

        // 5. PR was in baseline (requested on GitHub Web before enable) then explicitly requested via jjdr after enable -> ACCEPTED
        let retro_body = upsert_jjdr_review_marker("Created earlier", &["bob".into()], "head999", enabled_ms + 30_000);
        let retro_pr = sample_pull("alice", &["bob"], "2026-12-01T12:00:30Z", "head999", Some(retro_body));
        assert!(extract_incoming_request_for_me("github.corp.com/org/app", &retro_pr, "bob", now_ms, Some(enabled_ms), true).is_some());
    }

    #[test]
    fn builds_authored_review_statuses_from_github_reviews_and_pending_requests() {
        let pr = sample_pull("alice", &["charlie"], "2026-12-01T11:30:00Z", "head999", None);
        let reviews = vec![
            GhRestReview {
                user: Some(GhRestUser {
                    login: "bob".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "APPROVED".into(),
                commit_id: Some("head999".into()),
                submitted_at: Some("2026-12-01T11:40:00Z".into()),
            },
            GhRestReview {
                user: Some(GhRestUser {
                    login: "charlie".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "CHANGES_REQUESTED".into(),
                commit_id: Some("oldsha".into()),
                submitted_at: Some("2026-12-01T11:00:00Z".into()),
            },
        ];

        let entry = build_authored_review_entry("github.corp.com/org/app", &pr, &reviews);
        assert_eq!(entry.assignments.len(), 2);
        assert_eq!(entry.assignments[0].reviewer_id, "bob");
        assert_eq!(entry.assignments[0].status, ReviewAssignmentStatus::Approved);
        assert_eq!(entry.assignments[1].reviewer_id, "charlie");
        assert_eq!(entry.assignments[1].status, ReviewAssignmentStatus::Requested);

        assert!(has_already_reviewed_sha(&reviews, "bob", "head999"));
        assert!(!has_already_reviewed_sha(&reviews, "charlie", "head999"));
    }
}
