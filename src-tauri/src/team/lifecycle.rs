#[cfg(not(test))]
use std::collections::HashSet;
#[cfg(not(test))]
use std::sync::Arc;
#[cfg(not(test))]
use std::time::Duration;
#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use serde::Serialize;
#[cfg(not(test))]
use serde_json::json;
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{info, warn};

#[cfg(not(test))]
use crate::git::repoless_worktree::remove_repoless_workspace;
#[cfg(not(test))]
use crate::git::worktree::{normalize_path, remove_worktree};
#[cfg(not(test))]
use crate::team::jobs::{
    effective_auto_review_worktree_cap, select_worktree_eviction_targets, AutoReviewJob,
    AutoReviewJobPhase,
};
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use crate::team::report_archive::{
    archive_review_report_sync, remove_archived_report_sync, report_file_is_substantive_async,
};

#[cfg(not(test))]
#[derive(Debug, Clone, Serialize)]
pub struct TeamWorktreeRemovedEvent {
    pub project_id: String,
    pub worktree_path: String,
}

#[cfg(not(test))]
#[derive(Debug, Clone, Serialize)]
pub struct TeamWorktreeMetaUpdatedEvent {
    pub worktree_path: String,
    pub meta: Option<crate::store::projects::WorktreeCardMeta>,
}

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    /// Reviewer stamped/acked a completed review: kill terminal + delete ephemeral worktree,
    /// while preserving a lightweight `Acked` history entry until the reviewer deletes it.
    /// Strictly refuses to mark `Acked` or delete the worktree unless a GitHub comment is verified.
    pub async fn ack_job(self: &Arc<Self>, app: &AppHandle, request_id: &str) -> Result<(), String> {
        let Some(job) = self
            .jobs
            .lock()
            .ok()
            .and_then(|g| g.find(request_id).cloned())
        else {
            return Ok(());
        };
        if job.phase == AutoReviewJobPhase::Acked {
            return Ok(());
        }
        if job.phase != AutoReviewJobPhase::ReadyForAck {
            let team = self.store.get_settings().await.team;
            match self.check_github_review_evidence(&job, &team).await {
                Ok(probe) if probe.matched.is_some() => {
                    let report_ok =
                        report_file_is_substantive_async(job.report_path.as_deref()).await;
                    let mut verified = job.clone();
                    verified.review_verified = Some(true);
                    verified.completion_evidence = Some(
                        if report_ok { "gh_and_md" } else { "gh_only" }.to_string(),
                    );
                    verified.last_error = None;
                    if let Ok(mut g) = self.jobs.lock() {
                        g.upsert(verified);
                    }
                }
                Ok(probe) => {
                    let mut msg = "GitHub PR 코멘트가 아직 등록되지 않아 완료 처리 및 Worktree 삭제를 보류했습니다.".to_string();
                    if probe.has_pending_draft {
                        msg.push_str(
                            " (GitHub에 미제출 PENDING 드래프트 리뷰가 남아있습니다 — Submit 필요)",
                        );
                    }
                    self.diagnostics.record(
                        "lifecycle",
                        "ack_blocked",
                        &job.repo_url,
                        job.pr_number,
                        if probe.has_pending_draft {
                            "pending_draft_not_submitted"
                        } else {
                            "gh_comment_missing"
                        },
                        Some(msg.clone()),
                    );
                    return Err(msg);
                }
                Err(api_err) => {
                    let msg = format!(
                        "GitHub 코멘트 등록 여부를 확인할 수 없어 완료 처리 및 Worktree 삭제를 보류했습니다: {}",
                        api_err
                    );
                    self.diagnostics.record(
                        "lifecycle",
                        "ack_blocked",
                        &job.repo_url,
                        job.pr_number,
                        "gh_verify_error",
                        Some(msg.clone()),
                    );
                    return Err(msg);
                }
            }
        }
        self.cleanup_job_with_mode(app, request_id, false, true).await;
        self.trigger_dispatch_next_queued(app);
        Ok(())
    }

    pub async fn cancel_local_job(self: &Arc<Self>, app: &AppHandle, request_id: &str) {
        let existing = self
            .jobs
            .lock()
            .ok()
            .and_then(|g| g.find(request_id).cloned());
        if let Some(ref job) = existing {
            // Persist dismissed `(repo, pr, sha, requested_at_ms)` on server clock axis so deleting
            // or clearing Completed history never re-triggers `gh pr comment` PRs, while a strictly
            // newer author re-request is never blocked by local clock skew.
            let dismiss_ts = if job.requested_at_ms > 0 {
                job.requested_at_ms
            } else {
                self.api.estimated_server_now_ms()
            };
            self.mark_sha_dismissed(&job.repo_url, job.pr_number, &job.head_sha, dismiss_ts);

            // Allow the user to force-dismiss a job stuck in `CleaningUp(delete_failed)`
            // while kicking off one more best-effort background worktree removal.
            if job.phase == AutoReviewJobPhase::CleaningUp
                && job.cleanup_stage.as_deref() == Some("delete_failed")
            {
                if let Some(wt_path) = job.cleanup_worktree_path.clone() {
                    let repo_path = job.repo_path.clone();
                    let is_remote = job.project_id.starts_with("remote:");
                    let project_id = job.project_id.clone();
                    let app_bg = app.clone();
                    let orch_bg = Arc::clone(self);
                    tauri::async_runtime::spawn(async move {
                        let ok = if is_remote {
                            remove_repoless_workspace(&repo_path, &wt_path).await.is_ok()
                        } else {
                            remove_worktree(&repo_path, &wt_path, None, true, false)
                                .await
                                .is_ok()
                        };
                        if ok {
                            orch_bg
                                .save_worktree_meta(&app_bg, normalize_path(&wt_path), None)
                                .await;
                            let _ = app_bg.emit_to(
                                "main",
                                "jjdr:team-worktree-removed",
                                TeamWorktreeRemovedEvent {
                                    project_id,
                                    worktree_path: wt_path,
                                },
                            );
                        }
                    });
                }
                if let Ok(mut guard) = self.jobs.lock() {
                    guard.remove(request_id);
                }
                self.sync_review_keep_awake();
                self.emit_jobs(app);
                self.trigger_dispatch_next_queued(app);
                return;
            }
        }
        let is_history_dismiss = matches!(
            existing.as_ref().map(|j| j.phase),
            Some(AutoReviewJobPhase::Acked | AutoReviewJobPhase::Failed)
        );
        self.cleanup_job_with_mode(app, request_id, false, false).await;
        if !is_history_dismiss {
            self.trigger_dispatch_next_queued(app);
        }
    }

    pub(crate) async fn handle_remote_cancel_pr(
        self: &Arc<Self>,
        app: &AppHandle,
        repo_url: &str,
        pr_number: u64,
        reason: &str,
    ) {
        let targets: Vec<(String, Option<String>)> = self
            .jobs
            .lock()
            .ok()
            .map(|g| {
                g.jobs()
                    .iter()
                    .filter(|j| {
                        j.repo_url.eq_ignore_ascii_case(repo_url)
                            && j.pr_number == pr_number
                            && j.phase.is_in_flight()
                    })
                    .map(|j| (j.request_id.clone(), j.report_path.clone()))
                    .collect()
            })
            .unwrap_or_default();

        if targets.is_empty() {
            return;
        }
        let team = self.store.get_settings().await.team;
        for (id, report_path) in targets {
            let job_opt = self.jobs.lock().ok().and_then(|g| g.find(&id).cloned());
            let has_gh_comment = if let Some(ref job) = job_opt {
                self.check_github_review_evidence(job, &team)
                    .await
                    .ok()
                    .and_then(|p| p.matched)
                    .is_some()
            } else {
                false
            };
            // Preserve as `Acked` (Completed) on remote cancel ONLY when a GitHub comment was
            // actually posted (prevents unposted local MD files from appearing as Completed).
            if has_gh_comment {
                let _ = report_file_is_substantive_async(report_path.as_deref()).await;
                info!(
                    "Remote cancel for PR #{} ({}), but GitHub comment already posted; preserving as Completed",
                    pr_number, id
                );
                self.diagnostics.record(
                    "orchestrator",
                    "completed",
                    repo_url,
                    pr_number,
                    "preserved_on_remote_cancel",
                    Some("원격 취소 감지 시 GitHub 코멘트 등록이 확인되어 Completed로 보존".to_string()),
                );
                self.cleanup_job_with_mode(app, &id, false, true).await;
            } else {
                info!(
                    "Cancelling auto-review job {} ({}): {}",
                    id, pr_number, reason
                );
                self.diagnostics.record(
                    "orchestrator",
                    "cancelled",
                    repo_url,
                    pr_number,
                    "remote_cancelled",
                    Some(reason.to_string()),
                );
                self.abort_and_cleanup_job(app, &id, false).await;
            }
        }
        self.trigger_dispatch_next_queued(app);
    }

    /// Enforce the bounded global auto-review worktree disk cap (`max(10, global_cap + 6)`,
    /// hard-capped at `MAX_AUTO_REVIEW_WORKTREES_HARD_CEILING`).
    /// Evicts oldest non-active (`ReadyForAck` / `Failed`) worktrees first, archiving any
    /// substantive review report before deleting the worktree so no review content is lost.
    pub(crate) async fn enforce_auto_review_worktree_cap(
        self: &Arc<Self>,
        app: &AppHandle,
        reserve_slots: usize,
        exclude_request_id: Option<&str>,
    ) {
        let effective_cap = effective_auto_review_worktree_cap(
            self.store
                .get_settings()
                .await
                .team
                .global_max_auto_review_workers,
        );
        let _cap_guard = self.worktree_cap_lock.lock().await;
        let targets = {
            let jobs_snapshot = self.list_jobs();
            select_worktree_eviction_targets(
                &jobs_snapshot,
                effective_cap,
                reserve_slots,
                exclude_request_id,
            )
        };
        if targets.is_empty() {
            return;
        }
        for (req_id, phase) in targets {
            let meta = self
                .jobs
                .lock()
                .ok()
                .and_then(|g| g.find(&req_id).map(|j| (j.repo_url.clone(), j.pr_number)));
            if let Some((repo_url, pr_number)) = meta {
                info!(
                    "Auto-review worktree cap ({}) reached; auto-cleaning oldest {:?} job {} (PR #{})",
                    effective_cap, phase, req_id, pr_number
                );
                self.diagnostics.record(
                    "lifecycle",
                    "evicted",
                    &repo_url,
                    pr_number,
                    "worktree_cap",
                    Some(format!(
                        "자동 리뷰 워크트리 상한({}개) 초과로 가장 오래된 워크트리 자동 정리",
                        effective_cap
                    )),
                );
            }
            match phase {
                AutoReviewJobPhase::ReadyForAck => {
                    self.cleanup_job_with_mode(app, &req_id, false, true).await;
                }
                AutoReviewJobPhase::Failed => {
                    self.cleanup_job_with_mode(app, &req_id, true, false).await;
                }
                _ => {}
            }
        }
    }

    pub(crate) async fn abort_and_cleanup_job(
        self: &Arc<Self>,
        app: &AppHandle,
        request_id: &str,
        keep_failed: bool,
    ) {
        self.cleanup_job_with_mode(app, request_id, keep_failed, false)
            .await;
    }

    pub(crate) async fn cleanup_job_with_mode(
        self: &Arc<Self>,
        app: &AppHandle,
        request_id: &str,
        keep_failed: bool,
        preserve_as_acked: bool,
    ) {
        let Some(mut job) = self.jobs.lock().ok().and_then(|g| g.find(request_id).cloned()) else {
            return;
        };

        if !keep_failed && job.phase != AutoReviewJobPhase::Acked {
            job.phase = AutoReviewJobPhase::CleaningUp;
            job.cleanup_stage = Some("stopping_session".to_string());
            if job.cleanup_worktree_path.is_none() {
                job.cleanup_worktree_path = job.worktree_path.clone();
            }
            if let Ok(mut guard) = self.jobs.lock() {
                guard.upsert(job.clone());
            }
            self.emit_jobs(app);
        }

        // Collect ALL terminals anchored in this ephemeral review worktree (primary AI + any split/extra shells)
        let mut kill_addrs: HashSet<String> = HashSet::new();
        if let Some(ref addr) = job.terminal_address {
            kill_addrs.insert(addr.clone());
        }
        let target_wt_for_kill = job
            .worktree_path
            .as_deref()
            .or(job.cleanup_worktree_path.as_deref());
        if let Some(wt) = target_wt_for_kill {
            let norm_wt = normalize_path(wt);
            let wt_prefix = format!("{}/", norm_wt);
            let term_map = self.hub.terminals.read().await;
            for t in term_map.values() {
                let term_cwd = normalize_path(&t.cwd);
                let label_wt = t
                    .labels
                    .get("jjdr.worktree")
                    .map(|s| normalize_path(s))
                    .unwrap_or_default();
                if term_cwd == norm_wt || term_cwd.starts_with(&wt_prefix) || label_wt == norm_wt {
                    kill_addrs.insert(t.address.clone());
                }
            }
        }
        if !kill_addrs.is_empty() {
            let mut kill_set = tokio::task::JoinSet::new();
            for addr in kill_addrs {
                let herdr = Arc::clone(&self.herdr);
                kill_set.spawn(async move {
                    let _ = herdr
                        .call("terminal.kill", json!({ "terminal": addr }))
                        .await;
                    let _ = herdr
                        .call("terminal.rm", json!({ "terminal": addr }))
                        .await;
                });
            }
            while kill_set.join_next().await.is_some() {}
            self.hub.sync_terminals_now(&self.herdr).await;
            // Give Windows processes (Node.js / Gemini CLI / ConPTY) time to release CWD handles
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        // Before removing the ephemeral worktree, copy any finished review report into our
        // lightweight Cold Disk Archive (`%APPDATA%/jjdr/review_reports/`) off the async runtime
        // so Completed history cards can open `[Review MD]` on demand with zero RAM/CPU overhead.
        let archived_report_path = if preserve_as_acked || keep_failed {
            if let Some(src) = job.report_path.clone() {
                let cfg_dir = self.config_dir.clone();
                let req_id = job.request_id.clone();
                let pr_num = job.pr_number;
                tokio::task::spawn_blocking(move || {
                    archive_review_report_sync(&cfg_dir, &req_id, pr_num, &src)
                })
                .await
                .ok()
                .flatten()
            } else {
                None
            }
        } else {
            None
        };

        let mut removed_wt_event: Option<TeamWorktreeRemovedEvent> = None;
        let mut retry_cleanup_wt: Option<String> = None;

        let target_wt = job
            .worktree_path
            .clone()
            .or_else(|| job.cleanup_worktree_path.clone());
        if let Some(ref wt) = target_wt {
            if !keep_failed && job.phase == AutoReviewJobPhase::CleaningUp {
                job.cleanup_stage = Some("deleting_worktree".to_string());
                if let Ok(mut guard) = self.jobs.lock() {
                    guard.upsert(job.clone());
                }
                self.emit_jobs(app);
            }
            let norm_wt = normalize_path(wt);
            let wt_path_obj = std::path::Path::new(wt);
            let wt_exists = tokio::fs::try_exists(wt_path_obj).await.unwrap_or(false);
            let has_git = tokio::fs::try_exists(wt_path_obj.join(".git"))
                .await
                .unwrap_or(false);
            let remove_res = if job.project_id.starts_with("remote:") || (wt_exists && !has_git) {
                remove_repoless_workspace(&job.repo_path, wt).await
            } else {
                remove_worktree(&job.repo_path, wt, None, true, false).await
            };
            if let Err(err) = remove_res {
                retry_cleanup_wt = Some(wt.clone());
                warn!(
                    "Auto-review worktree removal failed for {} ({}): {} — scheduling background retry",
                    request_id, wt, err
                );
                self.diagnostics.record(
                    "lifecycle",
                    "cleanup_retry",
                    &job.repo_url,
                    job.pr_number,
                    "worktree_locked",
                    Some(format!(
                        "워크트리 즉시 삭제 실패로 백그라운드 재시도 예약: {}",
                        err
                    )),
                );
                let orch_retry = Arc::clone(self);
                let req_id_retry = job.request_id.clone();
                let project_id_retry = job.project_id.clone();
                let repo_path_retry = job.repo_path.clone();
                let wt_retry = wt.clone();
                let repo_url_retry = job.repo_url.clone();
                let pr_num_retry = job.pr_number;
                let diag_retry = Arc::clone(&self.diagnostics);
                let app_retry = app.clone();
                tauri::async_runtime::spawn(async move {
                    for delay_secs in [5u64, 15, 45] {
                        tokio::time::sleep(Duration::from_secs(delay_secs)).await;
                        let wt_retry_obj = std::path::Path::new(&wt_retry);
                        let retry_exists =
                            tokio::fs::try_exists(wt_retry_obj).await.unwrap_or(false);
                        let retry_has_git = tokio::fs::try_exists(wt_retry_obj.join(".git"))
                            .await
                            .unwrap_or(false);
                        let retry_res =
                            if project_id_retry.starts_with("remote:") || (retry_exists && !retry_has_git) {
                                remove_repoless_workspace(&repo_path_retry, &wt_retry).await
                            } else {
                                remove_worktree(&repo_path_retry, &wt_retry, None, true, false).await
                            };
                        if retry_res.is_ok()
                        {
                            info!(
                                "Auto-review worktree background retry succeeded for PR #{} ({})",
                                pr_num_retry, wt_retry
                            );
                            orch_retry
                                .save_worktree_meta(&app_retry, normalize_path(&wt_retry), None)
                                .await;
                            if let Ok(mut g) = orch_retry.jobs.lock() {
                                if let Some(j) = g.find(&req_id_retry).cloned() {
                                    if j.phase == AutoReviewJobPhase::CleaningUp {
                                        g.remove(&req_id_retry);
                                    } else {
                                        let mut cleared = j;
                                        cleared.cleanup_stage = None;
                                        cleared.cleanup_worktree_path = None;
                                        g.upsert(cleared);
                                    }
                                }
                            }
                            orch_retry.emit_jobs(&app_retry);
                            let _ = app_retry.emit_to(
                                "main",
                                "jjdr:team-worktree-removed",
                                TeamWorktreeRemovedEvent {
                                    project_id: project_id_retry,
                                    worktree_path: wt_retry,
                                },
                            );
                            let _ = app_retry.emit_to("main", "jjdr:team-worktrees-dirty", true);
                            return;
                        }
                    }
                    warn!(
                        "Auto-review worktree background retry exhausted for PR #{} ({})",
                        pr_num_retry, wt_retry
                    );
                    if let Ok(mut g) = orch_retry.jobs.lock() {
                        if let Some(j) = g.find(&req_id_retry).cloned() {
                            let mut failed_clean = j;
                            failed_clean.cleanup_stage = Some("delete_failed".to_string());
                            failed_clean.cleanup_worktree_path = Some(wt_retry.clone());
                            g.upsert(failed_clean);
                        }
                    }
                    orch_retry.emit_jobs(&app_retry);
                    diag_retry.record(
                        "lifecycle",
                        "cleanup_failed",
                        &repo_url_retry,
                        pr_num_retry,
                        "worktree_retry_exhausted",
                        Some(format!("백그라운드 재시도 후에도 워크트리 삭제 실패: {}", wt_retry)),
                    );
                });
            } else {
                self.save_worktree_meta(app, norm_wt, None).await;
                removed_wt_event = Some(TeamWorktreeRemovedEvent {
                    project_id: job.project_id.clone(),
                    worktree_path: wt.clone(),
                });
            }
        }

        if let Ok(mut guard) = self.trust_attempts.lock() {
            guard.remove(request_id);
        }
        if let Ok(mut guard) = self.missing_terminal_since.lock() {
            guard.remove(request_id);
        }
        if let Ok(mut guard) = self.idle_gh_check_backoff.lock() {
            guard.remove(request_id);
        }
        if let Ok(mut guard) = self.comment_missing_grace.lock() {
            guard.remove(request_id);
        }
        if let Ok(mut guard) = self.comment_nudge_attempts.lock() {
            guard.remove(request_id);
        }
        if let Ok(mut guard) = self.stuck_tracker.lock() {
            guard.remove(request_id);
        }

        if preserve_as_acked {
            job.phase = AutoReviewJobPhase::Acked;
            job.terminal_address = None;
            job.worktree_path = None;
            job.ready_for_ack_since_ms = None;
            job.report_path = archived_report_path;
            job.last_error = None;
            if let Some(retry_wt) = retry_cleanup_wt {
                job.cleanup_stage = Some("retrying_delete".to_string());
                job.cleanup_worktree_path = Some(retry_wt);
            } else {
                job.cleanup_stage = None;
                job.cleanup_worktree_path = None;
            }
            job.updated_ms = Utc::now().timestamp_millis();
            if let Ok(mut guard) = self.jobs.lock() {
                guard.upsert(job);
            }
        } else if keep_failed {
            // Preserve original `updated_ms` so Failed FIFO eviction order stays intact
            job.terminal_address = None;
            job.worktree_path = None;
            job.ready_for_ack_since_ms = None;
            job.report_path = archived_report_path;
            if let Some(retry_wt) = retry_cleanup_wt {
                job.cleanup_stage = Some("retrying_delete".to_string());
                job.cleanup_worktree_path = Some(retry_wt);
            } else {
                job.cleanup_stage = None;
                job.cleanup_worktree_path = None;
            }
            if let Ok(mut guard) = self.jobs.lock() {
                guard.upsert(job);
            }
        } else {
            if let Some(old_report) = job.report_path.clone() {
                let cfg_dir = self.config_dir.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    remove_archived_report_sync(&cfg_dir, Some(&old_report));
                })
                .await;
            }
            if let Some(retry_wt) = retry_cleanup_wt {
                // Keep CleaningUp job persisted while background deletion retries are running
                // so retry outcomes and startup recovery never orphan the worktree.
                job.phase = AutoReviewJobPhase::CleaningUp;
                job.terminal_address = None;
                job.worktree_path = None;
                job.ready_for_ack_since_ms = None;
                job.report_path = None;
                job.cleanup_stage = Some("retrying_delete".to_string());
                job.cleanup_worktree_path = Some(retry_wt);
                job.updated_ms = Utc::now().timestamp_millis();
                if let Ok(mut guard) = self.jobs.lock() {
                    guard.upsert(job);
                }
            } else if let Ok(mut guard) = self.jobs.lock() {
                guard.remove(request_id);
            }
        }
        self.sync_review_keep_awake();
        self.emit_jobs(app);
        if let Some(ev) = removed_wt_event {
            let _ = app.emit_to("main", "jjdr:team-worktree-removed", ev);
        }
        let _ = app.emit_to("main", "jjdr:team-worktrees-dirty", true);
    }

    pub(crate) async fn fail_job(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        err: String,
    ) {
        self.fail_job_inner(app, job, err, None).await;
    }

    /// Transitions an auto-review job to `Failed` with `completion_evidence = "gh_missing"` while
    /// preserving the ephemeral worktree, local report, and terminal session so the reviewer can
    /// inspect/post the missing GitHub comment, while immediately releasing the worker slot.
    pub(crate) async fn fail_job_comment_missing(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        err: String,
    ) {
        self.fail_job_inner(app, job, err, Some("gh_missing".to_string()))
            .await;
    }

    async fn fail_job_inner(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        err: String,
        evidence: Option<String>,
    ) {
        warn!("Auto-review job {} failed: {}", job.request_id, err);
        if let Ok(mut guard) = self.missing_terminal_since.lock() {
            guard.remove(&job.request_id);
        }
        if let Ok(mut guard) = self.trust_attempts.lock() {
            guard.remove(&job.request_id);
        }
        if let Ok(mut guard) = self.idle_gh_check_backoff.lock() {
            guard.remove(&job.request_id);
        }
        if let Ok(mut guard) = self.comment_missing_grace.lock() {
            guard.remove(&job.request_id);
        }
        if let Ok(mut guard) = self.comment_nudge_attempts.lock() {
            guard.remove(&job.request_id);
        }
        if let Ok(mut guard) = self.stuck_tracker.lock() {
            guard.remove(&job.request_id);
        }
        let mut failed = job.clone();
        failed.phase = AutoReviewJobPhase::Failed;
        failed.next_retry_ms = None;
        failed.review_verified = Some(false);
        if evidence.is_some() {
            failed.completion_evidence = evidence;
        }
        failed.last_error = Some(err);
        failed.updated_ms = Utc::now().timestamp_millis();
        let committed = if let Ok(mut guard) = self.jobs.lock() {
            let can_fail = guard
                .find(&job.request_id)
                .map(|cur| {
                    !matches!(
                        cur.phase,
                        AutoReviewJobPhase::CleaningUp | AutoReviewJobPhase::Acked
                    )
                })
                .unwrap_or(false);
            if can_fail {
                guard.upsert(failed);
                true
            } else {
                false
            }
        } else {
            false
        };
        if !committed {
            info!(
                "Skipping fail transition for PR #{} ({}): job was already cancelled or acked",
                job.pr_number, job.request_id
            );
            self.sync_review_keep_awake();
            self.trigger_dispatch_next_queued(app);
            return;
        }
        self.sync_review_keep_awake();
        self.emit_jobs(app);
        self.trigger_dispatch_next_queued(app);
    }

    pub(crate) fn trigger_dispatch_next_queued(self: &Arc<Self>, app: &AppHandle) {
        let orch = Arc::clone(self);
        let app_next = app.clone();
        tauri::async_runtime::spawn(async move {
            let team = orch.store.get_settings().await.team;
            if !team.enabled {
                return;
            }
            // Pause claiming new auto-review jobs while either REST or GraphQL quota is exhausted
            // (new AI workers invoke `gh` CLI which uses GraphQL), while keeping REST polling and
            // completion verification for already-running reviews completely unblocked.
            if orch.api.is_rate_limited_now().is_some()
                || orch.api.is_graphql_rate_limited_now().is_some()
            {
                return;
            }
            let user_only = team.auto_review_paused;
            let now = Utc::now().timestamp_millis();
            // Clamp concurrency to 1 when remaining REST/GraphQL quota is low (< 500) to avoid burst 403/429s.
            let effective_global_cap = if orch
                .api
                .effective_remaining()
                .map(|r| r < 500)
                .unwrap_or(false)
            {
                1
            } else {
                team.global_max_auto_review_workers
            };
            let mut claimed_ids: Vec<String> = Vec::new();
            let max_slots = effective_global_cap.max(1) as usize;
            if let Ok(mut g) = orch.jobs.lock() {
                for _ in 0..max_slots {
                    match g.try_claim_next_queued_filtered(
                        effective_global_cap,
                        team.per_project_max_workers,
                        now,
                        user_only,
                    ) {
                        Some(j) => claimed_ids.push(j.request_id),
                        None => break,
                    }
                }
            }
            if claimed_ids.is_empty() {
                return;
            }
            orch.sync_review_keep_awake();
            orch.emit_jobs(&app_next);
            for (idx, id) in claimed_ids.into_iter().enumerate() {
                let orch_i = Arc::clone(&orch);
                let app_i = app_next.clone();
                tauri::async_runtime::spawn(async move {
                    if idx > 0 {
                        tokio::time::sleep(Duration::from_secs((idx as u64) * 6)).await;
                        if !orch_i.is_job_still_active_for_launch(&id) {
                            return;
                        }
                    }
                    orch_i.launch_job(&app_i, &id, false, None).await;
                });
            }
        });
    }
}
