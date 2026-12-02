use std::collections::HashMap;
#[cfg(not(test))]
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
#[cfg(not(test))]
use std::time::Duration;

#[cfg(not(test))]
use chrono::Utc;
use tokio::sync::{mpsc, watch, RwLock};

#[cfg(not(test))]
use crate::store::projects::PersistenceStore;
#[cfg(not(test))]
use crate::store::team_settings::TeamOrchestrationSettings;
#[cfg(not(test))]
use crate::team::baseline::AutoReviewBaselineStore;
use crate::team::diagnostics::TeamDiagnosticLog;
#[cfg(not(test))]
use crate::team::github_api::EtagFetch;
use crate::team::github_api::{GhRestPull, GithubApiClient};
#[cfg(not(test))]
use crate::team::marker::parse_jjdr_review_marker;
#[cfg(not(test))]
use crate::team::poller_cache::fetch_pr_reviews_with_cache;
use crate::team::poller_cache::PrReviewCache;
pub use crate::team::poller_classifier::{
    build_authored_review_entry, extract_incoming_request_for_me, has_already_reviewed_sha,
    has_already_reviewed_sha_since, has_jjdr_requested_reviewers,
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
    ReviewRequestPayload, ReviewRequestWithAssignments, TeamStatusSnapshot,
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

/// Background GitHub / GHE ETag polling runtime for automated team PR reviews.
pub struct GithubReviewPoller {
    pub(crate) api: Arc<GithubApiClient>,
    #[allow(dead_code)]
    pub(crate) diagnostics: Arc<TeamDiagnosticLog>,
    pub(crate) snapshot: RwLock<TeamStatusSnapshot>,
    pub(crate) detected_github_id: Arc<RwLock<Option<String>>>,
    /// Per-repo latest open pulls snapshot cached in memory so `304 Not Modified` preserves state.
    #[allow(dead_code)]
    pub(crate) pulls_by_repo: RwLock<HashMap<String, Vec<GhRestPull>>>,
    /// Bounded LRU cache of per-PR GitHub reviews synchronized with `GithubApiClient` ETags.
    #[allow(dead_code)]
    pub(crate) reviews_cache: RwLock<PrReviewCache>,
    /// Latest authored PRs with reviewer statuses exposed to frontend.
    authored_reviews: RwLock<Vec<ReviewRequestWithAssignments>>,
    /// Serializes concurrent `run_poll_cycle` calls (supervisor + manual Refresh + post-request).
    #[cfg(not(test))]
    poll_mutex: tokio::sync::Mutex<()>,
    #[cfg(not(test))]
    pub(crate) seen_requested_prs: Mutex<HashMap<(String, u64), String>>,
    #[cfg(not(test))]
    pub(crate) baseline: Mutex<AutoReviewBaselineStore>,
    pub(crate) orchestrator_tx: Mutex<Option<mpsc::UnboundedSender<PollerOrchestratorEvent>>>,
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
            pulls_by_repo: RwLock::new(HashMap::new()),
            reviews_cache: RwLock::new(PrReviewCache::new()),
            authored_reviews: RwLock::new(Vec::new()),
            #[cfg(not(test))]
            poll_mutex: tokio::sync::Mutex::new(()),
            #[cfg(not(test))]
            seen_requested_prs: Mutex::new(HashMap::new()),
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

    pub fn detected_github_id_handle(&self) -> Arc<RwLock<Option<String>>> {
        Arc::clone(&self.detected_github_id)
    }

    pub fn attach_orchestrator_tx(&self, tx: mpsc::UnboundedSender<PollerOrchestratorEvent>) {
        if let Ok(mut g) = self.orchestrator_tx.lock() {
            *g = Some(tx);
        }
    }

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
        let base_interval = team.effective_poll_interval_secs();
        let projects = store.list_projects().await;
        let scanned = scan_project_remotes(&projects).await;
        let local_repos = urls_from_scanned_remotes(&scanned);

        let github_id = match self.resolve_github_id(team, &local_repos).await {
            Ok(id) => id,
            Err(err) => {
                self.update_snapshot_state(
                    app,
                    team,
                    "error",
                    None,
                    Some(local_repos),
                    Some(format!("GitHub ID detection failed: {}", err)),
                )
                .await;
                return base_interval;
            }
        };

        let watched_repos = urls_from_scanned_remotes_with_forks(&scanned, Some(&github_id)).await;
        if watched_repos.is_empty() {
            let state_str = if team.auto_review_paused { "paused" } else { "active" };
            self.update_snapshot_state(app, team, state_str, Some(&github_id), Some(watched_repos), None)
                .await;
            return base_interval;
        }

        let mut last_error: Option<String> = None;
        let mut any_repo_changed = false;
        let mut current_requested_prs: HashMap<(String, u64), String> = HashMap::new();
        let mut next_authored: Vec<ReviewRequestWithAssignments> = Vec::new();
        let now_ms = Utc::now().timestamp_millis();
        let cutoff_ms = {
            let mut bl = self.baseline.lock().unwrap_or_else(|e| e.into_inner());
            bl.ensure_session(team.enabled_since_ms, now_ms)
        };

        {
            let watched_set: HashSet<&str> = watched_repos.iter().map(|s| s.as_str()).collect();
            self.pulls_by_repo
                .write()
                .await
                .retain(|k, _| watched_set.contains(k.as_str()));
        }

        for repo_url in &watched_repos {
            let repo_fetch_ok = match self.api.fetch_open_pulls_with_etag(repo_url, true).await {
                Ok(EtagFetch::NotModified) => {
                    debug!("GitHub ETag 304 Not Modified for {}", repo_url);
                    true
                }
                Ok(EtagFetch::Modified(pulls)) => {
                    any_repo_changed = true;
                    self.pulls_by_repo.write().await.insert(repo_url.clone(), pulls);
                    true
                }
                Err(err) => {
                    warn!("GitHub poll error for {}: {}", repo_url, err);
                    last_error = Some(err);
                    false
                }
            };

            let cached_pulls = self
                .pulls_by_repo
                .read()
                .await
                .get(repo_url)
                .cloned()
                .unwrap_or_default();

            if repo_fetch_ok {
                self.seed_repo_baseline_if_needed(repo_url, &cached_pulls, &github_id, cutoff_ms);
            }

            for pr in &cached_pulls {
                let author_id = pr
                    .user
                    .as_ref()
                    .and_then(|u| normalize_github_id(&u.login))
                    .unwrap_or_default();

                // A) Outgoing PRs authored by me — ONLY PRs with jjdr-requested reviewers
                if author_id == github_id {
                    if !has_jjdr_requested_reviewers(pr) {
                        continue;
                    }
                    let reviews = fetch_pr_reviews_with_cache(
                        &self.api,
                        &self.reviews_cache,
                        repo_url,
                        pr.number,
                    )
                    .await
                    .unwrap_or_default();
                    let entry = build_authored_review_entry(repo_url, pr, &reviews);
                    if !entry.assignments.is_empty() {
                        next_authored.push(entry);
                    }
                    continue;
                }

                // B) Incoming PRs where I am requested as reviewer
                let requested_me = pr.requested_reviewers.iter().any(|u| {
                    normalize_github_id(&u.login).as_deref() == Some(github_id.as_str())
                });
                if !requested_me {
                    continue;
                }
                current_requested_prs.insert((repo_url.clone(), pr.number), pr.head.sha.clone());

                if team.auto_review_paused {
                    continue;
                }

                let is_baseline_skipped = self
                    .baseline
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .is_skipped(repo_url, pr.number, &pr.head.sha);

                let Some(mut payload) = extract_incoming_request_for_me(
                    repo_url,
                    pr,
                    &github_id,
                    now_ms,
                    Some(cutoff_ms),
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

                // Skip safely on transient `/reviews` API error instead of mistaking it for empty
                let Ok(reviews) = fetch_pr_reviews_with_cache(
                    &self.api,
                    &self.reviews_cache,
                    repo_url,
                    pr.number,
                )
                .await
                else {
                    warn!("Skipping PR #{} ({}) this tick due to /reviews fetch error", pr.number, repo_url);
                    continue;
                };

                if has_already_reviewed_sha_since(
                    &reviews,
                    &github_id,
                    &payload.head_sha,
                    payload.requested_at_ms,
                ) {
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

        if last_error.is_none() {
            self.reconcile_dropped_requested_prs(current_requested_prs, &github_id)
                .await;
        }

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
}
