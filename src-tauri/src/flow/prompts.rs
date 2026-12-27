use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::flow::{FlowPresetId, FlowStageId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowPromptKind {
    Plan,
    PlanRevise,
    Build,
    SelfReview,
    SelfReviewFix,
    PrDraft,
    PrCreate,
    PrSummary,
}

#[derive(Debug, Clone, Default)]
pub struct PromptContext {
    pub goal: String,
    pub branch: String,
    pub default_branch: String,
    pub build_policy: Option<String>,
    pub verify_command: Option<String>,
    pub flow_context_docs: Vec<String>,
    pub plan_skill: Option<String>,
    pub review_skill: Option<String>,
    pub stage_skills: HashMap<String, String>,
    pub preset: FlowPresetId,
    pub feedback: Option<String>,
    pub is_draft_pr: bool,
}

impl PromptContext {
    /// Resolves a configured project skill for any stage, prioritizing generic `stage_skills`
    /// and falling back to legacy `plan_skill` / `review_skill` for 100% backward compatibility.
    pub fn resolve_stage_skill(&self, stage: FlowStageId) -> Option<&str> {
        if let Some(skill) = self
            .stage_skills
            .get(stage.label())
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(skill);
        }
        match stage {
            FlowStageId::Plan => self
                .plan_skill
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
            FlowStageId::SelfReview => self
                .review_skill
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty()),
            _ => None,
        }
    }
}

pub fn is_ci_only_build_policy(build_policy: Option<&str>) -> bool {
    build_policy.is_some_and(|s| s.trim().eq_ignore_ascii_case("ci_only"))
}

fn format_context_docs_block(docs: &[String]) -> String {
    let cleaned: Vec<&str> = docs
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if cleaned.is_empty() {
        return String::new();
    }
    let bullets = cleaned
        .iter()
        .map(|d| format!("- `{}`", d))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "\n## Required Project Context Docs\nRead these project guidelines/docs first if they exist in the repository:\n{}\n",
        bullets
    )
}

fn format_build_policy_block(build_policy: Option<&str>, verify_command: Option<&str>) -> String {
    if is_ci_only_build_policy(build_policy) {
        return "\n## Build & Verification Policy (CI-Dependent)\n\
CRITICAL: This repository relies on CI for full builds (local builds are very slow / ~1 hour). \
Do NOT run full local build commands unless explicitly requested by the user. \
Focus on careful code implementation, static inspection, and lightweight targeted checks only.\n"
            .to_string();
    }
    if let Some(cmd) = verify_command.map(str::trim).filter(|s| !s.is_empty()) {
        return format!(
            "\n## Verification Command\nWhen appropriate, you may verify your changes using: `{}`\n",
            cmd
        );
    }
    String::new()
}

fn format_skill_guidance(
    explicit_skill: Option<&str>,
    stage_kind: &str,
    artifact_path: &str,
) -> String {
    if let Some(skill) = explicit_skill.map(str::trim).filter(|s| !s.is_empty()) {
        return format!(
            "\n## Project Skill / Workflow (Configured)\n\
IMPORTANT: This repository has a configured {stage_kind} skill/workflow: `{skill}`.\n\
Invoke and follow `{skill}` (including its repository instructions, conventions, and template) first, \
AND ensure the final {stage_kind} artifact is written to `{artifact_path}` so JJDR can display and track it.\n",
            stage_kind = stage_kind,
            skill = skill,
            artifact_path = artifact_path
        );
    }
    format!(
        "\n## Project Skills & Conventions\n\
If this repository defines its own {stage_kind} skills, workflows, or rules (for example under `.agents/skills/`, `.claude/skills/`, `CLAUDE.md`, or `AGENTS.md`), \
follow those repository skills and conventions first, AND ensure the final {stage_kind} output is written to `{artifact_path}`.\n",
        stage_kind = stage_kind,
        artifact_path = artifact_path
    )
}

fn format_preset_guidance(preset: FlowPresetId, kind: FlowPromptKind) -> &'static str {
    match (preset, kind) {
        (FlowPresetId::Hotfix, FlowPromptKind::Plan) => {
            "\n## Flow Preset: Hotfix (Lightweight)\n\
Keep this plan ultra-concise: focus on exact root cause, minimal safe patch, and regression check. \
Avoid over-engineering or unrelated refactoring.\n"
        }
        (FlowPresetId::RefactorDocs, FlowPromptKind::Plan) => {
            "\n## Flow Preset: Refactor & Docs\n\
Focus on structural clarity, preserving external behavior and public APIs with zero regressions, \
and keeping documentation / APP_MAP synchronized.\n"
        }
        (FlowPresetId::RefactorDocs, FlowPromptKind::SelfReview) => {
            "\n## Flow Preset: Refactor & Docs Review Focus\n\
Verify zero unintended behavior changes, public interface compatibility, file-size limits, \
and documentation / APP_MAP accuracy.\n"
        }
        _ => "",
    }
}

pub fn build_short_dispatch_instruction(stage_label: &str) -> String {
    format!(
        "Read .jjdr-flow/prompt-latest.md ({}) and follow the instructions carefully.",
        stage_label
    )
}

pub fn build_stage_prompt(kind: FlowPromptKind, ctx: &PromptContext) -> String {
    let base_branch = if ctx.default_branch.trim().is_empty() {
        "main"
    } else {
        ctx.default_branch.trim()
    };
    let docs_block = format_context_docs_block(&ctx.flow_context_docs);
    let build_block = format_build_policy_block(
        ctx.build_policy.as_deref(),
        ctx.verify_command.as_deref(),
    );

    match kind {
        FlowPromptKind::Plan => {
            let skill_block = format_skill_guidance(
                ctx.resolve_stage_skill(FlowStageId::Plan),
                "planning",
                ".jjdr-flow/01-plan.md",
            );
            let preset_block = format_preset_guidance(ctx.preset, FlowPromptKind::Plan);
            format!(
                "# JJDR Flow — Plan\n\n\
You are in the **Plan** stage for branch `{branch}`.\n\n\
## Goal\n{goal}\n\
{docs_block}{build_block}{skill_block}{preset_block}\n\
## Instructions\n\
1. **DO NOT edit application source code yet.** Analyze the codebase read-only first.\n\
2. If critical requirements are ambiguous and block a sound plan, ask concise clarifying questions BEFORE creating `.jjdr-flow/01-plan.md`.\n\
3. Otherwise, write a clear, practical implementation plan to `.jjdr-flow/01-plan.md` (match the language of the Goal above) with these sections:\n\
   - `# Plan: <concise title>`\n\
   - `## Goal`\n\
   - `## Scope & Target Files`\n\
   - `## Implementation Steps` (numbered checklist)\n\
   - `## Verification Strategy`\n\
   - `## Risks & Edge Cases`\n\
4. After writing `.jjdr-flow/01-plan.md`, stop and summarize the plan concisely for human approval.\n",
                branch = ctx.branch,
                goal = ctx.goal.trim(),
                docs_block = docs_block,
                build_block = build_block,
                skill_block = skill_block,
                preset_block = preset_block
            )
        }

        FlowPromptKind::PlanRevise => format!(
            "# JJDR Flow — Revise Plan\n\n\
Read `.jjdr-flow/01-plan.md` and revise it based on the user's feedback below.\n\n\
## User Feedback\n{feedback}\n\n\
## Instructions\n\
1. **DO NOT edit application source code yet.**\n\
2. Update `.jjdr-flow/01-plan.md` cleanly to address the feedback.\n\
3. Summarize what changed in the revised plan and stop for approval.\n",
            feedback = ctx
                .feedback
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Refine and tighten the plan.")
        ),

        FlowPromptKind::Build => format!(
            "# JJDR Flow — Build\n\n\
The plan in `.jjdr-flow/01-plan.md` has been **approved**. Now implement it on branch `{branch}`.\n\
{docs_block}{build_block}\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md` thoroughly and follow the approved scope and steps.\n\
2. Keep changes clean, well-structured, and free of regressions.\n\
3. When implementation is complete, summarize modified files, key behavior, and any remaining checks.\n",
            branch = ctx.branch,
            docs_block = docs_block,
            build_block = build_block
        ),

        FlowPromptKind::SelfReview => {
            let skill_block = format_skill_guidance(
                ctx.resolve_stage_skill(FlowStageId::SelfReview),
                "self-review",
                ".jjdr-flow/02-self-review.md",
            );
            let preset_block = format_preset_guidance(ctx.preset, FlowPromptKind::SelfReview);
            format!(
                "# JJDR Flow — Self-Review\n\n\
Perform a strict, objective self-review of branch `{branch}` against `{base_branch}` before opening a PR.\n\
{docs_block}{build_block}{skill_block}{preset_block}\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md` (if it exists) and inspect `git diff {base_branch}...HEAD` plus any uncommitted changes (`git diff` / `git status`).\n\
2. Check for:\n\
   - **Plan vs Diff Drift**: missing plan items or unintended changes outside scope\n\
   - **Bugs & Edge Cases**: null/empty handling, race conditions, error paths\n\
   - **Performance & Regressions**: unnecessary allocations, re-renders, blocking I/O, breaking existing behavior\n\
3. Write the review report to `.jjdr-flow/02-self-review.md` (match the language of the plan/goal) starting with:\n\
   - `## Verdict: CLEAN` (if ready for PR) OR `## Verdict: NEEDS_FIX` (if issues should be fixed first)\n\
   - `## Plan vs Diff Check`\n\
   - `## Findings` (categorized as Critical / Warning / Nit with `file:line` references)\n\
4. **Do NOT modify application code during this review step.** Stop after writing `.jjdr-flow/02-self-review.md`.\n",
                branch = ctx.branch,
                base_branch = base_branch,
                docs_block = docs_block,
                build_block = build_block,
                skill_block = skill_block,
                preset_block = preset_block
            )
        }

        FlowPromptKind::SelfReviewFix => format!(
            "# JJDR Flow — Apply Self-Review Fixes\n\n\
Read `.jjdr-flow/02-self-review.md` and fix the reported Critical and Warning findings.\n\
{feedback_block}{build_block}\n\
## Instructions\n\
1. Address each actionable finding carefully without introducing regressions.\n\
2. Update `.jjdr-flow/02-self-review.md`: add a `## Fixes Applied` section noting what was fixed AND update the top verdict line to `## Verdict: CLEAN` once all Critical/Warning issues are resolved.\n\
3. Summarize the fixes cleanly when done.\n",
            feedback_block = ctx
                .feedback
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|f| format!("\n## Additional User Notes\n{}\n", f))
                .unwrap_or_default(),
            build_block = build_block
        ),

        FlowPromptKind::PrDraft => format!(
            "# JJDR Flow — Prepare PR Draft\n\n\
Prepare a clean, reviewer-friendly GitHub Pull Request draft for branch `{branch}` (base `{base_branch}`).\n\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md` (if present), `.jjdr-flow/02-self-review.md` (if present), and inspect `git diff --stat {base_branch}...HEAD` (plus uncommitted changes if any).\n\
2. Write `.jjdr-flow/03-pr-draft.md` using this exact structure:\n\
   - Line 1: `# <concise PR title>`\n\
   - Blank line, followed by PR body sections (`## Summary`, `## Changes`, `## Verification / CI Notes`).\n\
3. **Do NOT run `gh pr create` yet** — stop after writing `.jjdr-flow/03-pr-draft.md` so the user can review and confirm.\n",
            branch = ctx.branch,
            base_branch = base_branch
        ),

        FlowPromptKind::PrCreate => {
            let draft_flag = if ctx.is_draft_pr { " --draft" } else { "" };
            format!(
                "# JJDR Flow — Create Pull Request\n\n\
Create a clean, reviewer-friendly GitHub Pull Request for branch `{branch}` against `{base_branch}`.\n\n\
## Instructions\n\
1. Check `git status`. If there are uncommitted implementation changes (ignoring `.jjdr-flow/`), stage and commit them with a clear commit message, then push `{branch}` to origin.\n\
2. Check if `.jjdr-flow/03-pr-draft.md` already exists and is non-empty:\n\
   - If it exists: use its first `# ...` heading line (stripped of `# `) as `--title` and the remaining content as `--body`.\n\
   - If it does not exist yet: read `.jjdr-flow/01-plan.md` / `.jjdr-flow/02-self-review.md` (if present) and `git diff --stat {base_branch}...HEAD`, write a concise title and summary (`## Summary`, `## Changes`, `## Verification / CI Notes`) to `.jjdr-flow/03-pr-draft.md`, and use them.\n\
3. Create the PR against `{base_branch}` using `gh pr create --base {base_branch}{draft_flag} --title \"...\" --body \"...\"`.\n\
4. Print the created PR URL clearly when done.\n",
                branch = ctx.branch,
                base_branch = base_branch,
                draft_flag = draft_flag
            )
        }

        FlowPromptKind::PrSummary => format!(
            "# JJDR Flow — Generate PR Retrospective Summary\n\n\
Write a concise, useful PR retrospective summary for branch `{branch}` (base `{base_branch}`) to `.jjdr-flow/05-summary.md`.\n\n\
## Goal\n{goal}\n\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md`, `.jjdr-flow/02-self-review.md`, `.jjdr-flow/03-pr-draft.md`, and `.jjdr-flow/04-pr-log.md` (if present), plus inspect `git diff --stat {base_branch}...HEAD`.\n\
2. Write `.jjdr-flow/05-summary.md` with clear, concise sections:\n\
   - `## Key Changes` (what actually shipped)\n\
   - `## Review Improvements` (key feedback addressed during self-review and code review)\n\
   - `## Follow-ups & Notes` (known trade-offs, operational notes, or future work)\n\
3. Do NOT modify source code files — only write `.jjdr-flow/05-summary.md`.\n",
            branch = ctx.branch,
            base_branch = base_branch,
            goal = ctx.goal
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ci_only_policy_injects_no_local_build_guardrail_and_hides_verify_cmd() {
        let ctx = PromptContext {
            goal: "Fix race condition".into(),
            branch: "fix/race".into(),
            default_branch: "main".into(),
            build_policy: Some("ci_only".into()),
            verify_command: Some("make all".into()),
            flow_context_docs: vec!["important/performance_guidelines.md".into()],
            plan_skill: None,
            review_skill: None,
            preset: FlowPresetId::Full,
            feedback: None,
            is_draft_pr: false,
            ..Default::default()
        };
        let prompt = build_stage_prompt(FlowPromptKind::Build, &ctx);
        assert!(prompt.contains("CI for full builds"));
        assert!(prompt.contains("Do NOT run full local build commands"));
        assert!(!prompt.contains("make all"));
        assert!(prompt.contains("important/performance_guidelines.md"));
    }

    #[test]
    fn local_policy_includes_verify_command_and_draft_pr_flag() {
        let ctx = PromptContext {
            goal: "Add search".into(),
            branch: "feat/search".into(),
            default_branch: "main".into(),
            build_policy: Some("local".into()),
            verify_command: Some("npm test".into()),
            flow_context_docs: vec![],
            plan_skill: None,
            review_skill: None,
            preset: FlowPresetId::Full,
            feedback: None,
            is_draft_pr: true,
            ..Default::default()
        };
        let build_p = build_stage_prompt(FlowPromptKind::Build, &ctx);
        assert!(build_p.contains("npm test"));
        assert!(!build_p.contains("Do NOT run full local build"));

        let pr_p = build_stage_prompt(FlowPromptKind::PrCreate, &ctx);
        assert!(pr_p.contains("--draft"));
    }

    #[test]
    fn plan_and_review_prompts_respect_repo_skills_by_default() {
        let ctx = PromptContext {
            goal: "Refactor scheduler".into(),
            branch: "feat/sched".into(),
            default_branch: "main".into(),
            ..Default::default()
        };
        let plan_p = build_stage_prompt(FlowPromptKind::Plan, &ctx);
        assert!(plan_p.contains("Project Skills & Conventions"));
        assert!(plan_p.contains(".agents/skills/"));
        assert!(plan_p.contains(".jjdr-flow/01-plan.md"));

        let rev_p = build_stage_prompt(FlowPromptKind::SelfReview, &ctx);
        assert!(rev_p.contains("Project Skills & Conventions"));
        assert!(rev_p.contains(".jjdr-flow/02-self-review.md"));
    }

    #[test]
    fn explicit_plan_and_review_skills_are_injected_with_artifact_path() {
        let ctx = PromptContext {
            goal: "Add OAuth".into(),
            branch: "feat/oauth".into(),
            default_branch: "main".into(),
            plan_skill: Some("/company-plan".into()),
            review_skill: Some("/final-check".into()),
            ..Default::default()
        };
        let plan_p = build_stage_prompt(FlowPromptKind::Plan, &ctx);
        assert!(plan_p.contains("Project Skill / Workflow (Configured)"));
        assert!(plan_p.contains("`/company-plan`"));
        assert!(plan_p.contains(".jjdr-flow/01-plan.md"));

        let rev_p = build_stage_prompt(FlowPromptKind::SelfReview, &ctx);
        assert!(rev_p.contains("Project Skill / Workflow (Configured)"));
        assert!(rev_p.contains("`/final-check`"));
        assert!(rev_p.contains(".jjdr-flow/02-self-review.md"));
    }
}
