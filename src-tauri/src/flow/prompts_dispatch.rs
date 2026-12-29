use crate::flow::custom::FlowSkillChainMode;
use crate::flow::prompts::FlowPromptKind;

pub fn format_direct_slash_token(skill: &str) -> String {
    let trimmed = skill.trim();
    if trimmed.starts_with('/') || trimmed.starts_with('$') {
        trimmed.to_string()
    } else {
        format!("/{}", trimmed)
    }
}

/// Keeps 1-line terminal dispatch stage tags pure printable ASCII so Windows ConPTY
/// `ReadConsoleInputW` never emits `vk=0` non-ASCII key events that break Codex `PasteBurst`.
pub fn sanitize_dispatch_stage_tag(stage_label: &str) -> String {
    let mut out = String::with_capacity(stage_label.len().min(48));
    let mut prev_space = false;
    for ch in stage_label.trim().chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
            out.push(ch);
            prev_space = false;
        } else if ch == ' ' && !out.is_empty() && !prev_space {
            out.push('_');
            prev_space = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let cleaned = out.trim_matches('_');
    if cleaned.is_empty() {
        "stage".to_string()
    } else {
        cleaned.to_string()
    }
}

fn sanitize_dispatch_skill_token(skill: &str) -> String {
    let mut out = String::with_capacity(skill.len());
    for ch in skill.trim().chars() {
        if ch.is_ascii_graphic() && ch != '`' {
            out.push(ch);
        }
    }
    out
}

pub fn build_short_dispatch_instruction(stage_label: &str) -> String {
    let tag = sanitize_dispatch_stage_tag(stage_label);
    format!(
        "Read .jjdr-flow/prompt-latest.md ({}) and follow it.",
        tag
    )
}

pub fn build_short_dispatch_instruction_with_doc(
    stage_label: &str,
    skill: Option<&str>,
    mode: FlowSkillChainMode,
    doc_filename: Option<&str>,
) -> String {
    let tag = sanitize_dispatch_stage_tag(stage_label);
    let clean_doc = doc_filename.map(str::trim).filter(|s| !s.is_empty());
    let clean_skill = skill
        .map(sanitize_dispatch_skill_token)
        .filter(|s| !s.is_empty());
    let Some(clean_skill) = clean_skill else {
        return match clean_doc {
            Some(doc) => format!(
                "Read .jjdr-flow/prompt-latest.md ({}) and save final output to .jjdr-flow/{}.",
                tag, doc
            ),
            None => build_short_dispatch_instruction(&tag),
        };
    };
    match (mode, clean_doc) {
        (FlowSkillChainMode::DirectSlash, Some(doc)) => format!(
            "{} Read .jjdr-flow/prompt-latest.md ({}) and save final output to .jjdr-flow/{}.",
            format_direct_slash_token(&clean_skill),
            tag,
            doc
        ),
        (FlowSkillChainMode::Prompt, Some(doc)) => format!(
            "Use skill {} - read .jjdr-flow/prompt-latest.md ({}) and save final output to .jjdr-flow/{}.",
            clean_skill, tag, doc
        ),
        (FlowSkillChainMode::DirectSlash, None) => format!(
            "{} Read .jjdr-flow/prompt-latest.md ({}) and follow it.",
            format_direct_slash_token(&clean_skill),
            tag
        ),
        (FlowSkillChainMode::Prompt, None) => format!(
            "Use skill {} - read .jjdr-flow/prompt-latest.md ({}) and follow it.",
            clean_skill, tag
        ),
    }
}

pub fn build_sync_stage_doc_dispatch_instruction(doc_filename: &str) -> String {
    format!(
        "Read .jjdr-flow/prompt-latest.md and save the plan/document you just produced in this session directly to .jjdr-flow/{} now (no need to re-analyze from scratch).",
        doc_filename.trim()
    )
}

pub fn build_short_dispatch_instruction_for_stage(
    stage_label: &str,
    skill: Option<&str>,
    mode: FlowSkillChainMode,
) -> String {
    build_short_dispatch_instruction_with_doc(stage_label, skill, mode, None)
}

/// Builds a distinct 1-line terminal dispatch instruction for every `FlowPromptKind`.
/// Revise/fix kinds (`SelfReviewFix`, `PlanRevise`, `CustomStageRevise`) and re-started
/// plans (`Plan` when `doc_revision > 0`) explicitly mark `.jjdr-flow/prompt-latest.md`
/// as UPDATED with a revision counter (`#revN`) and omit slash/skill prefixes so
/// same-session AI CLIs never mistake a fix/revise/restart turn for a duplicate of the
/// preceding read-only review/plan prompt.
pub fn build_dispatch_instruction_for_prompt_kind(
    kind: FlowPromptKind,
    stage_label: &str,
    skill: Option<&str>,
    mode: FlowSkillChainMode,
    doc_filename: Option<&str>,
    doc_revision: u32,
    has_feedback: bool,
) -> String {
    let clean_doc = doc_filename.map(str::trim).filter(|s| !s.is_empty());
    let next_rev = doc_revision.saturating_add(1);
    let tag = sanitize_dispatch_stage_tag(stage_label);
    match kind {
        FlowPromptKind::SyncStageDoc => {
            build_sync_stage_doc_dispatch_instruction(clean_doc.unwrap_or("01-plan.md"))
        }
        FlowPromptKind::SelfReviewFix => {
            if has_feedback {
                format!(
                    "NEW TASK (self_review_fix #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED with new user feedback. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as a duplicate of the earlier review), apply the requested fixes in source code, and update .jjdr-flow/02-self-review.md with ## Fixes Applied and updated ## Verdict:.",
                    next_rev
                )
            } else {
                format!(
                    "NEW TASK (self_review_fix #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as a duplicate of the earlier review), fix the reported Critical/Warning findings in source code, and update .jjdr-flow/02-self-review.md with ## Fixes Applied and updated ## Verdict:.",
                    next_rev
                )
            }
        }
        FlowPromptKind::PlanRevise => format!(
            "NEW TASK (plan_revise #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED with new user feedback. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as duplicate) and revise .jjdr-flow/01-plan.md accordingly.",
            next_rev
        ),
        FlowPromptKind::CustomStageRevise => match clean_doc {
            Some(doc) => format!(
                "NEW TASK ({}_revise #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED with new user feedback. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as duplicate) and update .jjdr-flow/{}.",
                tag, next_rev, doc
            ),
            None => format!(
                "NEW TASK ({}_revise #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED with new user feedback. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as duplicate) and apply the requested updates.",
                tag, next_rev
            ),
        },
        FlowPromptKind::PrDraft => {
            build_short_dispatch_instruction_with_doc("pr_draft", skill, mode, clean_doc)
        }
        FlowPromptKind::PrCreate => {
            build_short_dispatch_instruction_with_doc("pr_create", skill, mode, None)
        }
        FlowPromptKind::CodeReviewFix => {
            let clean_skill = skill
                .map(sanitize_dispatch_skill_token)
                .filter(|s| !s.is_empty());
            match (clean_skill, mode) {
                (Some(sk), FlowSkillChainMode::DirectSlash) => format!(
                    "{} NEW TASK (code_review_fix #rev{}): Re-read .jjdr-flow/prompt-latest.md now and address the PR review comments.",
                    format_direct_slash_token(&sk),
                    next_rev
                ),
                (Some(sk), FlowSkillChainMode::Prompt) => format!(
                    "NEW TASK (code_review_fix #rev{}): Use skill {} - re-read .jjdr-flow/prompt-latest.md now and address the PR review comments.",
                    next_rev, sk
                ),
                (None, _) => format!(
                    "NEW TASK (code_review_fix #rev{}): Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as duplicate) and address the PR review comments.",
                    next_rev
                ),
            }
        }
        FlowPromptKind::PrSummary => {
            build_short_dispatch_instruction_with_doc("cleanup_summary", skill, mode, clean_doc)
        }
        FlowPromptKind::Plan if doc_revision > 0 => format!(
            "NEW TASK (plan_restart #rev{}): .jjdr-flow/prompt-latest.md has been UPDATED with a revised goal. Re-read .jjdr-flow/prompt-latest.md now (do NOT skip as duplicate) and overwrite .jjdr-flow/{} with the updated plan.",
            next_rev,
            clean_doc.unwrap_or("01-plan.md")
        ),
        FlowPromptKind::Plan
        | FlowPromptKind::Build
        | FlowPromptKind::SelfReview
        | FlowPromptKind::CustomStage => {
            build_short_dispatch_instruction_with_doc(&tag, skill, mode, clean_doc)
        }
    }
}
