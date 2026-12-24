#[cfg(not(test))]
use std::path::Path;
#[cfg(not(test))]
use std::sync::Arc;
#[cfg(not(test))]
use std::time::Duration;

#[cfg(not(test))]
use chrono::Utc;
#[cfg(not(test))]
use serde_json::json;
#[cfg(not(test))]
use tauri::{AppHandle, Emitter};
#[cfg(not(test))]
use tracing::{info, warn};

#[cfg(not(test))]
use crate::commands::terminals::call_terminal_run_safe;
#[cfg(not(test))]
use crate::git::inspect::run_git;
#[cfg(not(test))]
use crate::git::pr_worktree::create_detached_pr_worktree_with_sparse;
#[cfg(not(test))]
use crate::git::repoless_worktree::{
    create_repoless_pr_workspace_with_sparse, remove_repoless_workspace,
};
#[cfg(not(test))]
use crate::git::sparse_checkout::{build_sparse_checkout_prompt_notice, WorktreeSparseOptions};
#[cfg(not(test))]
use crate::git::worktree::{
    ensure_pr_base_ref_best_effort, normalize_path, remove_worktree,
};
#[cfg(not(test))]
use crate::store::projects::WorktreeCardMeta;
#[cfg(not(test))]
use crate::store::team_settings::{ReviewModelTier, TeamOrchestrationSettings};
#[cfg(not(test))]
use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};
#[cfg(not(test))]
use crate::team::model_routing::{resolve_fallback_worker_spec, resolve_worker_spec_for_tier};
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use crate::team::poller_cache::{fetch_pr_issue_comments_strict_etag, fetch_pr_reviews_strict};
#[cfg(not(test))]
use crate::team::pr_context::{
    build_api_saving_review_notice, build_local_pr_context_markdown,
    collect_verified_local_diff_context,
};
#[cfg(not(test))]
use crate::team::reject::{
    agent_supports_continue, assemble_auto_review_argv, ensure_non_git_workspace_cli_flags,
    is_gemini_bin, normalize_model_flag_value,
};
#[cfg(not(test))]
use crate::team::types::normalize_github_id;
#[cfg(not(test))]
use crate::team::rereview::render_review_prompt_for_job;
#[cfg(not(test))]
use crate::team::types::ReviewRequestPayload;

#[cfg(not(test))]
const ABORTED_DURING_LAUNCH_SENTINEL: &str = "__aborted_during_launch__";

#[cfg(not(test))]
impl AutoReviewOrchestrator {
    pub(crate) fn is_job_still_active_for_launch(&self, request_id: &str) -> bool {
        self.jobs
            .lock()
            .ok()
            .and_then(|g| {
                g.find(request_id).map(|j| {
                    matches!(
                        j.phase,
                        AutoReviewJobPhase::CreatingWt | AutoReviewJobPhase::Reviewing
                    )
                })
            })
            .unwrap_or(false)
    }

    async fn cleanup_aborted_launch_worktree(&self, job: &AutoReviewJob, wt_path: &str) {
        if job.project_id.starts_with("remote:") {
            let _ = remove_repoless_workspace(&job.repo_path, wt_path).await;
        } else {
            let _ = remove_worktree(&job.repo_path, wt_path, None, true, false).await;
        }
    }

    pub(crate) async fn launch_job(
        self: &Arc<Self>,
        app: &AppHandle,
        request_id: &str,
        resume_existing_wt: bool,
        recovery_notice: Option<&str>,
    ) {
        let Some(mut job) = self
            .jobs
            .lock()
            .ok()
            .and_then(|g| g.find(request_id).cloned())
        else {
            return;
        };
        let team = self.store.get_settings().await.team;

        if !job.fallback_used {
            let project_default_agent = self
                .store
                .list_projects()
                .await
                .into_iter()
                .find(|p| p.id == job.project_id)
                .map(|p| p.default_agent)
                .unwrap_or_else(|| job.agent_id.clone());
            let spec = resolve_worker_spec_for_tier(
                &team,
                &project_default_agent,
                job.requested_tier,
            );
            job.agent_id = spec.agent_id;
            job.model = spec.model;
            job.actual_tier = spec.tier;
        }

        // Step A: Reuse valid existing worktree (prevents duplicate orphans on backoff retries
        //         as well as reboot resume) or create a fresh detached PR worktree.
        let existing_valid_wt = match job.worktree_path.as_deref() {
            Some(existing) if tokio::fs::try_exists(existing).await.unwrap_or(false) => {
                let p = Path::new(existing);
                let has_git = tokio::fs::try_exists(p.join(".git")).await.unwrap_or(false);
                let has_review_dir = tokio::fs::try_exists(p.join(".jjdr-review"))
                    .await
                    .unwrap_or(false);
                if has_git || has_review_dir {
                    Some((existing.to_string(), has_git))
                } else {
                    None
                }
            }
            _ => None,
        };
        let (wt_path, is_git_checkout, created_new_wt, sparse_excluded_dirs) =
            if let Some((reused_wt, reused_git)) = existing_valid_wt {
                let sp = if reused_git && (team.auto_sparse_skip_large_dirs || !team.worktree_sparse_exclude_paths.is_empty()) {
                    crate::git::sparse_checkout::read_applied_sparse_excludes(Path::new(&reused_wt)).await
                } else { Vec::new() };
                (reused_wt, reused_git, false, sp)
            } else {
                match self.create_worktree_for_job(app, &mut job, &team).await {
                    Ok((wt, is_git, excluded)) => (wt, is_git, true, excluded),
                    Err(err) if err == ABORTED_DURING_LAUNCH_SENTINEL => {
                        info!("Aborted launch for PR #{} ({}): cancelled/superseded", job.pr_number, job.request_id);
                        self.sync_review_keep_awake();
                        self.trigger_dispatch_next_queued(app);
                        return;
                    }
                    Err(err) => {
                        self.schedule_transient_retry_or_fail(app, &job, err, "worktree_fetch").await;
                        return;
                    }
                }
            };

        // Prepare report path `.jjdr-review/pr-<N>.md`
        let report_dir = Path::new(&wt_path).join(".jjdr-review");
        let _ = tokio::fs::create_dir_all(&report_dir).await;
        let report_rel = format!(".jjdr-review/pr-{}.md", job.pr_number);
        let report_abs = report_dir
            .join(format!("pr-{}.md", job.pr_number))
            .to_string_lossy()
            .to_string();

        let norm_wt = normalize_path(&wt_path);
        if !created_new_wt {
            let review_note = if job.is_rereview {
                format!("Re-Review #{} · by @{}", job.review_round.max(2), job.author_id)
            } else {
                format!("Auto-Review · by @{}", job.author_id)
            };
            let meta = WorktreeCardMeta {
                display_name: Some(format!("PR #{} · {}", job.pr_number, job.pr_title)),
                note: Some(review_note),
                mission_kind: Some("review".to_string()),
                pr_number: Some(job.pr_number as u32),
                pr_url: Some(job.pr_url.clone()),
                pr_badge_hidden: None,
            };
            self.save_worktree_meta(app, norm_wt.clone(), Some(meta)).await;
        }

        let req_payload = ReviewRequestPayload {
            request_id: job.request_id.clone(),
            repo_url: job.repo_url.clone(),
            pr_number: job.pr_number,
            pr_url: job.pr_url.clone(),
            pr_title: job.pr_title.clone(),
            base_branch: job.base_branch.clone(),
            head_branch: job.head_branch.clone(),
            head_sha: job.head_sha.clone(),
            author_id: job.author_id.clone(),
            created_ms: job.created_ms,
            updated_ms: job.updated_ms,
            is_draft: false,
            labels: Vec::new(),
            is_rereview: job.is_rereview,
            review_round: job.review_round.max(1),
            previous_reviewed_sha: job.previous_reviewed_sha.clone(),
            requested_at_ms: job.requested_at_ms,
            requested_tier: job.requested_tier,
            force_rerequest: false,
            has_unrequested_new_commit: false,
        };
        let effective_notice_owned: Option<String> = if !is_git_checkout {
            let gh_note = format!(
                "No local git checkout is mounted in this workspace (gh_only mode). Use `gh pr view {} --repo {}` and `gh pr diff {} --repo {}` to inspect the PR, post your GitHub review comment (`gh pr review {} --repo {}` or `gh pr comment {} --repo {}`), and write the full markdown report to `{}`.",
                job.pr_number, job.repo_url, job.pr_number, job.repo_url, job.pr_number, job.repo_url, job.pr_number, job.repo_url, report_rel
            );
            Some(match recovery_notice {
                Some(existing) if !existing.trim().is_empty() => format!("{}\n{}", existing, gh_note),
                _ => gh_note,
            })
        } else if job.project_id.starts_with("remote:") {
            let shallow_note = format!(
                "This workspace is a shallow (`--depth=1`) detached PR checkout without base-branch git history. Inspect files locally, and use `gh pr diff {} --repo {}` / `gh pr view {} --repo {}` for diffs and `gh pr review {} --repo {}` (or `gh pr comment {} --repo {}`) to submit your review.",
                job.pr_number, job.repo_url, job.pr_number, job.repo_url, job.pr_number, job.repo_url, job.pr_number, job.repo_url
            );
            Some(match recovery_notice {
                Some(existing) if !existing.trim().is_empty() => {
                    format!("{}\n{}", existing, shallow_note)
                }
                _ => shallow_note,
            })
        } else {
            // Local git checkout: pre-materialize bounded PR metadata + prior reviews + git diff --stat
            // into `.jjdr-review/pr-<N>-context.md` (0 extra GitHub API calls) and steer AI to local git.
            let context_rel = format!(".jjdr-review/pr-{}-context.md", job.pr_number);
            let context_abs = Path::new(&wt_path).join(&context_rel);
            let pr_key = (job.repo_url.to_ascii_lowercase(), job.pr_number);
            let cached_pr = self
                .shared_caches
                .pulls_by_repo
                .read()
                .await
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(&job.repo_url))
                .and_then(|(_, list)| list.iter().find(|p| p.number == job.pr_number).cloned());
            let cached_reviews = self
                .shared_caches
                .reviews_cache
                .write()
                .await
                .get(&pr_key)
                .unwrap_or_default();
            let cached_comments = self
                .shared_caches
                .issue_comments_cache
                .write()
                .await
                .get(&pr_key)
                .unwrap_or_default();
            let base_sha_opt = cached_pr
                .as_ref()
                .map(|p| p.base.sha.trim())
                .filter(|s| !s.is_empty());
            ensure_pr_base_ref_best_effort(
                &job.repo_path,
                job.fetch_remote.as_deref(),
                &job.base_branch,
                base_sha_opt,
            )
            .await;
            let diff_ctx = collect_verified_local_diff_context(
                &wt_path,
                job.fetch_remote.as_deref(),
                &job.base_branch,
                base_sha_opt,
            )
            .await;
            let ctx_md = build_local_pr_context_markdown(
                job.pr_number,
                &job.pr_title,
                &job.pr_url,
                &job.author_id,
                &job.base_branch,
                &job.head_branch,
                &job.head_sha,
                cached_pr.as_ref(),
                &cached_reviews,
                &cached_comments,
                diff_ctx.diff_stat.as_deref(),
            );
            let _ = tokio::fs::create_dir_all(Path::new(&wt_path).join(".jjdr-review")).await;
            let _ = tokio::fs::write(&context_abs, ctx_md).await;
            let api_guard_note = build_api_saving_review_notice(
                &context_rel,
                diff_ctx.verified_base_ref.as_deref(),
                job.pr_number,
                &job.repo_url,
                job.is_rereview,
            );
            Some(match recovery_notice {
                Some(existing) if !existing.trim().is_empty() => {
                    format!("{}\n{}", existing, api_guard_note)
                }
                _ => api_guard_note,
            })
        };
        let effective_notice_owned = match (
            effective_notice_owned,
            build_sparse_checkout_prompt_notice(&sparse_excluded_dirs),
        ) {
            (Some(b), Some(s)) => Some(format!("{}\n{}", b, s)),
            (None, Some(s)) => Some(s),
            (other, None) => other,
        };
        let prompt = render_review_prompt_for_job(
            &team,
            &req_payload,
            &job.project_name,
            &report_rel,
            effective_notice_owned.as_deref(),
        );
        let prompt_rel = format!(".jjdr-review/prompt-{}.md", job.pr_number);
        let prompt_abs = report_dir.join(format!("prompt-{}.md", job.pr_number));
        let cli_prompt = match tokio::fs::write(&prompt_abs, &prompt).await {
            Ok(()) => format!(
                "Read {} and follow every instruction in it completely.",
                prompt_rel
            ),
            Err(err) => {
                warn!(
                    "Failed to write {}: {} (falling back to inline argv prompt)",
                    prompt_rel, err
                );
                prompt
            }
        };

        let clean_model = normalize_model_flag_value(&job.model);
        let use_continue = resume_existing_wt && agent_supports_continue(&job.agent_id);
        let tier_cfg = team.tier_config(job.actual_tier);
        let mut argv = assemble_auto_review_argv(
            &job.agent_id,
            &clean_model,
            use_continue,
            tier_cfg.agent.trim().is_empty(),
            tier_cfg.cli_options.as_deref(),
            Some(cli_prompt),
        );
        if !is_git_checkout {
            ensure_non_git_workspace_cli_flags(&mut argv);
        }

        // Snapshot pre-existing GitHub review/comment IDs by `my_id` before launching the AI worker
        // so fast re-reviews or tier upgrades cannot falsely verify against a prior round's comment.
        if !job.fallback_used
            && job.baseline_review_ids.is_empty()
            && job.baseline_comment_ids.is_empty()
        {
            let (base_reviews, base_comments) =
                self.capture_baseline_gh_evidence_ids(&job, &team).await;
            job.baseline_review_ids = base_reviews;
            job.baseline_comment_ids = base_comments;
        }

        let mut labels = serde_json::Map::new();
        labels.insert("jjdr.project".into(), json!(job.project_id));
        labels.insert("jjdr.worktree".into(), json!(norm_wt));
        labels.insert("jjdr.branch".into(), json!(format!("pr-{}", job.pr_number)));
        labels.insert("jjdr.agent".into(), json!(argv[0]));
        labels.insert("jjdr.role".into(), json!("auto_review"));
        labels.insert("jjdr.request_id".into(), json!(job.request_id));

        let is_gemini = argv.first().map(|a| is_gemini_bin(a)).unwrap_or(false);
        let gemini_tag = if is_gemini {
            Some(uuid::Uuid::new_v4().to_string())
        } else {
            None
        };
        if let Some(ref tag) = gemini_tag {
            labels.insert("jjdr.gemini_tag".into(), json!(tag));
        }

        let short_req: String = job
            .request_id
            .chars()
            .rev()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(6)
            .collect();
        let raw_name = if short_req.is_empty() {
            format!("{}-rev-pr{}", job.project_name, job.pr_number)
        } else {
            format!("{}-rev-pr{}-{}", job.project_name, job.pr_number, short_req)
        };

        let mut env_map = serde_json::Map::new();
        if let Some(tag) = gemini_tag {
            env_map.insert("JJDR_GEMINI_ADDR".into(), json!(tag));
        }
        if is_gemini && !clean_model.is_empty() {
            env_map.insert("GEMINI_MODEL".into(), json!(clean_model));
        }

        info!(
            "Launching {} PR #{} (round={}) with argv={:?} env_keys={:?}",
            if job.is_rereview {
                "re-review"
            } else {
                "auto-review"
            },
            job.pr_number,
            job.review_round.max(1),
            argv,
            env_map.keys().collect::<Vec<_>>()
        );
        self.diagnostics.record(
            "launcher",
            "launched",
            &job.repo_url,
            job.pr_number,
            job.actual_tier.as_str(),
            Some(format!(
                "요청={} → 실행={} · {} {} · argv={:?}",
                job.requested_tier.label_ko(),
                job.actual_tier.label_ko(),
                job.agent_id,
                if clean_model.is_empty() {
                    "(default)"
                } else {
                    clean_model.as_str()
                },
                argv
            )),
        );

        let mut params = json!({
            "argv": argv,
            "cwd": wt_path,
            "labels": serde_json::Value::Object(labels),
            "outlive_parent": true,
            "no_parent": true,
            "keep": true,
            "wait": false
        });
        if !env_map.is_empty() {
            params["env"] = serde_json::Value::Object(env_map);
        }

        if !self.is_job_still_active_for_launch(&job.request_id) {
            info!(
                "Aborting launch of PR #{} ({}) before terminal spawn: job was cancelled/superseded",
                job.pr_number, job.request_id
            );
            if created_new_wt {
                self.cleanup_aborted_launch_worktree(&job, &wt_path).await;
            }
            self.sync_review_keep_awake();
            self.trigger_dispatch_next_queued(app);
            return;
        }

        let run_res = match call_terminal_run_safe(&self.herdr, params, Some(&raw_name)).await {
            Ok(v) => v,
            Err(err) => {
                self.schedule_transient_retry_or_fail(
                    app,
                    &job,
                    format!("Failed to launch review AI session: {}", err),
                    "terminal_launch",
                )
                .await;
                return;
            }
        };

        let term_addr = run_res
            .get("terminal")
            .and_then(|t| t.get("address"))
            .or_else(|| run_res.get("address"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let now_ms = Utc::now().timestamp_millis();
        job.model = clean_model;
        job.worktree_path = Some(wt_path.clone());
        job.report_path = Some(report_abs);
        job.terminal_address = term_addr;
        job.phase = AutoReviewJobPhase::Reviewing;
        job.next_retry_ms = None;
        if job.review_started_ms.is_none() {
            job.review_started_ms = Some(now_ms);
        }
        job.updated_ms = now_ms;
        job.last_error = None;
        let committed = if let Ok(mut guard) = self.jobs.lock() {
            let still_active = guard
                .find(&job.request_id)
                .map(|cur| {
                    matches!(
                        cur.phase,
                        AutoReviewJobPhase::CreatingWt | AutoReviewJobPhase::Reviewing
                    )
                })
                .unwrap_or(false);
            if still_active {
                guard.upsert(job.clone());
                true
            } else {
                false
            }
        } else {
            false
        };
        if !committed {
            warn!(
                "PR #{} ({}) was cancelled/superseded during terminal spawn; killing orphan session",
                job.pr_number, job.request_id
            );
            if let Some(ref addr) = job.terminal_address {
                let _ = self
                    .herdr
                    .call("terminal.kill", json!({ "terminal": addr }))
                    .await;
                let _ = self
                    .herdr
                    .call("terminal.rm", json!({ "terminal": addr }))
                    .await;
            }
            if created_new_wt {
                self.cleanup_aborted_launch_worktree(&job, &wt_path).await;
            }
            self.sync_review_keep_awake();
            self.trigger_dispatch_next_queued(app);
            return;
        }

        self.sync_review_keep_awake();
        self.hub.sync_terminals_now(&self.herdr).await;
        self.emit_jobs(app);
        let _ = app.emit_to("main", "jjdr:team-worktrees-dirty", true);

        let wakeup = Arc::clone(&self.poll_wakeup);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(700)).await;
            wakeup.notify_one();
        });
    }

    async fn capture_baseline_gh_evidence_ids(
        &self,
        job: &AutoReviewJob,
        team: &TeamOrchestrationSettings,
    ) -> (Vec<u64>, Vec<u64>) {
        let Some(my_id) = self.resolve_effective_github_id(team).await else {
            return (Vec::new(), Vec::new());
        };
        let mut review_ids: Vec<u64> = Vec::new();
        let mut comment_ids: Vec<u64> = Vec::new();
        let pr_key = (job.repo_url.to_ascii_lowercase(), job.pr_number);

        // Validate baseline via ETag (HTTP 304 = 0 quota when unchanged; HTTP 200 refreshes
        // newly posted prior-round reviews/comments so round 2+ never misidentifies old IDs).
        let reviews_list = match fetch_pr_reviews_strict(
            &self.api,
            &self.shared_caches.reviews_cache,
            &job.repo_url,
            job.pr_number,
        )
        .await
        {
            Ok(list) => list,
            Err(_) => self
                .shared_caches
                .reviews_cache
                .write()
                .await
                .get(&pr_key)
                .unwrap_or_default(),
        };
        for r in reviews_list {
            let same_user = r
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(my_id.as_str());
            if same_user && r.id > 0 && !review_ids.contains(&r.id) {
                review_ids.push(r.id);
                if review_ids.len() >= 64 {
                    break;
                }
            }
        }

        let comments_list = match fetch_pr_issue_comments_strict_etag(
            &self.api,
            &self.shared_caches.issue_comments_cache,
            &job.repo_url,
            job.pr_number,
        )
        .await
        {
            Ok(list) => list,
            Err(_) => self
                .shared_caches
                .issue_comments_cache
                .write()
                .await
                .get(&pr_key)
                .unwrap_or_default(),
        };
        for c in comments_list.into_iter().rev() {
            let same_user = c
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(my_id.as_str());
            if same_user && c.id > 0 && !comment_ids.contains(&c.id) {
                comment_ids.push(c.id);
                if comment_ids.len() >= 64 {
                    break;
                }
            }
        }
        (review_ids, comment_ids)
    }

    async fn create_worktree_for_job(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &mut AutoReviewJob,
        team: &TeamOrchestrationSettings,
    ) -> Result<(String, bool, Vec<String>), String> {
        self.enforce_auto_review_worktree_cap(app, 1, Some(&job.request_id))
            .await;

        if !self.is_job_still_active_for_launch(&job.request_id) {
            return Err(ABORTED_DURING_LAUNCH_SENTINEL.to_string());
        }

        if job.phase != AutoReviewJobPhase::CreatingWt {
            job.phase = AutoReviewJobPhase::CreatingWt;
            job.updated_ms = Utc::now().timestamp_millis();
            if let Ok(mut guard) = self.jobs.lock() {
                let still_active = guard
                    .find(&job.request_id)
                    .map(|cur| {
                        matches!(
                            cur.phase,
                            AutoReviewJobPhase::CreatingWt | AutoReviewJobPhase::Reviewing
                        )
                    })
                    .unwrap_or(false);
                if !still_active {
                    return Err(ABORTED_DURING_LAUNCH_SENTINEL.to_string());
                }
                guard.upsert(job.clone());
            }
            self.emit_jobs(app);
        }

        let short_id: String = job
            .request_id
            .chars()
            .rev()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(6)
            .collect();

        let sparse_opts = WorktreeSparseOptions {
            auto_skip_large_unchanged: team.auto_sparse_skip_large_dirs,
            manual_exclude_paths: team.worktree_sparse_exclude_paths.clone(),
            base_branch: (!job.base_branch.trim().is_empty()).then(|| job.base_branch.clone()),
        };

        let (wt, is_git_checkout, sparse_excluded) = if job.project_id.starts_with("remote:") {
            let host = crate::team::identity::extract_host_from_normalized_repo(&job.repo_url)
                .unwrap_or_else(|| "github.com".to_string());
            let token_opt = self.api.resolve_token(&host).await.ok();
            let first = create_repoless_pr_workspace_with_sparse(
                &self.config_dir,
                &job.repo_url,
                job.pr_number,
                &job.head_sha,
                &short_id,
                &team.repoless_checkout_mode,
                token_opt.as_deref(),
                &sparse_opts,
            )
            .await;
            let ws = match first {
                Ok(ws) => ws,
                Err(err1) => {
                    let low = err1.to_ascii_lowercase();
                    let is_auth_err = low.contains("authentication failed")
                        || low.contains("could not read username")
                        || low.contains("invalid username or token")
                        || low.contains("401")
                        || low.contains("403");
                    if is_auth_err {
                        self.api.invalidate_token(&host);
                        let fresh_token = self.api.resolve_token(&host).await.ok();
                        create_repoless_pr_workspace_with_sparse(
                            &self.config_dir,
                            &job.repo_url,
                            job.pr_number,
                            &job.head_sha,
                            &short_id,
                            &team.repoless_checkout_mode,
                            fresh_token.as_deref(),
                            &sparse_opts,
                        )
                        .await?
                    } else {
                        return Err(err1);
                    }
                }
            };
            job.repo_path = ws.bare_repo_path;
            (ws.worktree_path, ws.is_git_checkout, ws.sparse_excluded_dirs)
        } else {
            let outcome = create_detached_pr_worktree_with_sparse(
                &job.repo_path,
                job.pr_number,
                &job.head_sha,
                &short_id,
                job.fetch_remote.as_deref(),
                &sparse_opts,
            )
            .await?;
            (outcome.worktree_path, true, outcome.sparse_excluded_dirs)
        };
        if !sparse_excluded.is_empty() {
            self.diagnostics.record(
                "launcher", "system", &job.repo_url, job.pr_number,
                "sparse_checkout_applied",
                Some(format!("omitted={}", sparse_excluded.join(", "))),
            );
        }
        job.worktree_path = Some(wt.clone());
        let committed = if let Ok(mut guard) = self.jobs.lock() {
            let still_active = guard
                .find(&job.request_id)
                .map(|cur| {
                    matches!(
                        cur.phase,
                        AutoReviewJobPhase::CreatingWt | AutoReviewJobPhase::Reviewing
                    )
                })
                .unwrap_or(false);
            if still_active {
                guard.upsert(job.clone());
                true
            } else {
                false
            }
        } else {
            false
        };
        if !committed {
            self.cleanup_aborted_launch_worktree(job, &wt).await;
            return Err(ABORTED_DURING_LAUNCH_SENTINEL.to_string());
        }
        // Immediately persist card metadata and emit updated job (with `worktree_path`)
        // so Radar never renders `(detached)` + `정리 대기 중` while baseline API/terminal launch runs.
        let norm_wt = normalize_path(&wt);
        let review_note = if job.is_rereview {
            format!("Re-Review #{} · by @{}", job.review_round.max(2), job.author_id)
        } else {
            format!("Auto-Review · by @{}", job.author_id)
        };
        let meta = WorktreeCardMeta {
            display_name: Some(format!("PR #{} · {}", job.pr_number, job.pr_title)),
            note: Some(review_note),
            mission_kind: Some("review".to_string()),
            pr_number: Some(job.pr_number as u32),
            pr_url: Some(job.pr_url.clone()),
            pr_badge_hidden: None,
        };
        self.save_worktree_meta(app, norm_wt, Some(meta)).await;
        self.emit_jobs(app);
        Ok((wt, is_git_checkout, sparse_excluded))
    }

    pub(crate) async fn try_fallback_to_low_tier(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        team: &TeamOrchestrationSettings,
        trigger_code: &str,
        trigger_detail: &str,
    ) -> bool {
        if job.fallback_used {
            return false;
        }
        let project_default_agent = self
            .store
            .list_projects()
            .await
            .into_iter()
            .find(|p| p.id == job.project_id)
            .map(|p| p.default_agent)
            .unwrap_or_else(|| job.agent_id.clone());

        let Some(low_spec) = resolve_fallback_worker_spec(
            team,
            &project_default_agent,
            job.actual_tier,
            &job.agent_id,
            &job.model,
        ) else {
            return false;
        };

        info!(
            "Auto-review PR #{} ({}) failed on {} ({} {}) via {}; switching to Low fallback ({} {})",
            job.pr_number,
            job.request_id,
            job.actual_tier.as_str(),
            job.agent_id,
            job.model,
            trigger_code,
            low_spec.agent_id,
            low_spec.model
        );
        self.diagnostics.record(
            "monitor",
            "fallback",
            &job.repo_url,
            job.pr_number,
            trigger_code,
            Some(format!(
                "{} 실패({}) → 하급 Fallback ({}{}) 자동 전환",
                job.actual_tier.label_ko(),
                trigger_detail,
                low_spec.agent_id,
                if low_spec.model.is_empty() {
                    String::new()
                } else {
                    format!(" · {}", low_spec.model)
                }
            )),
        );
        self.trigger_fallback_ai(app, job, &low_spec.agent_id, &low_spec.model)
            .await;
        true
    }

    pub(crate) async fn trigger_fallback_ai(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &AutoReviewJob,
        fallback_agent: &str,
        fallback_model: &str,
    ) {
        if let Some(ref addr) = job.terminal_address {
            let _ = self
                .herdr
                .call("terminal.kill", json!({ "terminal": addr }))
                .await;
            let _ = self
                .herdr
                .call("terminal.rm", json!({ "terminal": addr }))
                .await;
        }
        if let Some(ref wt) = job.worktree_path {
            let _ = run_git(Path::new(wt), &["checkout", "--", "."]).await;
        }
        // Remove any partial untracked report left behind by the rate-limited primary AI
        if let Some(ref report) = job.report_path {
            let _ = tokio::fs::remove_file(report).await;
        }
        let mut next = job.clone();
        next.agent_id = fallback_agent.trim().to_string();
        next.model = normalize_model_flag_value(fallback_model);
        next.actual_tier = ReviewModelTier::Low;
        next.fallback_used = true;
        next.terminal_address = None;
        next.updated_ms = Utc::now().timestamp_millis();
        if let Ok(mut guard) = self.jobs.lock() {
            guard.upsert(next);
        }
        self.sync_review_keep_awake();
        self.emit_jobs(app);

        self.launch_job(
            app,
            &job.request_id,
            false,
            Some("Previous AI could not complete the review (quota/error). Check existing comments on this PR first to avoid duplicates, then complete the review."),
        )
        .await;
    }
}
