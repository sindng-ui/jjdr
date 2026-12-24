#[cfg(not(test))]
use std::collections::HashSet;
#[cfg(not(test))]
use std::sync::Arc;
#[cfg(not(test))]
use std::time::{Duration, SystemTime};

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{info, warn};

#[cfg(not(test))]
use crate::git::repoless_worktree::{
    prune_managed_bare_repos, remove_repoless_workspace, review_worktrees_root,
};
#[cfg(not(test))]
use crate::git::worktree::{
    is_auto_review_worktree_dir, list_worktree_paths_only, normalize_path,
    remove_dir_in_background, remove_worktree,
};
#[cfg(not(test))]
use crate::team::jobs::{
    decide_startup_reconcile_action, AutoReviewJobPhase, StartupReconcileAction,
};
#[cfg(not(test))]
use crate::team::lifecycle::TeamWorktreeRemovedEvent;
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use crate::team::report_archive::prune_orphan_archived_reports;

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    /// Crash/reboot reconciliation: local journal + herdr-core live sessions + disk report.
    pub(crate) async fn reconcile_on_startup(self: &Arc<Self>, app: &AppHandle) {
        // Wait up to 20s for herdr-core RPC connection and sync live terminals BEFORE deciding
        // whether any persisted `Reviewing` job lost its terminal (prevents duplicate launches
        // or premature aborts of live `outlive_parent` sessions on slow startups).
        let mut herdr_connected = self.herdr.is_connected().await;
        if !herdr_connected {
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if self.herdr.is_connected().await {
                    herdr_connected = true;
                    break;
                }
            }
        }
        if herdr_connected {
            self.hub.sync_terminals_now(&self.herdr).await;
        } else {
            warn!("herdr-core still disconnected after 20s startup grace; deferring destructive live-session recovery");
        }

        let team_cfg_boot = self.store.get_settings().await.team;
        let can_auto_resume = team_cfg_boot.enabled && !team_cfg_boot.auto_review_paused;
        let jobs_snapshot = self.list_jobs();
        let live_addrs: HashSet<String> = {
            let map = self.hub.terminals.read().await;
            map.values()
                .filter(|t| t.state == "live")
                .map(|t| t.address.clone())
                .collect()
        };

        for job in &jobs_snapshot {
            if matches!(
                job.phase,
                AutoReviewJobPhase::ReadyForAck
                    | AutoReviewJobPhase::Acked
                    | AutoReviewJobPhase::Failed
            ) {
                // Retry any lingering failed worktree deletion recorded on Acked/Failed jobs
                if let Some(ref stale_wt) = job.cleanup_worktree_path {
                    let wt_obj = std::path::Path::new(stale_wt);
                    let wt_exists = tokio::fs::try_exists(wt_obj).await.unwrap_or(false);
                    let has_git = tokio::fs::try_exists(wt_obj.join(".git"))
                        .await
                        .unwrap_or(false);
                    let res = if job.project_id.starts_with("remote:") || (wt_exists && !has_git) {
                        remove_repoless_workspace(&job.repo_path, stale_wt).await
                    } else {
                        remove_worktree(&job.repo_path, stale_wt, None, true, false).await
                    };
                    if let Ok(mut g) = self.jobs.lock() {
                        if let Some(mut updated) = g.find(&job.request_id).cloned() {
                            if res.is_ok() {
                                updated.cleanup_stage = None;
                                updated.cleanup_worktree_path = None;
                            } else {
                                updated.cleanup_stage = Some("delete_failed".to_string());
                            }
                            g.upsert(updated);
                        }
                    }
                    if res.is_ok() {
                        self.save_worktree_meta(app, normalize_path(stale_wt), None).await;
                    }
                }
                continue;
            }
            let has_live_term = job
                .terminal_address
                .as_deref()
                .map(|addr| live_addrs.contains(addr))
                .unwrap_or(false);
            let wt_exists = match job.worktree_path.as_deref() {
                Some(p) => tokio::fs::try_exists(p).await.unwrap_or(false),
                None => false,
            };
            let report_non_empty = match job.report_path.as_deref() {
                Some(p) => tokio::fs::metadata(p)
                    .await
                    .map(|m| m.len() > 20)
                    .unwrap_or(false),
                None => false,
            };

            match decide_startup_reconcile_action(
                job,
                has_live_term,
                wt_exists,
                report_non_empty,
                Utc::now().timestamp_millis(),
            ) {
                StartupReconcileAction::KeepAttached
                | StartupReconcileAction::PreserveReadyForAck
                | StartupReconcileAction::KeepQueued => {}
                StartupReconcileAction::PromoteToReadyForAck => {
                    // Verify GitHub comment was actually posted before promoting on reboot;
                    // local MD alone must NEVER promote to Completed or delete the worktree.
                    let team_cfg = self.store.get_settings().await.team;
                    match self.check_github_review_evidence(job, &team_cfg).await {
                        Ok(probe) if probe.matched.is_some() => {
                            let now_ms = Utc::now().timestamp_millis();
                            let start_ms = job.review_started_ms.unwrap_or(job.created_ms);
                            let duration_ms = (now_ms - start_ms).max(1_000);
                            let mut done_job = job.clone();
                            done_job.phase = AutoReviewJobPhase::ReadyForAck;
                            done_job.review_verified = Some(true);
                            done_job.completion_evidence = Some("gh_and_md".to_string());
                            done_job.review_duration_ms = Some(duration_ms);
                            done_job.updated_ms = now_ms;
                            done_job.ready_for_ack_since_ms = Some(now_ms);
                            if let Ok(mut g) = self.jobs.lock() {
                                g.upsert(done_job.clone());
                            }
                            self.attach_duration_footer_best_effort(
                                &done_job,
                                duration_ms,
                                probe.matched,
                            )
                            .await;
                        }
                        Ok(probe) => {
                            let mut msg = "재부팅 복구 확인 결과 로컬 리포트는 있으나 GitHub PR 코멘트가 등록되지 않았습니다.".to_string();
                            if probe.has_pending_draft {
                                msg.push_str(" (GitHub에 미제출 PENDING 드래프트 리뷰가 남아있습니다 — Submit 필요)");
                            }
                            self.fail_job_comment_missing(app, job, msg).await;
                        }
                        Err(_) => {
                            // Transient network/auth error on boot -> preserve job & worktree safely
                        }
                    }
                }
                StartupReconcileAction::ResumeReview => {
                    // Before re-launching (especially `gh_only` where report_non_empty is false),
                    // check GitHub evidence to avoid posting a duplicate review comment after crash.
                    if let Ok(probe) = self.check_github_review_evidence(job, &team_cfg_boot).await {
                        if probe.matched.is_some() {
                            let now_ms = Utc::now().timestamp_millis();
                            let start_ms = job.review_started_ms.unwrap_or(job.created_ms);
                            let duration_ms = (now_ms - start_ms).max(1_000);
                            let mut done_job = job.clone();
                            done_job.phase = AutoReviewJobPhase::ReadyForAck;
                            done_job.review_verified = Some(true);
                            done_job.completion_evidence = Some("gh_only".to_string());
                            done_job.review_duration_ms = Some(duration_ms);
                            done_job.updated_ms = now_ms;
                            done_job.ready_for_ack_since_ms = Some(now_ms);
                            if let Ok(mut g) = self.jobs.lock() {
                                g.upsert(done_job.clone());
                            }
                            self.attach_duration_footer_best_effort(
                                &done_job,
                                duration_ms,
                                probe.matched,
                            )
                            .await;
                            if team_cfg_boot.ack_teardown_mode == "immediate" {
                                let _ = self.ack_job(app, &done_job.request_id).await;
                            }
                            continue;
                        }
                    }
                    if !herdr_connected || (!can_auto_resume && !job.user_triggered) {
                        if !can_auto_resume && !job.user_triggered {
                            let mut paused_job = job.clone();
                            paused_job.phase = AutoReviewJobPhase::Queued;
                            paused_job.terminal_address = None;
                            paused_job.updated_ms = Utc::now().timestamp_millis();
                            if let Ok(mut g) = self.jobs.lock() {
                                g.upsert(paused_job);
                            }
                        }
                        continue;
                    }
                    let mut resumed = job.clone();
                    resumed.resume_attempts += 1;
                    resumed.terminal_address = None;
                    if let Ok(mut g) = self.jobs.lock() {
                        g.upsert(resumed);
                    }
                    self.launch_job(
                        app,
                        &job.request_id,
                        true,
                        Some("Resumed after PC reboot. Check if review comment was already posted to avoid duplicates, then finish and save the report."),
                    )
                    .await;
                }
                StartupReconcileAction::RecreateAndStart => {
                    if let Ok(probe) = self.check_github_review_evidence(job, &team_cfg_boot).await {
                        if probe.matched.is_some() {
                            let now_ms = Utc::now().timestamp_millis();
                            let start_ms = job.review_started_ms.unwrap_or(job.created_ms);
                            let duration_ms = (now_ms - start_ms).max(1_000);
                            let mut done_job = job.clone();
                            done_job.phase = AutoReviewJobPhase::ReadyForAck;
                            done_job.review_verified = Some(true);
                            done_job.completion_evidence = Some("gh_only".to_string());
                            done_job.review_duration_ms = Some(duration_ms);
                            done_job.updated_ms = now_ms;
                            done_job.ready_for_ack_since_ms = Some(now_ms);
                            if let Ok(mut g) = self.jobs.lock() {
                                g.upsert(done_job.clone());
                            }
                            self.attach_duration_footer_best_effort(
                                &done_job,
                                duration_ms,
                                probe.matched,
                            )
                            .await;
                            if team_cfg_boot.ack_teardown_mode == "immediate" {
                                let _ = self.ack_job(app, &done_job.request_id).await;
                            }
                            continue;
                        }
                    }
                    if !herdr_connected || (!can_auto_resume && !job.user_triggered) {
                        if !can_auto_resume && !job.user_triggered {
                            let mut paused_job = job.clone();
                            paused_job.phase = AutoReviewJobPhase::Queued;
                            paused_job.worktree_path = None;
                            paused_job.terminal_address = None;
                            paused_job.updated_ms = Utc::now().timestamp_millis();
                            if let Ok(mut g) = self.jobs.lock() {
                                g.upsert(paused_job);
                            }
                        }
                        continue;
                    }
                    if let Some(ref wt) = job.worktree_path {
                        if job.project_id.starts_with("remote:") {
                            let _ = remove_repoless_workspace(&job.repo_path, wt).await;
                        } else {
                            let _ = remove_worktree(&job.repo_path, wt, None, true, false).await;
                        }
                    }
                    let mut reset = job.clone();
                    reset.resume_attempts += 1;
                    reset.worktree_path = None;
                    reset.terminal_address = None;
                    if let Ok(mut g) = self.jobs.lock() {
                        g.upsert(reset);
                    }
                    self.launch_job(
                        app,
                        &job.request_id,
                        false,
                        Some("Recreated ephemeral review worktree after reboot."),
                    )
                    .await;
                }
                StartupReconcileAction::AbortAndCleanup => {
                    self.abort_and_cleanup_job(app, &job.request_id, false)
                        .await;
                }
                StartupReconcileAction::AbortExpiredAfterOffline => {
                    if !herdr_connected {
                        continue;
                    }
                    self.abort_and_cleanup_job(app, &job.request_id, false)
                        .await;
                }
                StartupReconcileAction::MarkResumeLimitFailed => {
                    if !herdr_connected {
                        continue;
                    }
                    self.fail_job(
                        app,
                        job,
                        "Auto-resume limit reached after repeated reboots".to_string(),
                    )
                    .await;
                }
            }
        }

        let team = self.store.get_settings().await.team;
        if team.enabled || !jobs_snapshot.is_empty() {
            self.cleanup_true_orphan_review_worktrees(app, 0).await;
            self.enforce_auto_review_worktree_cap(app, 0, None).await;
        }
        let referenced_reports: Vec<String> = self
            .list_jobs()
            .into_iter()
            .filter_map(|j| j.report_path)
            .collect();
        let cfg_dir = self.config_dir.clone();
        let pruned_reports = tokio::task::spawn_blocking(move || {
            prune_orphan_archived_reports(&cfg_dir, &referenced_reports)
        })
        .await
        .unwrap_or(0);
        if pruned_reports > 0 {
            info!(
                "Pruned {} orphaned archived review report(s)",
                pruned_reports
            );
        }
        self.sync_review_keep_awake();
        self.emit_jobs(app);
        self.poll_wakeup.notify_one();
    }

    /// Safe orphan cleaner: deletes ONLY `-rev-pr<N>-<id>` worktrees absent from both
    /// the local journal (`worktree_path` + `cleanup_worktree_path`) and live herdr-core sessions
    /// (`cwd` + `jjdr.worktree` label). When `min_age_secs > 0`, skips recently modified dirs to
    /// avoid racing in-progress worktree creation. Never touches dev or ROOT worktrees.
    pub(crate) async fn cleanup_true_orphan_review_worktrees(
        &self,
        app: &AppHandle,
        min_age_secs: u64,
    ) {
        // First retry any jobs stuck in `delete_failed` (e.g. released Windows file locks)
        // so neither `CleaningUp` cards nor stale Acked/Failed worktrees linger until app reboot.
        let mut retried_jobs_changed = false;
        let stuck_deletes: Vec<(String, String, String, String)> = self
            .list_jobs()
            .into_iter()
            .filter_map(|j| {
                if j.cleanup_stage.as_deref() == Some("delete_failed") {
                    j.cleanup_worktree_path.map(|wt| {
                        (j.request_id, j.project_id, j.repo_path, wt)
                    })
                } else {
                    None
                }
            })
            .collect();
        for (req_id, project_id, repo_path, stale_wt) in stuck_deletes {
            let wt_obj = std::path::Path::new(&stale_wt);
            let wt_exists = tokio::fs::try_exists(wt_obj).await.unwrap_or(false);
            let has_git = tokio::fs::try_exists(wt_obj.join(".git"))
                .await
                .unwrap_or(false);
            let res = if !wt_exists {
                Ok(())
            } else if project_id.starts_with("remote:") || !has_git {
                remove_repoless_workspace(&repo_path, &stale_wt).await
            } else {
                remove_worktree(&repo_path, &stale_wt, None, true, false).await
            };
            if res.is_ok() {
                self.save_worktree_meta(app, normalize_path(&stale_wt), None).await;
                if let Ok(mut g) = self.jobs.lock() {
                    if let Some(mut updated) = g.find(&req_id).cloned() {
                        if updated.phase == AutoReviewJobPhase::CleaningUp {
                            g.remove(&req_id);
                        } else {
                            updated.cleanup_stage = None;
                            updated.cleanup_worktree_path = None;
                            g.upsert(updated);
                        }
                        retried_jobs_changed = true;
                    }
                }
                let _ = app.emit_to(
                    "main",
                    "jjdr:team-worktree-removed",
                    crate::team::lifecycle::TeamWorktreeRemovedEvent {
                        project_id,
                        worktree_path: stale_wt,
                    },
                );
            }
        }
        if retried_jobs_changed {
            self.emit_jobs(app);
        }

        let mut tracked_paths: HashSet<String> = HashSet::new();
        for j in self.list_jobs() {
            if let Some(p) = j.worktree_path {
                tracked_paths.insert(normalize_path(&p));
            }
            if let Some(p) = j.cleanup_worktree_path {
                tracked_paths.insert(normalize_path(&p));
            }
        }
        let live_cwds: HashSet<String> = {
            let map = self.hub.terminals.read().await;
            let mut set = HashSet::new();
            for t in map.values().filter(|t| t.state == "live") {
                if !t.cwd.trim().is_empty() {
                    set.insert(normalize_path(&t.cwd));
                }
                if let Some(wt_lbl) = t.labels.get("jjdr.worktree") {
                    if !wt_lbl.trim().is_empty() {
                        set.insert(normalize_path(wt_lbl));
                    }
                }
            }
            set
        };
        let min_age = Duration::from_secs(min_age_secs);

        let projects = self.store.list_projects().await;
        let mut cleaned_any = false;
        for proj in projects {
            if let Ok(wts) = list_worktree_paths_only(&proj.repo_path).await {
                for (wt_path, is_main) in wts {
                    if is_main || !is_auto_review_worktree_dir(&wt_path) {
                        continue;
                    }
                    let norm = normalize_path(&wt_path);
                    if tracked_paths.contains(&norm)
                        || live_cwds.contains(&norm)
                        || is_dir_too_recent(&wt_path, min_age).await
                    {
                        continue;
                    }
                    info!(
                        "Cleaning orphaned ephemeral auto-review worktree: {}",
                        wt_path
                    );
                    if remove_worktree(&proj.repo_path, &wt_path, None, true, false)
                        .await
                        .is_ok()
                    {
                        self.save_worktree_meta(app, norm, None).await;
                        let _ = app.emit_to(
                            "main",
                            "jjdr:team-worktree-removed",
                            TeamWorktreeRemovedEvent {
                                project_id: proj.id.clone(),
                                worktree_path: wt_path.clone(),
                            },
                        );
                        cleaned_any = true;
                    }
                }
            }
        }
        // Also clean orphaned repo-less ephemeral review worktrees under `%APPDATA%/jjdr/review_worktrees`
        let repoless_root = review_worktrees_root(&self.config_dir);
        if let Ok(mut rd) = tokio::fs::read_dir(&repoless_root).await {
            while let Ok(Some(entry)) = rd.next_entry().await {
                let p = entry.path();
                if !tokio::fs::metadata(&p)
                    .await
                    .map(|m| m.is_dir())
                    .unwrap_or(false)
                {
                    continue;
                }
                let wt_str = p.to_string_lossy().to_string();
                if !is_auto_review_worktree_dir(&wt_str) {
                    continue;
                }
                let norm = normalize_path(&wt_str);
                if tracked_paths.contains(&norm)
                    || live_cwds.contains(&norm)
                    || is_dir_too_recent(&wt_str, min_age).await
                {
                    continue;
                }
                info!("Cleaning orphaned repoless auto-review workspace: {}", wt_str);
                let dir_bg = p.clone();
                tokio::spawn(async move {
                    remove_dir_in_background(dir_bg).await;
                });
                cleaned_any = true;
            }
        }
        prune_managed_bare_repos(&self.config_dir).await;
        if cleaned_any || retried_jobs_changed {
            let _ = app.emit_to("main", "jjdr:team-worktrees-dirty", true);
        }
    }
}

#[cfg(not(test))]
async fn is_dir_too_recent(path_str: &str, min_age: Duration) -> bool {
    if min_age.is_zero() {
        return false;
    }
    tokio::fs::metadata(path_str)
        .await
        .and_then(|m| m.modified())
        .ok()
        .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
        .map(|age| age < min_age)
        .unwrap_or(false)
}
