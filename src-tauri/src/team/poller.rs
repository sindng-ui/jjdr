use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(not(test))]
use std::time::Duration;

#[cfg(not(test))]
use chrono::Utc;
use tokio::sync::{mpsc, watch, RwLock};

#[cfg(not(test))]
use crate::store::projects::PersistenceStore;
use crate::store::team_settings::ReviewModelTier;
#[cfg(not(test))]
use crate::store::team_settings::TeamOrchestrationSettings;
use crate::team::authored_tracker::AuthoredPrTracker;
#[cfg(not(test))]
use crate::team::baseline::AutoReviewBaselineStore;
use crate::team::diagnostics::TeamDiagnosticLog;
#[cfg(not(test))]
use crate::team::github_api::EtagFetch;
#[cfg(not(test))]
use crate::team::github_api_types::parse_rfc3339_ms;
use crate::team::github_api::{GhRestPull, GithubApiClient};
#[cfg(not(test))]
use crate::team::marker::parse_jjdr_review_marker;
#[cfg(not(test))]
use crate::team::poller_authored::merge_concurrent_optimistic_authored;
#[cfg(not(test))]
use crate::team::poller_authored_helpers::{
    effective_authored_activity_ms, FormalDetailFetchState,
};
#[cfg(not(test))]
use crate::team::poller_cache::fetch_pr_reviews_strict;
#[cfg(not(test))]
use crate::team::identity::resolve_preferred_github_host;
#[cfg(not(test))]
use crate::team::poller_discovery::{discover_active_pr_repos, normalize_watched_repo_entries};
use crate::team::poller_discovery::DiscoveryState;
use crate::team::poller_cache::{PollerSharedCaches, PrIssueCommentCache, PrReviewCache};
pub use crate::team::poller_classifier::{
    build_authored_review_entry, build_authored_review_entry_with_comments,
    build_authored_review_entry_with_fallback_marker,
    build_authored_review_entry_with_fallback_marker_at, extract_incoming_request_for_me,
    has_already_reviewed_sha, has_already_reviewed_sha_since, has_jjdr_requested_reviewers,
    should_cancel_dropped_incoming_review,
};
#[cfg(not(test))]
use crate::team::remotes::{
    scan_project_remotes, urls_from_scanned_remotes, urls_from_scanned_remotes_with_forks,
};
#[cfg(not(test))]
use crate::team::rereview::assess_github_rereview;
#[cfg(not(test))]
use crate::team::types::normalize_github_id;
use crate::team::types::{
    MyAuthoredOpenPr, ReviewRequestPayload, ReviewRequestWithAssignments, TeamStatusSnapshot,
};

#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{debug, warn};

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

pub(crate) type HandledIncomingChecker =
    Arc<dyn Fn(&str, u64, &str, i64, ReviewModelTier, bool) -> bool + Send + Sync>;
pub(crate) type ActiveWorkerCounter = Arc<dyn Fn() -> usize + Send + Sync>;

/// Background GitHub / GHE ETag polling runtime for automated team PR reviews.
pub struct GithubReviewPoller {
    pub(crate) api: Arc<GithubApiClient>,
    #[allow(dead_code)]
    pub(crate) diagnostics: Arc<TeamDiagnosticLog>,
    pub(crate) snapshot: RwLock<TeamStatusSnapshot>,
    pub(crate) detected_github_id: Arc<RwLock<Option<String>>>,
    pub(crate) resolved_fallback_host: RwLock<Option<String>>,
    /// Per-repo latest open pulls snapshot cached in memory so `304 Not Modified` preserves state.
    #[allow(dead_code)]
    pub(crate) pulls_by_repo: Arc<RwLock<HashMap<String, Vec<GhRestPull>>>>,
    /// Bounded LRU cache of per-PR GitHub reviews synchronized with `GithubApiClient` ETags.
    #[allow(dead_code)]
    pub(crate) reviews_cache: Arc<RwLock<PrReviewCache>>,
    /// Bounded cache of per-PR issue comments (`gh pr comment` path) synchronized with ETags.
    #[allow(dead_code)]
    pub(crate) issue_comments_cache: Arc<RwLock<PrIssueCommentCache>>,
    /// Additional normalized repos explicitly targeted by author review requests so fork/remote
    /// mismatches never cause requested PRs to drop out of `My Open PRs`.
    extra_watched_repos: RwLock<HashSet<String>>,
    /// Latest authored PRs with reviewer statuses exposed to frontend.
    pub(crate) authored_reviews: RwLock<Vec<ReviewRequestWithAssignments>>,
    /// Latest open PRs authored by the current GitHub user (regardless of jjdr review requests).
    pub(crate) my_open_prs: RwLock<Vec<MyAuthoredOpenPr>>,
    /// Serializes concurrent `run_poll_cycle` calls (supervisor + manual Refresh + post-request).
    #[cfg(not(test))]
    poll_mutex: tokio::sync::Mutex<()>,
    #[cfg(not(test))]
    pub(crate) seen_requested_prs: Mutex<HashMap<(String, u64), String>>,
    #[cfg(not(test))]
    pub(crate) last_review_detail_fetch: Mutex<HashMap<(String, u64), FormalDetailFetchState>>,
    #[cfg(not(test))]
    pub(crate) last_authored_force_refresh: Mutex<HashMap<(String, u64), (i64, u8)>>,
    #[cfg(not(test))]
    pub(crate) last_outgoing_sub_check: Mutex<HashMap<(String, u64), i64>>,
    #[cfg(not(test))]
    pub(crate) last_missing_reconcile: Mutex<HashMap<(String, u64), i64>>,
    #[cfg(not(test))]
    pub(crate) baseline: Mutex<AutoReviewBaselineStore>,
    pub(crate) authored_tracker: Mutex<AuthoredPrTracker>,
    pub(crate) orchestrator_tx: Mutex<Option<mpsc::UnboundedSender<PollerOrchestratorEvent>>>,
    pub(crate) handled_incoming_checker: Mutex<Option<HandledIncomingChecker>>,
    pub(crate) active_worker_counter: Mutex<Option<ActiveWorkerCounter>>,
    main_in_background: AtomicBool,
    pub(crate) needs_fg_authored_reconcile: AtomicBool,
    #[allow(dead_code)]
    pub(crate) authored_mutation_gen: AtomicU64,
    #[cfg(not(test))]
    pub(crate) recent_optimistic_authored: RwLock<HashMap<(String, u64), (u64, Option<ReviewRequestWithAssignments>)>>,
    #[cfg(not(test))]
    pub(crate) verify_poll_gen: AtomicU64,
    #[cfg(not(test))]
    pub(crate) pending_verify_prs: Mutex<Vec<(String, u64)>>,
    last_system_wakeup_ms: AtomicU64,
    #[allow(dead_code)]
    pub(crate) discovery: Mutex<DiscoveryState>,
    wakeup_tx: watch::Sender<u64>,
    #[allow(dead_code)]
    wakeup_rx: watch::Receiver<u64>,
}

impl GithubReviewPoller {
    #[allow(unused_variables)]
    pub fn new(
        config_dir: &Path,
        api: Arc<GithubApiClient>,
        diagnostics: Arc<TeamDiagnosticLog>,
    ) -> Arc<Self> {
        let (wakeup_tx, wakeup_rx) = watch::channel(0u64);
        Arc::new(Self {
            api,
            diagnostics,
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
            detected_github_id: Arc::new(RwLock::new(None)),
            resolved_fallback_host: RwLock::new(None),
            pulls_by_repo: Arc::new(RwLock::new(HashMap::new())),
            reviews_cache: Arc::new(RwLock::new(PrReviewCache::new())),
            issue_comments_cache: Arc::new(RwLock::new(PrIssueCommentCache::with_capacity(128))),
            extra_watched_repos: RwLock::new(HashSet::new()),
            authored_reviews: RwLock::new(Vec::new()),
            my_open_prs: RwLock::new(Vec::new()),
            #[cfg(not(test))]
            poll_mutex: tokio::sync::Mutex::new(()),
            #[cfg(not(test))]
            seen_requested_prs: Mutex::new(HashMap::new()),
            #[cfg(not(test))]
            last_review_detail_fetch: Mutex::new(HashMap::new()),
            #[cfg(not(test))]
            last_authored_force_refresh: Mutex::new(HashMap::new()),
            #[cfg(not(test))]
            last_outgoing_sub_check: Mutex::new(HashMap::new()),
            #[cfg(not(test))]
            last_missing_reconcile: Mutex::new(HashMap::new()),
            #[cfg(not(test))]
            baseline: Mutex::new(AutoReviewBaselineStore::load(config_dir)),
            authored_tracker: Mutex::new(AuthoredPrTracker::load(config_dir)),
            orchestrator_tx: Mutex::new(None),
            handled_incoming_checker: Mutex::new(None),
            active_worker_counter: Mutex::new(None),
            main_in_background: AtomicBool::new(false),
            needs_fg_authored_reconcile: AtomicBool::new(false),
            authored_mutation_gen: AtomicU64::new(0),
            #[cfg(not(test))]
            recent_optimistic_authored: RwLock::new(HashMap::new()),
            #[cfg(not(test))]
            verify_poll_gen: AtomicU64::new(0),
            #[cfg(not(test))]
            pending_verify_prs: Mutex::new(Vec::new()),
            last_system_wakeup_ms: AtomicU64::new(0),
            discovery: Mutex::new(DiscoveryState::default()),
            wakeup_tx,
            wakeup_rx,
        })
    }

    pub fn api(&self) -> &Arc<GithubApiClient> {
        &self.api
    }

    pub fn detected_github_id_handle(&self) -> Arc<RwLock<Option<String>>> {
        Arc::clone(&self.detected_github_id)
    }

    pub fn shared_caches(&self) -> PollerSharedCaches {
        PollerSharedCaches {
            pulls_by_repo: Arc::clone(&self.pulls_by_repo),
            reviews_cache: Arc::clone(&self.reviews_cache),
            issue_comments_cache: Arc::clone(&self.issue_comments_cache),
        }
    }

    pub fn set_active_worker_counter(&self, counter: ActiveWorkerCounter) {
        if let Ok(mut g) = self.active_worker_counter.lock() {
            *g = Some(counter);
        }
    }

    pub async fn cached_my_open_prs_if_fresh(&self, max_age_ms: i64) -> Option<Vec<MyAuthoredOpenPr>> {
        let snap = self.snapshot.read().await;
        if !snap.enabled {
            return None;
        }
        let last_ms = snap.last_poll_ms?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        if now_ms.saturating_sub(last_ms) > max_age_ms {
            return None;
        }
        drop(snap);
        Some(self.my_open_prs.read().await.clone())
    }

    pub fn attach_orchestrator_tx(&self, tx: mpsc::UnboundedSender<PollerOrchestratorEvent>) {
        if let Ok(mut g) = self.orchestrator_tx.lock() {
            *g = Some(tx);
        }
    }

    pub fn set_main_in_background(&self, in_bg: bool) {
        let prev = self.main_in_background.swap(in_bg, Ordering::AcqRel);
        if prev && !in_bg && self.needs_fg_authored_reconcile.load(Ordering::Acquire) {
            self.notify_wakeup(false);
        }
    }

    pub fn is_main_in_background(&self) -> bool {
        self.main_in_background.load(Ordering::Relaxed)
    }

    pub fn notify_wakeup(&self, clear_etags: bool) {
        if clear_etags {
            self.api.clear_etag_cache();
        }
        let next = self.wakeup_tx.borrow().wrapping_add(1);
        let _ = self.wakeup_tx.send(next);
    }

    /// Cooldown-guarded (5s) immediate poll wakeup triggered on Windows session unlock,
    /// monitor power-on, or standby resume so pending reviews never wait a full 60s tick.
    pub fn notify_system_resumed(&self) {
        const SYSTEM_RESUME_WAKEUP_COOLDOWN_MS: u64 = 5_000;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev = self.last_system_wakeup_ms.load(Ordering::Acquire);
        if now_ms.saturating_sub(prev) < SYSTEM_RESUME_WAKEUP_COOLDOWN_MS {
            return;
        }
        if self
            .last_system_wakeup_ms
            .compare_exchange(prev, now_ms, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            self.notify_wakeup(false);
        }
    }

    pub async fn snapshot(&self) -> TeamStatusSnapshot {
        let mut snap = self.snapshot.read().await.clone();
        snap.etag_hit_count = self.api.etag_hit_count();
        snap.total_poll_requests = self.api.total_request_count();
        snap.rate_limit_remaining = self.api.effective_remaining();
        snap.rate_limit_reset_ms = self.api.effective_reset_ms();
        snap
    }

    pub async fn list_authored_reviews(&self) -> Vec<ReviewRequestWithAssignments> {
        self.authored_reviews.read().await.clone()
    }

    pub async fn list_my_authored_open_prs(&self) -> Vec<MyAuthoredOpenPr> {
        self.my_open_prs.read().await.clone()
    }

    pub async fn add_extra_watched_repo(&self, norm_repo: &str) {
        const MAX_EXTRA_WATCHED_REPOS: usize = 32;
        let trimmed = norm_repo.trim().to_ascii_lowercase();
        if !trimmed.is_empty() {
            let mut guard = self.extra_watched_repos.write().await;
            if guard.len() >= MAX_EXTRA_WATCHED_REPOS && !guard.contains(&trimmed) {
                if let Some(evict) = guard.iter().next().cloned() {
                    guard.remove(&evict);
                }
            }
            guard.insert(trimmed);
        }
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
                    poller.update_snapshot_state(&app, &team, "disabled", None, None, None).await;
                    if rx.changed().await.is_err() {
                        break;
                    }
                    continue;
                }

                let interval_secs = poller.run_poll_cycle(&app, &store, &team).await;
                let jitter_ms = (Utc::now().timestamp_millis().unsigned_abs() % 2_000) as u64;
                let sleep_dur =
                    Duration::from_secs(interval_secs as u64) + Duration::from_millis(jitter_ms);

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

    /// Execute one serialized ETag-conditional poll cycle across all watched repositories.
    #[cfg(not(test))]
    pub async fn run_poll_cycle(
        &self,
        app: &AppHandle,
        store: &PersistenceStore,
        team: &TeamOrchestrationSettings,
    ) -> u32 {
        let _cycle_guard = self.poll_mutex.lock().await;
        let cycle_start_gen = self.authored_mutation_gen.load(Ordering::Acquire);
        let in_bg = self.is_main_in_background();
        if !in_bg && self.needs_fg_authored_reconcile.swap(false, Ordering::AcqRel) {
            if let Ok(mut g) = self.last_outgoing_sub_check.lock() {
                g.clear();
            }
            if let Ok(mut g) = self.last_missing_reconcile.lock() {
                g.clear();
            }
        }
        let track_outgoing = team.track_outgoing_prs;
        let receive_incoming = !team.auto_review_paused;
        let base_interval = if in_bg && !receive_incoming {
            team.effective_poll_interval_secs().max(300)
        } else {
            team.effective_poll_interval_secs()
        };
        if !track_outgoing && !receive_incoming {
            self.clear_outgoing_state(app).await;
            self.update_snapshot_state(app, team, "paused", None, Some(Vec::new()), None)
                .await;
            return base_interval.max(300);
        }
        let projects = store.list_projects().await;
        let scanned = scan_project_remotes(&projects).await;
        let mut local_repos = urls_from_scanned_remotes(&scanned);
        let host_override_opt = (!team.github_host_override.trim().is_empty())
            .then_some(team.github_host_override.as_str());
        let mut preferred_host = resolve_preferred_github_host(host_override_opt, &local_repos).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &preferred_host) {
            if !local_repos.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                local_repos.push(explicit);
            }
        }

        let github_id = match self.resolve_github_id(team, &local_repos).await {
            Ok(id) => id,
            Err(err) => {
                self.diagnostics.record(
                    "poller",
                    "failed",
                    "github",
                    0,
                    "github_id_detect_failed",
                    Some(err.clone()),
                );
                self.update_snapshot_state(
                    app,
                    team,
                    "error",
                    None,
                    Some(local_repos),
                    Some(format!("GitHub ID detection failed: {}", err)),
                )
                .await;
                if crate::team::rate_limit::is_rate_limit_error_text(&err) {
                    return base_interval.max(120);
                }
                return base_interval;
            }
        };

        if host_override_opt.is_none() {
            if let Some(fb_host) = self.resolved_fallback_host.read().await.clone() {
                preferred_host = fb_host;
            }
        }
        // Free (0-quota) probe of both REST `core` and `graphql` remaining budgets (5m cooldown).
        self.api.probe_rate_limit_free(&preferred_host).await;

        let mut watched_repos =
            urls_from_scanned_remotes_with_forks(&scanned, Some(&github_id)).await;
        for explicit in normalize_watched_repo_entries(&team.watched_repo_urls, &preferred_host) {
            if !watched_repos.iter().any(|r| r.eq_ignore_ascii_case(&explicit)) {
                watched_repos.push(explicit);
            }
        }
        if track_outgoing {
            let extras = self.extra_watched_repos.read().await;
            for extra in extras.iter() {
                if !watched_repos
                    .iter()
                    .any(|r| r.eq_ignore_ascii_case(extra))
                {
                    watched_repos.push(extra.clone());
                }
            }
            if let Ok(tracker) = self.authored_tracker.lock() {
                for tracked_repo in tracker.watched_repos() {
                    if !watched_repos
                        .iter()
                        .any(|r| r.eq_ignore_ascii_case(&tracked_repo))
                    {
                        watched_repos.push(tracked_repo);
                    }
                }
            }
        }
        let app_mode = store.get_settings().await.app_mode;
        if scanned.is_empty() || app_mode == "review_only" || team.allow_repoless_auto_review {
            let discovered = discover_active_pr_repos(
                &self.api,
                &preferred_host,
                &github_id,
                in_bg,
                !watched_repos.is_empty(),
                receive_incoming,
                track_outgoing,
                &self.discovery,
            )
            .await;
            for disc in discovered {
                if !watched_repos.iter().any(|r| r.eq_ignore_ascii_case(&disc)) {
                    watched_repos.push(disc);
                }
            }
        }
        if watched_repos.is_empty() {
            if !track_outgoing || !store.get_settings().await.team.track_outgoing_prs {
                self.clear_outgoing_state(app).await;
            }
            let state_str = if team.auto_review_paused { "paused" } else { "active" };
            self.update_snapshot_state(app, team, state_str, Some(&github_id), Some(watched_repos), None)
                .await;
            return base_interval;
        }

        let mut last_error: Option<String> = None;
        let mut current_requested_prs: HashMap<(String, u64), String> = HashMap::new();
        let mut next_authored: Vec<ReviewRequestWithAssignments> = Vec::new();
        let mut next_my_open_prs: Vec<MyAuthoredOpenPr> = Vec::new();
        let mut seen_authored_prs: HashSet<(String, u64)> = HashSet::new();
        let repo_to_project_ids =
            crate::team::poller_reconcile::build_repo_to_project_ids(&scanned, &projects);
        let now_ms = Utc::now().timestamp_millis();
        let cutoff_ms = {
            let mut bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
            bl.ensure_session(team.enabled_since_ms, now_ms)
        };

        {
            let watched_set: HashSet<&str> = watched_repos.iter().map(|s| s.as_str()).collect();
            let mut pulls_guard = self.pulls_by_repo.write().await;
            let evicted: Vec<String> = pulls_guard
                .keys()
                .filter(|k| !watched_set.contains(k.as_str()))
                .cloned()
                .collect();
            for repo in &evicted {
                pulls_guard.remove(repo);
                self.api.clear_etags_for_repo(repo);
            }
        }

        let (tracked_authored_map, prev_authored_snapshot, prev_authored_map) = if track_outgoing {
            let tracked = self
                .authored_tracker
                .lock()
                .map(|g| g.snapshot_map())
                .unwrap_or_default();
            let prev_snap = self.authored_reviews.read().await.clone();
            let prev_map: HashMap<(String, u64), ReviewRequestWithAssignments> = prev_snap
                .iter()
                .map(|e| ((e.request.repo_url.to_ascii_lowercase(), e.request.pr_number), e.clone()))
                .collect();
            (tracked, prev_snap, prev_map)
        } else {
            (HashMap::new(), Vec::new(), HashMap::new())
        };

        let handled_checker = self
            .handled_incoming_checker
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let mut failed_repos: HashSet<String> = HashSet::new();

        for repo_url in &watched_repos {
            let (repo_fetch_ok, pulls_fresh) = if self.api.is_rate_limited_now().is_some() {
                last_error = Some("GitHub API rate limit backoff active".to_string());
                (false, false)
            } else {
                match self.api.fetch_open_pulls_with_etag(repo_url, true).await {
                    Ok(EtagFetch::NotModified) => {
                        let has_cached = self.pulls_by_repo.read().await.contains_key(repo_url);
                        if !has_cached {
                            self.api.clear_etags_for_repo(repo_url);
                            match self.api.fetch_open_pulls_with_etag(repo_url, false).await {
                                Ok(EtagFetch::Modified(pulls)) => {
                                    self.pulls_by_repo.write().await.insert(repo_url.clone(), pulls);
                                    (true, true)
                                }
                                _ => (false, false),
                            }
                        } else {
                            debug!("GitHub ETag 304 Not Modified for {}", repo_url);
                            (true, false)
                        }
                    }
                    Ok(EtagFetch::Modified(pulls)) => {
                        self.pulls_by_repo.write().await.insert(repo_url.clone(), pulls);
                        (true, true)
                    }
                    Err(err) => {
                        warn!("GitHub poll error for {}: {}", repo_url, err);
                        self.diagnostics.record(
                            "poller",
                            "failed",
                            repo_url,
                            0,
                            "open_pulls_fetch_failed",
                            Some(err.clone()),
                        );
                        last_error = Some(err);
                        (false, false)
                    }
                }
            };

            let cached_pulls = self
                .pulls_by_repo
                .read()
                .await
                .get(repo_url)
                .cloned()
                .unwrap_or_default();

            if !repo_fetch_ok {
                failed_repos.insert(repo_url.to_ascii_lowercase());
            } else {
                self.seed_repo_baseline_if_needed(repo_url, &cached_pulls, &github_id, cutoff_ms);
            }

            for pr in &cached_pulls {
                let author_id = pr
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login))
                    .unwrap_or_default();

                // A) Outgoing PRs: skipped completely at 0 API cost in Receiving-Only mode
                if track_outgoing {
                    if author_id == github_id {
                        let head_branch = pr.head.ref_name.trim();
                        if pr.state.eq_ignore_ascii_case("open")
                            && pr.number > 0
                            && !head_branch.is_empty()
                        {
                            let project_ids = repo_to_project_ids
                                .get(&repo_url.to_ascii_lowercase())
                                .cloned()
                                .unwrap_or_default();
                            next_my_open_prs.push(MyAuthoredOpenPr {
                                repo_url: repo_url.clone(),
                                project_ids,
                                pr_number: pr.number,
                                pr_url: pr.html_url.clone(),
                                pr_title: pr.title.clone(),
                                head_branch: head_branch.to_string(),
                                author_id: author_id.clone(),
                                updated_ms: parse_rfc3339_ms(&pr.updated_at).unwrap_or(now_ms),
                            });
                        }
                    }

                    let pr_key = (repo_url.to_ascii_lowercase(), pr.number);
                    let tracked_entry = tracked_authored_map.get(&pr_key);
                    let is_outgoing_candidate = (author_id == github_id
                        && has_jjdr_requested_reviewers(pr))
                        || tracked_entry.is_some();
                    if is_outgoing_candidate {
                        if let Some(entry) = self
                            .evaluate_outgoing_pr(
                                repo_url,
                                pr,
                                tracked_entry,
                                pulls_fresh,
                                in_bg,
                                now_ms,
                                &prev_authored_map,
                            )
                            .await
                        {
                            seen_authored_prs.insert(pr_key);
                            next_authored.push(entry);
                        }
                    }
                }
                if author_id == github_id {
                    continue;
                }

                // B) Incoming PRs where I am requested as reviewer (skipped when Receiving is OFF)
                if team.auto_review_paused {
                    continue;
                }
                let requested_me = pr.requested_reviewers.iter().any(|u| {
                    normalize_github_id(&u.login).as_deref() == Some(github_id.as_str())
                });
                if !requested_me {
                    continue;
                }
                current_requested_prs.insert((repo_url.clone(), pr.number), pr.head.sha.clone());

                let is_baseline_skipped = self
                    .baseline
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .is_skipped(repo_url, pr.number, &pr.head.sha);

                let cutoff_server_ms = cutoff_ms.saturating_add(self.api.server_clock_offset_ms());
                let Some(mut payload) = extract_incoming_request_for_me(
                    repo_url,
                    pr,
                    &github_id,
                    self.api.estimated_server_now_ms(),
                    Some(cutoff_server_ms),
                    is_baseline_skipped,
                ) else {
                    let skip_reason = match pr.body.as_deref().and_then(parse_jjdr_review_marker) {
                        None => "no_jjdr_marker",
                        Some(ref m) if !m.includes_reviewer(&github_id) => "not_in_jjdr_marker",
                        Some(_) if is_baseline_skipped => "pre_enable_baseline",
                        Some(_) => "before_enable_cutoff",
                    };
                    self.diagnostics.record(
                        "poller",
                        "skipped",
                        repo_url,
                        pr.number,
                        skip_reason,
                        Some(format!("SHA {}", pr.head.sha.chars().take(8).collect::<String>())),
                    );
                    continue;
                };

                let matched_pids = repo_to_project_ids
                    .get(&repo_url.to_ascii_lowercase())
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                if let Some((reason, detail)) =
                    crate::team::reject::evaluate_poller_layer2_reject(team, matched_pids, &payload)
                {
                    self.diagnostics.record("poller", "skipped", repo_url, payload.pr_number, &format!("{:?}", reason), Some(detail));
                    continue;
                }
                if self.api.is_rate_limited_now().is_some() {
                    continue;
                }
                let already_handled = handled_checker
                    .as_ref()
                    .map(|f| {
                        f(
                            repo_url,
                            payload.pr_number,
                            &payload.head_sha,
                            payload.requested_at_ms,
                            payload.requested_tier,
                            payload.force_rerequest,
                        )
                    })
                    .unwrap_or(false);
                if already_handled {
                    continue;
                }

                // Skip safely on transient `/reviews` API error instead of mistaking stale cache for empty
                let reviews = match fetch_pr_reviews_strict(
                    &self.api,
                    &self.reviews_cache,
                    repo_url,
                    pr.number,
                )
                .await
                {
                    Ok(list) => list,
                    Err(err) => {
                        warn!("Skipping PR #{} ({}) this tick due to /reviews fetch error: {}", pr.number, repo_url, err);
                        self.diagnostics.record(
                            "poller",
                            "failed",
                            repo_url,
                            pr.number,
                            "pr_reviews_fetch_failed",
                            Some(err),
                        );
                        continue;
                    }
                };

                let already_done_on_sha = has_already_reviewed_sha_since(
                    &reviews,
                    &github_id,
                    &payload.head_sha,
                    payload.requested_at_ms,
                ) || (!payload.force_rerequest
                    && self
                        .is_incoming_already_commented_on_sha(
                            repo_url,
                            pr.number,
                            &github_id,
                            &payload.head_sha,
                            payload.requested_at_ms,
                        )
                        .await);
                if already_done_on_sha {
                    self.diagnostics.record(
                        "poller",
                        "skipped",
                        repo_url,
                        payload.pr_number,
                        "already_reviewed_sha",
                        Some(format!(
                            "@{} 이미 커밋 {} 리뷰 완료",
                            github_id,
                            payload.head_sha.chars().take(8).collect::<String>()
                        )),
                    );
                    continue;
                }

                let rereview = assess_github_rereview(&reviews, &github_id, &payload.head_sha);
                payload.is_rereview = rereview.is_rereview;
                payload.review_round = rereview.review_round;
                payload.previous_reviewed_sha = rereview.previous_reviewed_sha;

                if let Ok(guard) = self.orchestrator_tx.lock() {
                    if let Some(ref tx) = *guard {
                        let _ = tx.send(PollerOrchestratorEvent::ReviewAssigned(payload));
                    }
                }
            }
        }

        if track_outgoing {
            self.reconcile_missing_authored_prs(
                in_bg,
                now_ms,
                &tracked_authored_map,
                &prev_authored_snapshot,
                &prev_authored_map,
                &mut seen_authored_prs,
                &mut next_authored,
            )
            .await;
        }

        if team.auto_review_paused {
            if let Ok(mut seen) = self.seen_requested_prs.lock() {
                seen.clear();
            }
        } else {
            self.reconcile_dropped_requested_prs(current_requested_prs, &github_id, &failed_repos)
                .await;
        }

        // Preserve any concurrent optimistic author mutations (Request / Re-request / Cancel)
        // that arrived while this poll cycle was executing network I/O.
        {
            let mut opt_guard = self.recent_optimistic_authored.write().await;
            if track_outgoing {
                if self.authored_mutation_gen.load(Ordering::Acquire) != cycle_start_gen {
                    merge_concurrent_optimistic_authored(
                        &mut next_authored,
                        &opt_guard,
                        cycle_start_gen,
                    );
                }
                opt_guard.retain(|_, (g, _)| *g > cycle_start_gen);
            } else {
                opt_guard.clear();
            }
        }

        // Guard against an in-flight poll cycle resurrecting Outgoing PRs after the user
        // switched this PC to Receiving-Only mode mid-cycle.
        if !track_outgoing || !store.get_settings().await.team.track_outgoing_prs {
            next_authored.clear();
            next_my_open_prs.clear();
        }

        next_authored.sort_by(|a, b| {
            effective_authored_activity_ms(b).cmp(&effective_authored_activity_ms(a))
        });
        let authored_changed = {
            let mut guard = self.authored_reviews.write().await;
            if *guard != next_authored {
                *guard = next_authored.clone();
                true
            } else {
                false
            }
        };
        if authored_changed {
            let _ = app.emit_to("main", "jjdr:team-authored-changed", &next_authored);
        }

        next_my_open_prs.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms));
        let my_open_prs_changed = {
            let mut guard = self.my_open_prs.write().await;
            if *guard != next_my_open_prs {
                *guard = next_my_open_prs.clone();
                true
            } else {
                false
            }
        };
        if my_open_prs_changed {
            let _ = app.emit_to("main", "jjdr:team-my-open-prs-changed", &next_my_open_prs);
        }

        let state_str = if last_error.is_some() {
            "error"
        } else if team.auto_review_paused {
            "paused"
        } else {
            "active"
        };
        self.update_snapshot_state(
            app,
            team,
            state_str,
            Some(&github_id),
            Some(watched_repos),
            last_error,
        )
        .await;

        self.compute_next_poll_interval_secs(base_interval, in_bg)
    }
}
