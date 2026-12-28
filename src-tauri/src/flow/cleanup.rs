use std::fs;
use std::path::{Path, PathBuf};

use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};

use super::review_tracker::FlowReviewEventKind;
use super::storage::{
    flow_dir, is_allowed_flow_doc_file, sanitize_slug, write_atomic,
};
use super::{FlowState, FLOW_PROMPT_FILE, MAX_FLOW_DOC_BYTES};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowCleanupBundleResult {
    pub target_dir: String,
    pub exported_files: Vec<String>,
    pub readme_created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowCleanupCompleteResult {
    pub archive_dir: Option<String>,
    pub bundle: Option<FlowCleanupBundleResult>,
    pub flow_dir_removed: bool,
}

/// Sanitizes a single-segment PR archive folder name (no slashes, no `..`, max 72 chars).
pub fn sanitize_bundle_folder_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(72));
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '.' {
            out.push(ch);
            last_dash = false;
        } else if ch == '-' {
            if !last_dash && !out.is_empty() {
                out.push('-');
                last_dash = true;
            }
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 72 {
            break;
        }
    }
    let trimmed = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "pr-flow-bundle".to_string()
    } else {
        trimmed
    }
}

fn format_ts(ts_ms: u64) -> String {
    Local
        .timestamp_millis_opt(ts_ms as i64)
        .earliest()
        .map(|dt| dt.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "-".to_string())
}

fn review_kind_label(kind: FlowReviewEventKind) -> &'static str {
    match kind {
        FlowReviewEventKind::Requested => "리뷰 요청",
        FlowReviewEventKind::FeedbackReceived => "피드백 수신",
        FlowReviewEventKind::FixDispatched => "AI 수정 반영",
        FlowReviewEventKind::Approved => "리뷰 승인",
        FlowReviewEventKind::Merged => "PR 머지",
    }
}

fn build_pr_bundle_readme(
    state: &FlowState,
    exported_files: &[String],
    now_ts_ms: u64,
) -> String {
    let mut md = String::with_capacity(2048);
    if let Some(num) = state.pr_number {
        md.push_str(&format!("# PR #{} — {}\n\n", num, state.goal.trim()));
    } else {
        md.push_str(&format!("# {} — {}\n\n", state.branch, state.goal.trim()));
    }

    md.push_str("## Overview\n\n");
    md.push_str("| 항목 | 내용 |\n| :--- | :--- |\n");
    md.push_str(&format!("| **Branch** | `{}` |\n", state.branch));
    if let Some(url) = state.pr_url.as_deref().filter(|u| !u.trim().is_empty()) {
        if let Some(num) = state.pr_number {
            md.push_str(&format!("| **Pull Request** | [#{}]({}) |\n", num, url));
        } else {
            md.push_str(&format!("| **Pull Request** | {} |\n", url));
        }
    } else if let Some(num) = state.pr_number {
        md.push_str(&format!("| **Pull Request** | #{} |\n", num));
    }
    md.push_str(&format!("| **Preset** | `{:?}` |\n", state.preset));
    md.push_str(&format!("| **Created** | {} |\n", format_ts(state.created_ms)));
    md.push_str(&format!("| **Archived** | {} |\n\n", format_ts(now_ts_ms)));

    md.push_str("## Flow Stages\n\n");
    for stage in state.effective_pipeline() {
        let status = state
            .stages
            .get(&stage)
            .map(|r| format!("{:?}", r.status))
            .unwrap_or_else(|| "Pending".to_string());
        if let Some(custom) = state.custom_stage_spec(&stage) {
            md.push_str(&format!(
                "- {} (`{}`): **{}**\n",
                custom.label,
                stage.as_str(),
                status
            ));
        } else {
            md.push_str(&format!("- `{}`: **{}**\n", stage.label(), status));
        }
    }
    md.push('\n');

    let tracker = &state.review_tracker;
    if tracker.request_count > 0
        || tracker.feedback_count > 0
        || tracker.fix_count > 0
        || !tracker.events.is_empty()
    {
        md.push_str("## Code Review Summary\n\n");
        md.push_str(&format!(
            "- **Rounds**: {} · **Requests**: {} · **Feedback**: {} · **Fixes**: {}\n\n",
            tracker.current_round,
            tracker.request_count,
            tracker.feedback_count,
            tracker.fix_count
        ));
        if !tracker.events.is_empty() {
            md.push_str("### Timeline\n\n");
            for ev in &tracker.events {
                let reviewers = if ev.reviewers.is_empty() {
                    String::new()
                } else {
                    format!(
                        " ({})",
                        ev.reviewers
                            .iter()
                            .map(|r| format!("@{}", r))
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                let summary = if ev.summary.is_empty() {
                    String::new()
                } else {
                    format!(" — {}", ev.summary)
                };
                md.push_str(&format!(
                    "- `[R{}]` {} · **{}**{}{}\n",
                    ev.round,
                    format_ts(ev.ts_ms),
                    review_kind_label(ev.kind),
                    reviewers,
                    summary
                ));
            }
            md.push('\n');
        }
    }

    if !exported_files.is_empty() {
        md.push_str("## Included Documents\n\n");
        for fname in exported_files {
            md.push_str(&format!("- [{}](./{})\n", fname, fname));
        }
        md.push('\n');
    }

    md
}

/// Exports selected Flow markdown artifacts + optional auto-generated `README.md` into
/// `<repo_path>/docs/pr-archive/<safe_folder>/` (main project repo so artifacts survive worktree deletion).
pub fn export_pr_bundle_to_project(
    repo_path: &Path,
    worktree_path: &Path,
    state: &FlowState,
    folder_name: &str,
    include_files: &[String],
    include_readme: bool,
    now_ts_ms: u64,
) -> Result<FlowCleanupBundleResult, String> {
    let base_root: PathBuf = repo_path.join("docs").join("pr-archive");
    fs::create_dir_all(&base_root)
        .map_err(|e| format!("Failed to create docs/pr-archive directory: {}", e))?;

    let fallback_folder = match state.pr_number {
        Some(num) => format!("PR-{}_{}", num, sanitize_slug(&state.branch)),
        None => format!("flow_{}", sanitize_slug(&state.branch)),
    };
    let safe_folder = if folder_name.trim().is_empty() {
        sanitize_bundle_folder_name(&fallback_folder)
    } else {
        sanitize_bundle_folder_name(folder_name)
    };
    let target_dir = base_root.join(&safe_folder);
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed to create PR archive folder: {}", e))?;

    let canon_root = fs::canonicalize(&base_root)
        .map_err(|e| format!("Failed to canonicalize pr-archive root: {}", e))?;
    let canon_target = fs::canonicalize(&target_dir)
        .map_err(|e| format!("Failed to canonicalize target bundle dir: {}", e))?;
    if !canon_target.starts_with(&canon_root) || canon_target == canon_root {
        return Err("Target PR bundle path escapes docs/pr-archive root".to_string());
    }

    let src_dir = flow_dir(worktree_path);
    let mut exported_files: Vec<String> = Vec::new();
    for raw_name in include_files {
        let name = raw_name.trim();
        if !is_allowed_flow_doc_file(name) || name.eq_ignore_ascii_case(FLOW_PROMPT_FILE) {
            continue;
        }
        if exported_files.iter().any(|f| f == name) {
            continue;
        }
        let src = src_dir.join(name);
        let Ok(meta) = fs::symlink_metadata(&src) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FLOW_DOC_BYTES as u64 {
            continue;
        }
        let bytes = fs::read(&src)
            .map_err(|e| format!("Failed to read flow document '{}': {}", name, e))?;
        write_atomic(&target_dir.join(name), &bytes)?;
        exported_files.push(name.to_string());
    }
    exported_files.sort();

    let mut readme_created = false;
    if include_readme {
        let readme_md = build_pr_bundle_readme(state, &exported_files, now_ts_ms);
        write_atomic(&target_dir.join("README.md"), readme_md.as_bytes())?;
        readme_created = true;
    }

    Ok(FlowCleanupBundleResult {
        target_dir: target_dir.to_string_lossy().to_string(),
        exported_files,
        readme_created,
    })
}

/// Safely removes `<worktree_path>/.jjdr-flow` without following symlinks when the user
/// wants to close Flow mode while keeping the git worktree intact.
pub fn remove_flow_dir_if_exists(worktree_path: &Path) -> Result<bool, String> {
    let dir = flow_dir(worktree_path);
    let meta = match fs::symlink_metadata(&dir) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("Failed to inspect .jjdr-flow directory: {}", e)),
    };
    if meta.file_type().is_symlink() {
        return Err("Refusing to delete symlinked .jjdr-flow directory".to_string());
    }
    if !meta.is_dir() {
        return Ok(false);
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("Failed to remove .jjdr-flow directory: {}", e))?;
    Ok(true)
}
