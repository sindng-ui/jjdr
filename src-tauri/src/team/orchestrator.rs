#[cfg(not(test))]
use std::collections::HashMap;
#[cfg(not(test))]
use std::path::{Path, PathBuf};
#[cfg(not(test))]
use std::sync::{Arc, Mutex};
#[cfg(not(test))]
use std::time::{Duration, Instant};

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tokio::sync::{mpsc, Notify, RwLock};
#[cfg(not(test))]
use tracing::info;

#[cfg(not(test))]
use crate::git::repoless_worktree::managed_bare_repo_dir;
#[cfg(not(test))]
use crate::herdr::client::HerdrClient;
#[cfg(not(test))]
use crate::herdr::events::TerminalStateHub;
#[cfg(not(test))]
use crate::store::projects::{PersistenceStore, ProjectConfig, WorktreeCardMeta};
#[cfg(not(test))]
use crate::store::team_settings::TeamOrchestrationSettings;
#[cfg(not(test))]
use crate::team::diagnostics::TeamDiagnosticLog;
#[cfg(not(test))]
use crate::team::dismissed::DismissedReviewStore;
#[cfg(not(test))]
use crate::team::github_api::GithubApiClient;
#[cfg(not(test))]
use crate::team::jobs::{
    count_queued_jobs, decide_incoming_job_action_with_force, find_superseded_request_ids,
    make_rerequest_job_id, AutoReviewJob, AutoReviewJobPhase, AutoReviewJobStore,
    IncomingJobDecision,
};
#[cfg(not(test))]
use crate::team::model_routing::resolve_worker_spec_for_tier;
#[cfg(not(test))]
use crate::team::poller::PollerOrchestratorEvent;
#[cfg(not(test))]
use crate::team::poller_cache::PollerSharedCaches;
#[cfg(not(test))]
use crate::team::reject::{evaluate_layer2_reject, PrLiveMeta};
#[cfg(not(test))]
use crate::team::remotes::match_project_for_repo;
#[cfg(not(test))]
use crate::team::rereview::{merge_local_completed_rereview, RereviewAssessment};
#[cfg(not(test))]
use crate::team::retry::next_due_queued_delay_ms;
#[cfg(not(test))]
use crate::team::stuck_guard::StuckPreviewTracker;
#[cfg(not(test))]
use crate::team::types::{normalize_github_id, ReviewRequestPayload};

#[cfg(not(test))]
pub struct AutoReviewOrchestrator {
    pub(crate) config_dir: PathBuf,
    pub(crate) store: Arc<PersistenceStore>,
    pub(crate) herdr: Arc<HerdrClient>,
    pub(crate) hub: Arc<TerminalStateHub>,
    pub(crate) api: Arc<GithubApiClient>,
    pub(crate) shared_caches: PollerSharedCaches,
    pub(crate) diagnostics: Arc<TeamDiagnosticLog>,
    pub(crate) detected_github_id: Arc<RwLock<Option<String>>>,
    pub(crate) jobs: Mutex<AutoReviewJobStore>,
    /// Persistent disk store tracking locally cancelled or history-deleted SHAs with timestamps
    /// so `Clear`/`Delete` never re-triggers old requests, while newer author re-requests pass.
    pub(crate) dismissed: Mutex<DismissedReviewStore>,
    pub(crate) trust_attempts: Mutex<HashMap<String, (u8, Instant)>>,
    pub(crate) missing_terminal_since: Mutex<HashMap<String, Instant>>,
    /// Per-job backoff `(next_allowed_at, attempt_count)` for `idle_with_report` GitHub checks.
    pub(crate) idle_gh_check_backoff: Mutex<HashMap<String, (Instant, u32)>>,
    /// Per-job 8-second grace timer before treating missing GitHub comments as confirmed missing
    /// (absorbs GitHub API eventual-consistency propagation lag right after AI finishes).
    pub(crate) comment_missing_grace: Mutex<HashMap<String, Instant>>,
    /// Per-job counter tracking the 1-time automatic comment-post nudge sent to live AI terminals.
    pub(crate) comment_nudge_attempts: Mutex<HashMap<String, u8>>,
    /// Bounded preview-stall tracker for detecting silent 10m+ hangs on unattended reviews.
    pub(crate) stuck_tracker: Mutex<StuckPreviewTracker>,
    /// Serializes 10-worktree cap check + eviction so concurrent workers never exceed the cap or double-evict.
    pub(crate) worktree_cap_lock: tokio::sync::Mutex<()>,
    pub(crate) poll_wakeup: Arc<Notify>,
    event_tx: mpsc::UnboundedSender<PollerOrchestratorEvent>,
    event_rx: Mutex<Option<mpsc::UnboundedReceiver<PollerOrchestratorEvent>>>,
}

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    pub fn new(
        config_dir: &Path,
        store: Arc<PersistenceStore>,
        herdr: Arc<HerdrClient>,
        hub: Arc<TerminalStateHub>,
        api: Arc<GithubApiClient>,
        diagnostics: Arc<TeamDiagnosticLog>,
        detected_github_id: Arc<RwLock<Option<String>>>,
        shared_caches: PollerSharedCaches,
    ) -> Arc<Self> {
        let (event_tx, event_rx) = mpsc::unbounded_channel();
        let store_jobs = AutoReviewJobStore::load(config_dir);
        let dismissed_store = DismissedReviewStore::load(config_dir);
        Arc::new(Self {
            config_dir: config_dir.to_path_buf(),
            store,
            herdr,
            hub,
            api,
            shared_caches,
            diagnostics,
            detected_github_id,
            jobs: Mutex::new(store_jobs),
            dismissed: Mutex::new(dismissed_store),
            trust_attempts: Mutex::new(HashMap::new()),
            missing_terminal_since: Mutex::new(HashMap::new()),
            idle_gh_check_backoff: Mutex::new(HashMap::new()),
            comment_missing_grace: Mutex::new(HashMap::new()),
            comment_nudge_attempts: Mutex::new(HashMap::new()),
            stuck_tracker: Mutex::new(StuckPreviewTracker::new()),
            worktree_cap_lock: tokio::sync::Mutex::new(()),
            poll_wakeup: Arc::new(Notify::new()),
            event_tx,
            event_rx: Mutex::new(Some(event_rx)),
        })
    }

    pub fn event_sender(&self) -> mpsc::UnboundedSender<PollerOrchestratorEvent> {
        self.event_tx.clone()
    }

    /// Lightweight lock-only check used by `GithubReviewPoller` to skip `/reviews` API calls
    /// for incoming PRs that are already active, handled, dismissed, or verified-complete on this SHA+tier.
    pub fn is_incoming_already_handled(
        &self,
        repo_url: &str,
        pr_number: u64,
        head_sha: &str,
        requested_at_ms: i64,
        requested_tier: crate::store::team_settings::ReviewModelTier,
        force_rerequest: bool,
    ) -> bool {
        if self
            .dismissed
            .lock()
            .map(|g| g.is_dismissed(repo_url, pr_number, head_sha, requested_at_ms))
            .unwrap_or(false)
        {
            return true;
        }
        self.jobs
            .lock()
            .ok()
            .map(|g| {
                matches!(
                    decide_incoming_job_action_with_force(
                        g.jobs(),
                        repo_url,
                        pr_number,
                        head_sha,
                        requested_at_ms,
                        requested_tier,
                        force_rerequest,
                    ),
                    IncomingJobDecision::SkipActiveOrReady
                        | IncomingJobDecision::SkipAlreadyHandled
                        | IncomingJobDecision::SkipAlreadyReviewedSameSha
                )
            })
            .unwrap_or(false)
    }

    pub fn list_jobs(&self) -> Vec<AutoReviewJob> {
        self.jobs
            .lock()
            .map(|g| g.jobs().to_vec())
            .unwrap_or_default()
    }

    pub(crate) async fn resolve_effective_github_id(
        &self,
        team: &TeamOrchestrationSettings,
    ) -> Option<String> {
        if let Some(manual) = normalize_github_id(&team.github_id_override) {
            return Some(manual);
        }
        self.detected_github_id.read().await.clone()
    }

    pub(crate) fn mark_sha_dismissed(
        &self,
        repo_url: &str,
        pr_number: u64,
        head_sha: &str,
        dismissed_ts_ms: i64,
    ) {
        if let Ok(mut g) = self.dismissed.lock() {
            g.record(repo_url, pr_number, head_sha, dismissed_ts_ms);
        }
    }

    pub(crate) fn clear_sha_dismissed(&self, repo_url: &str, pr_number: u64, head_sha: &str) {
        if let Ok(mut g) = self.dismissed.lock() {
            g.clear(repo_url, pr_number, head_sha);
        }
    }

    fn is_sha_dismissed(
        &self,
        repo_url: &str,
        pr_number: u64,
        head_sha: &str,
        requested_at_ms: i64,
    ) -> bool {
        self.dismissed
            .lock()
            .map(|g| g.is_dismissed(repo_url, pr_number, head_sha, requested_at_ms))
            .unwrap_or(false)
    }

    pub fn start_workers(self: &Arc<Self>, app: AppHandle) {
        // 1. Incoming GitHub poller event dispatcher
        if let Some(mut rx) = self.event_rx.lock().ok().and_then(|mut g| g.take()) {
            let orch = Arc::clone(self);
            let app_evt = app.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(evt) = rx.recv().await {
                    match evt {
                        PollerOrchestratorEvent::ReviewAssigned(req) => {
                            orch.handle_incoming_review(&app_evt, req).await;
                        }
                        PollerOrchestratorEvent::ReviewCancelled {
                            repo_url,
                            pr_number,
                            reason,
                        } => {
                            orch.handle_remote_cancel_pr(&app_evt, &repo_url, pr_number, &reason)
                                .await;
                        }
                    }
                }
            });
        }

        // 2. One-shot startup reboot reconcile + orphan cleaner after 6s warmup delay
        {
            let orch = Arc::clone(self);
            let app_boot = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(6)).await;
                orch.reconcile_on_startup(&app_boot).await;
            });
        }

        // 2b. Periodic 3-minute orphan auto-review worktree sweep (safe 120s min-age guard)
        {
            let orch = Arc::clone(self);
            let app_clean = app.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(180)).await;
                    let team_enabled = orch.store.get_settings().await.team.enabled;
                    if team_enabled || !orch.list_jobs().is_empty() {
                        orch.cleanup_true_orphan_review_worktrees(&app_clean, 120)
                            .await;
                    }
                }
            });
        }

        // 3. Event-driven monitor & retry loop (0% CPU when idle; 2s polling while reviewing;
        //    exact sleep until earliest backoff retry when only deferred retries are waiting)
        {
            let orch = Arc::clone(self);
            let app_mon = app;
            tauri::async_runtime::spawn(async move {
                loop {
                    let now_ms = Utc::now().timestamp_millis();
                    let (has_reviewing, has_queued) = orch
                        .jobs
                        .lock()
                        .map(|g| {
                            let reviewing = g
                                .jobs()
                                .iter()
                                .any(|j| j.phase == AutoReviewJobPhase::Reviewing);
                            let queued = g
                                .jobs()
                                .iter()
                                .any(|j| j.phase == AutoReviewJobPhase::Queued);
                            (reviewing, queued)
                        })
                        .unwrap_or((false, false));
                    if !has_reviewing {
                        if !has_queued {
                            orch.poll_wakeup.notified().await;
                            continue;
                        }
                        let team = orch.store.get_settings().await.team;
                        if !team.enabled || team.auto_review_paused {
                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_secs(30)) => {},
                                _ = orch.poll_wakeup.notified() => {},
                            }
                            continue;
                        }
                        if let Some(until_ms) = orch
                            .api
                            .is_rate_limited_now()
                            .or_else(|| orch.api.is_graphql_rate_limited_now())
                        {
                            let server_now = orch.api.estimated_server_now_ms();
                            let wait_ms = until_ms
                                .saturating_sub(server_now)
                                .saturating_add(3_000)
                                .clamp(1_000, 60_000) as u64;
                            tokio::select! {
                                _ = tokio::time::sleep(Duration::from_millis(wait_ms)) => {},
                                _ = orch.poll_wakeup.notified() => {},
                            }
                            continue;
                        }
                        let retry_wait_ms = orch.jobs.lock().ok().and_then(|g| {
                            next_due_queued_delay_ms(
                                g.jobs(),
                                now_ms,
                                team.global_max_auto_review_workers,
                                team.per_project_max_workers,
                            )
                        });
                        match retry_wait_ms {
                            None => {
                                orch.poll_wakeup.notified().await;
                                continue;
                            }
                            Some(0) => {
                                orch.trigger_dispatch_next_queued(&app_mon);
                                tokio::select! {
                                    _ = tokio::time::sleep(Duration::from_secs(2)) => {},
                                    _ = orch.poll_wakeup.notified() => {},
                                }
                                continue;
                            }
                            Some(wait_ms) => {
                                let sleep_ms = wait_ms.clamp(250, 60_000);
                                tokio::select! {
                                    _ = tokio::time::sleep(Duration::from_millis(sleep_ms)) => {},
                                    _ = orch.poll_wakeup.notified() => {},
                                }
                                continue;
                            }
                        }
                    }
                    orch.poll_active_jobs(&app_mon).await;
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(2)) => {},
                        _ = orch.poll_wakeup.notified() => {},
                    }
                }
            });
        }
    }

    async fn handle_incoming_review(
        self: &Arc<Self>,
        app: &AppHandle,
        request: ReviewRequestPayload,
    ) {
        let team = self.store.get_settings().await.team;
        if !team.enabled || team.auto_review_paused {
            return;
        }

        // Deduplicate against locally cancelled/deleted items unless author sent a newer re-request
        if self.is_sha_dismissed(
            &request.repo_url,
            request.pr_number,
            &request.head_sha,
            request.requested_at_ms,
        ) {
            self.diagnostics.record(
                "orchestrator",
                "skipped",
                &request.repo_url,
                request.pr_number,
                "dismissed",
                Some("로컬에서 취소/삭제한 요청 (동일 타임스탬프)".to_string()),
            );
            return;
        }

        let decision = self
            .jobs
            .lock()
            .ok()
            .map(|g| {
                decide_incoming_job_action_with_force(
                    g.jobs(),
                    &request.repo_url,
                    request.pr_number,
                    &request.head_sha,
                    request.requested_at_ms,
                    request.requested_tier,
                    request.force_rerequest,
                )
            })
            .unwrap_or(IncomingJobDecision::SkipActiveOrReady);

        let effective_request_id = match decision {
            IncomingJobDecision::SkipActiveOrReady | IncomingJobDecision::SkipAlreadyHandled => {
                return;
            }
            IncomingJobDecision::SkipAlreadyReviewedSameSha => {
                self.diagnostics.record(
                    "orchestrator",
                    "skipped",
                    &request.repo_url,
                    request.pr_number,
                    "same_sha_already_reviewed_blocked",
                    Some(format!(
                        "동일 커밋({}) · 동일 모델({})에 이미 리뷰 완료됨 — 중복 실행 차단 (수동 Re-Review로 강제 재실행 가능)",
                        request.head_sha.chars().take(7).collect::<String>(),
                        request.requested_tier.label_ko()
                    )),
                );
                return;
            }
            IncomingJobDecision::AcceptNew => request.request_id.clone(),
            IncomingJobDecision::AcceptSameShaRerequest { prior_phase } => {
                let new_id = make_rerequest_job_id(
                    &request.repo_url,
                    request.pr_number,
                    &request.head_sha,
                    request.requested_at_ms,
                );
                info!(
                    "Accepting explicit same-SHA re-request for PR #{} after {:?} -> {}",
                    request.pr_number, prior_phase, new_id
                );
                self.diagnostics.record(
                    "orchestrator",
                    "rerequested",
                    &request.repo_url,
                    request.pr_number,
                    "same_sha_rerequest",
                    Some(format!(
                        "이전 {:?} 이력이 남아있으나 최신 재요청으로 신규 실행",
                        prior_phase
                    )),
                );
                new_id
            }
        };

        // 1. Match normalized repo_url to a configured local ProjectConfig (origin / upstream / fork parent),
        //    or synthesize a managed Zero-Project target when Review-Only / repoless auto-review is enabled.
        let my_id_opt = self.resolve_effective_github_id(&team).await;
        let (project, fetch_target) = match self
            .match_local_project(&request.repo_url, my_id_opt.as_deref())
            .await
        {
            Some(found) => found,
            None => {
                let app_settings = self.store.get_settings().await;
                let no_local_projects = self.store.list_projects().await.is_empty();
                if app_settings.app_mode == "review_only"
                    || no_local_projects
                    || team.allow_repoless_auto_review
                {
                    let short_name = crate::team::types::split_normalized_repo(&request.repo_url)
                        .map(|(_, owner, repo)| format!("{}/{}", owner, repo))
                        .unwrap_or_else(|| request.repo_url.clone());
                    let fallback_agent = [
                        team.model_tier_medium.agent.as_str(),
                        team.model_tier_high.agent.as_str(),
                        team.model_tier_low.agent.as_str(),
                    ]
                    .into_iter()
                    .map(str::trim)
                    .find(|s| !s.is_empty())
                    .unwrap_or("claude")
                    .to_string();
                    let synthetic = ProjectConfig {
                        id: format!("remote:{}", request.repo_url),
                        name: short_name,
                        repo_path: managed_bare_repo_dir(&self.config_dir, &request.repo_url)
                            .to_string_lossy()
                            .to_string(),
                        color: "#38bdf8".to_string(),
                        default_branch: request.base_branch.clone(),
                        default_agent: fallback_agent,
                        verify_command: None,
                        bootstrap: Default::default(),
                        group: "Review".to_string(),
                    };
                    (synthetic, request.repo_url.clone())
                } else {
                    self.diagnostics.record(
                        "orchestrator",
                        "skipped",
                        &request.repo_url,
                        request.pr_number,
                        "repo_not_registered",
                        Some("로컬 jjdr 프로젝트 중 일치하는 원격 레포를 찾지 못함".to_string()),
                    );
                    return;
                }
            }
        };

        // 2. Evaluate Layer-2 local reject rules directly using GitHub REST PR metadata
        let pr_meta = PrLiveMeta::from_request(&request);
        let queued_now = self
            .jobs
            .lock()
            .map(|g| count_queued_jobs(g.jobs()))
            .unwrap_or(0);
        if let Some((reason, detail)) =
            evaluate_layer2_reject(&team, &project.id, &request, Some(&pr_meta), queued_now)
        {
            info!(
                "Layer-2 skipped PR #{} ({:?}): {}",
                request.pr_number, reason, detail
            );
            self.diagnostics.record(
                "orchestrator",
                "skipped",
                &request.repo_url,
                request.pr_number,
                &format!("{:?}", reason),
                Some(detail),
            );
            return;
        }

        // 3. Supersede any older active/queued job for the same (repo_url, pr_number) with stale SHA
        let superseded_ids = self
            .jobs
            .lock()
            .map(|g| {
                find_superseded_request_ids(
                    g.jobs(),
                    &request.repo_url,
                    request.pr_number,
                    &request.head_sha,
                )
            })
            .unwrap_or_default();
        for old_id in superseded_ids {
            info!("Superseding stale auto-review job {} with newer SHA", old_id);
            self.abort_and_cleanup_job(app, &old_id, false).await;
        }

        // 4. Enqueue job into persistent journal (combining GitHub review history + local completed history)
        let gh_assessment = RereviewAssessment {
            is_rereview: request.is_rereview,
            review_round: request.review_round.max(1),
            previous_review_count: if request.is_rereview {
                request.review_round.saturating_sub(1).max(1)
            } else {
                0
            },
            previous_reviewed_sha: request.previous_reviewed_sha.clone(),
        };
        let final_rereview = self
            .jobs
            .lock()
            .map(|g| {
                merge_local_completed_rereview(
                    gh_assessment.clone(),
                    g.jobs(),
                    &request.repo_url,
                    request.pr_number,
                    &request.head_sha,
                )
            })
            .unwrap_or(gh_assessment);

        let worker_spec = resolve_worker_spec_for_tier(
            &team,
            &project.default_agent,
            request.requested_tier,
        );
        let now = Utc::now().timestamp_millis();
        let job = AutoReviewJob {
            request_id: effective_request_id.clone(),
            repo_url: request.repo_url.clone(),
            project_id: project.id.clone(),
            project_name: project.name.clone(),
            repo_path: project.repo_path.clone(),
            fetch_remote: Some(fetch_target),
            pr_number: request.pr_number,
            pr_url: request.pr_url.clone(),
            pr_title: request.pr_title.clone(),
            base_branch: request.base_branch.clone(),
            head_branch: request.head_branch.clone(),
            head_sha: request.head_sha.clone(),
            author_id: request.author_id.clone(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: worker_spec.agent_id,
            model: worker_spec.model,
            phase: AutoReviewJobPhase::Queued,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: now,
            updated_ms: now,
            is_rereview: final_rereview.is_rereview,
            review_round: final_rereview.review_round,
            previous_reviewed_sha: final_rereview.previous_reviewed_sha,
            requested_at_ms: if request.requested_at_ms > 0 {
                request.requested_at_ms
            } else {
                self.api.estimated_server_now_ms()
            },
            review_verified: None,
            completion_evidence: None,
            requested_tier: request.requested_tier,
            actual_tier: worker_spec.tier,
            review_started_ms: None,
            review_duration_ms: None,
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: 0,
            next_retry_ms: None,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: false,
        };

        let claimed_for_launch = {
            let Ok(mut guard) = self.jobs.lock() else {
                return;
            };
            guard.upsert(job);
            if !team.auto_review_paused {
                guard
                    .try_claim_for_launch(
                        &effective_request_id,
                        team.global_max_auto_review_workers,
                        team.per_project_max_workers,
                        now,
                    )
                    .is_some()
            } else {
                false
            }
        };
        self.sync_review_keep_awake();
        self.emit_jobs(app);

        if claimed_for_launch {
            // Spawn launch asynchronously so a slow network `git fetch` on one PR never stalls
            // subsequent poller events (other PRs or cancellations) in this dispatcher loop.
            let orch = Arc::clone(self);
            let app_launch = app.clone();
            let req_id_launch = effective_request_id;
            tauri::async_runtime::spawn(async move {
                orch.launch_job(&app_launch, &req_id_launch, false, None)
                    .await;
            });
        }
    }

    /// Synchronize the OS sleep-prevention guard with active `CreatingWt` / `Reviewing` jobs
    /// so unattended reviews keep the PC awake even when the Auto-Approve toggle is OFF.
    pub(crate) fn sync_review_keep_awake(&self) {
        let has_active_worker = self
            .jobs
            .lock()
            .map(|g| g.jobs().iter().any(|j| j.phase.occupies_worker_slot()))
            .unwrap_or(false);
        self.hub.set_auto_review_keep_awake(has_active_worker);
    }

    async fn match_local_project(
        &self,
        normalized_repo_url: &str,
        my_github_id: Option<&str>,
    ) -> Option<(ProjectConfig, String)> {
        let projects = self.store.list_projects().await;
        match_project_for_repo(&projects, normalized_repo_url, my_github_id).await
    }

    pub(crate) async fn save_worktree_meta(&self, norm_wt: String, meta: Option<WorktreeCardMeta>) {
        self.store
            .update_worktree_meta(&self.herdr, norm_wt, meta)
            .await;
    }

    pub(crate) fn emit_jobs(&self, app: &AppHandle) {
        let list = self.list_jobs();
        let _ = app.emit_to("main", "jjdr:auto-review-jobs-changed", list);
    }
}
