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
use crate::git::worktree::{create_detached_pr_worktree, normalize_path};
#[cfg(not(test))]
use crate::store::projects::WorktreeCardMeta;
#[cfg(not(test))]
use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};
#[cfg(not(test))]
use crate::team::model_routing::resolve_worker_spec_for_tier;
#[cfg(not(test))]
use crate::team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use crate::team::reject::{
    agent_supports_continue, assemble_auto_review_argv, is_gemini_bin, normalize_model_flag_value,
};
#[cfg(not(test))]
use crate::team::rereview::render_review_prompt_for_job;
#[cfg(not(test))]
use crate::team::types::ReviewRequestPayload;

#[cfg(not(test))]
impl AutoReviewOrchestrator {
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

        // Step A: Create or reuse detached PR worktree (skip_bootstrap)
        let wt_path = if resume_existing_wt {
            if let Some(ref existing) = job.worktree_path {
                if tokio::fs::try_exists(existing).await.unwrap_or(false) {
                    existing.clone()
                } else {
                    match self.create_worktree_for_job(app, &mut job).await {
                        Ok(p) => p,
                        Err(err) => {
                            self.fail_job(app, &job, err).await;
                            return;
                        }
                    }
                }
            } else {
                match self.create_worktree_for_job(app, &mut job).await {
                    Ok(p) => p,
                    Err(err) => {
                        self.fail_job(app, &job, err).await;
                        return;
                    }
                }
            }
        } else {
            match self.create_worktree_for_job(app, &mut job).await {
                Ok(p) => p,
                Err(err) => {
                    self.fail_job(app, &job, err).await;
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
        self.save_worktree_meta(norm_wt.clone(), Some(meta)).await;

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
        };
        let prompt = render_review_prompt_for_job(
            &team,
            &req_payload,
            &job.project_name,
            &report_rel,
            recovery_notice,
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
        let argv = assemble_auto_review_argv(
            &job.agent_id,
            &clean_model,
            use_continue,
            tier_cfg.agent.trim().is_empty(),
            tier_cfg.cli_options.as_deref(),
            Some(cli_prompt),
        );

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

        let run_res = match call_terminal_run_safe(&self.herdr, params, Some(&raw_name)).await {
            Ok(v) => v,
            Err(err) => {
                self.fail_job(
                    app,
                    &job,
                    format!("Failed to launch review AI session: {}", err),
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
        job.worktree_path = Some(wt_path);
        job.report_path = Some(report_abs);
        job.terminal_address = term_addr;
        job.phase = AutoReviewJobPhase::Reviewing;
        if job.review_started_ms.is_none() {
            job.review_started_ms = Some(now_ms);
        }
        job.updated_ms = now_ms;
        job.last_error = None;
        if let Ok(mut guard) = self.jobs.lock() {
            guard.upsert(job.clone());
        }

        self.hub.sync_terminals_now(&self.herdr).await;
        self.emit_jobs(app);
        let _ = app.emit_to("main", "jjdr:team-worktrees-dirty", true);

        let wakeup = Arc::clone(&self.poll_wakeup);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(700)).await;
            wakeup.notify_one();
        });
    }

    async fn create_worktree_for_job(
        self: &Arc<Self>,
        app: &AppHandle,
        job: &mut AutoReviewJob,
    ) -> Result<String, String> {
        self.enforce_auto_review_worktree_cap(app, 1, Some(&job.request_id))
            .await;

        if job.phase != AutoReviewJobPhase::CreatingWt {
            job.phase = AutoReviewJobPhase::CreatingWt;
            job.updated_ms = Utc::now().timestamp_millis();
            if let Ok(mut guard) = self.jobs.lock() {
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
        let wt = create_detached_pr_worktree(
            &job.repo_path,
            job.pr_number,
            &job.head_sha,
            &short_id,
            job.fetch_remote.as_deref(),
        )
        .await?;
        job.worktree_path = Some(wt.clone());
        if let Ok(mut guard) = self.jobs.lock() {
            guard.upsert(job.clone());
        }
        Ok(wt)
    }
}
