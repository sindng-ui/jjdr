use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::flow::custom::{
    default_custom_doc_filename, CustomStageMode, FlowCustomStageSpec, FlowSkillChainMode,
};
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
    CodeReviewFix,
    PrSummary,
    CustomStage,
    CustomStageRevise,
    SyncStageDoc,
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
    pub skill_chain_mode: FlowSkillChainMode,
    pub custom_stage: Option<FlowCustomStageSpec>,
    pub available_prior_docs: Vec<String>,
    pub preset: FlowPresetId,
    pub feedback: Option<String>,
    pub is_draft_pr: bool,
    pub target_doc_filename: Option<String>,
    pub target_stage_label: Option<String>,
    pub target_allow_code_edits: bool,
    pub pr_number: Option<u64>,
    pub pr_url: Option<String>,
    pub review_round: u32,
    pub reviewers: Vec<String>,
    pub comment_fix_template: Option<String>,
    pub autopilot: bool,
}

impl PromptContext {
    /// Resolves a configured project skill for any stage (built-in or custom),
    /// prioritizing generic `stage_skills`, then custom stage spec `skill`,
    /// and falling back to legacy `plan_skill` / `review_skill` for 100% compatibility.
    pub fn resolve_stage_skill(&self, stage: &FlowStageId) -> Option<&str> {
        if let Some(skill) = self
            .stage_skills
            .get(stage.as_str())
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(skill);
        }
        if let FlowStageId::Custom(ref cid) = stage {
            if let Some(spec) = self.custom_stage.as_ref().filter(|s| s.id == *cid) {
                if let Some(skill) = spec
                    .skill
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return Some(skill);
                }
            }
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

fn format_prior_docs_block(docs: &[String], exclude_doc: Option<&str>) -> String {
    let cleaned: Vec<&str> = docs
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && Some(*s) != exclude_doc)
        .collect();
    if cleaned.is_empty() {
        return String::new();
    }
    let bullets = cleaned
        .iter()
        .map(|d| format!("- `.jjdr-flow/{}`", d))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "\n## Prior Flow Artifacts\nRead any relevant completed stage documents before starting:\n{}\n",
        bullets
    )
}

fn format_mandatory_artifact_block(artifact_path: &str) -> String {
    format!(
        "**MANDATORY ARTIFACT RULE**: `.jjdr-flow/` is already created, writable, and git-excluded via `.git/info/exclude` (writing `{path}` does NOT violate the no-source-code-edits rule). Printing the output only in terminal chat or saving only to CLI-internal plan paths (e.g. `~/.claude/plans/`) or `docs/` is NOT sufficient — JJDR's left pane reads ONLY `{path}`. Before ending your turn, you MUST write the complete Markdown document to `{path}` and verify the file exists and is non-empty.",
        path = artifact_path
    )
}

fn format_skill_first_block(
    skill: &str,
    stage_title: &str,
    artifact_path: Option<&str>,
    allow_code_edits: bool,
    extra_requirements: &str,
) -> String {
    let edit_rule = if allow_code_edits {
        "You may modify application source code as required by this stage's skill."
    } else {
        "**DO NOT edit application source code during this stage.** Perform analysis and write only the stage artifact."
    };
    let artifact_rule = match artifact_path {
        Some(path) => format!(
            "- **JJDR Artifact Mirror**: Follow `{skill}`'s own template, sections, and repository conventions, AND write/mirror the final output to `{path}` so JJDR can display it for human review.\n- {mandatory}",
            skill = skill,
            path = path,
            mandatory = format_mandatory_artifact_block(path),
        ),
        None => "- When finished, summarize the key results clearly in the terminal for human review.".to_string(),
    };
    let extra = if extra_requirements.trim().is_empty() {
        String::new()
    } else {
        format!("\n{}", extra_requirements.trim())
    };
    format!(
        "\n## Project Skill / Workflow (Configured)\n\
IMPORTANT: This project has a configured skill/workflow for **{stage_title}**: `{skill}`.\n\
1. **Skill-First Execution**: Load and follow `{skill}` first (check `.agents/skills/`, `.claude/skills/`, `.claude/commands/`, `.codex/skills/`, `.gemini/skills/`, `.cursor/skills/`, or invoke the CLI's native skill tool/command) and follow its rules, templates, and checks faithfully.\n\
2. **Stage Boundary Guard**: Execute **ONLY** this stage (`{stage_title}` / `{skill}`) and **STOP here for human review & approval in JJDR**. Do NOT auto-chain or proceed into subsequent stages/skills until JJDR explicitly triggers the next stage.\n\
3. **Scope & Code Rule**: {edit_rule}\n\
4. {artifact_rule}{extra}\n",
        stage_title = stage_title,
        skill = skill,
        edit_rule = edit_rule,
        artifact_rule = artifact_rule,
        extra = extra
    )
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

pub use crate::flow::prompts_dispatch::{
    build_dispatch_instruction_for_prompt_kind, build_short_dispatch_instruction,
    build_short_dispatch_instruction_for_stage, build_short_dispatch_instruction_with_doc,
    build_sync_stage_doc_dispatch_instruction, format_direct_slash_token,
};

pub fn build_stage_prompt(kind: FlowPromptKind, ctx: &PromptContext) -> String {
    let body = build_stage_prompt_inner(kind, ctx);
    let ap = crate::flow::prompts_autopilot::format_autopilot_guidance(ctx.autopilot, kind, ctx.target_doc_filename.as_deref());
    if ap.is_empty() { body } else { format!("{}{}", body, ap) }
}

fn build_stage_prompt_inner(kind: FlowPromptKind, ctx: &PromptContext) -> String {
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
            let preset_block = format_preset_guidance(ctx.preset, FlowPromptKind::Plan);
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::Plan) {
                let skill_block = format_skill_first_block(
                    skill,
                    "Plan",
                    Some(".jjdr-flow/01-plan.md"),
                    false,
                    "- If critical requirements are ambiguous, ask concise clarifying questions BEFORE creating `.jjdr-flow/01-plan.md`.\n\
- Match the language of the Goal above when writing `.jjdr-flow/01-plan.md`.",
                );
                return format!(
                    "# JJDR Flow — Plan\n\n\
You are in the **Plan** stage for branch `{branch}` (base `{base_branch}`).\n\n\
## Goal\n{goal}\n\
{docs_block}{build_block}{skill_block}{preset_block}",
                    branch = ctx.branch,
                    base_branch = base_branch,
                    goal = ctx.goal.trim(),
                    docs_block = docs_block,
                    build_block = build_block,
                    skill_block = skill_block,
                    preset_block = preset_block
                );
            }
            let skill_block = format_skill_guidance(None, "planning", ".jjdr-flow/01-plan.md");
            let artifact_rule = format_mandatory_artifact_block(".jjdr-flow/01-plan.md");
            format!(
                "# JJDR Flow — Plan\n\n\
You are in the **Plan** stage for branch `{branch}`.\n\n\
## Goal\n{goal}\n\
{docs_block}{build_block}{skill_block}{preset_block}\n\
## Instructions\n\
1. **DO NOT edit application source code yet.** Analyze the codebase first, and write ONLY `.jjdr-flow/01-plan.md`.\n\
2. If critical requirements are ambiguous and block a sound plan, ask concise clarifying questions BEFORE creating `.jjdr-flow/01-plan.md`.\n\
3. Otherwise, write a clear, practical implementation plan to `.jjdr-flow/01-plan.md` (match the language of the Goal above) with these sections:\n\
   - `# Plan: <concise title>`\n\
   - `## Goal`\n\
   - `## Scope & Target Files`\n\
   - `## Implementation Steps` (numbered checklist)\n\
   - `## Verification Strategy`\n\
   - `## Risks & Edge Cases`\n\
4. {artifact_rule}\n\
5. After verifying `.jjdr-flow/01-plan.md` is written and non-empty, stop and summarize the plan concisely for human approval.\n",
                branch = ctx.branch,
                goal = ctx.goal.trim(),
                docs_block = docs_block,
                build_block = build_block,
                skill_block = skill_block,
                preset_block = preset_block,
                artifact_rule = artifact_rule,
            )
        }

        FlowPromptKind::PlanRevise => {
            let skill_note = ctx
                .resolve_stage_skill(&FlowStageId::Plan)
                .map(|s| {
                    format!(
                        "\n## Project Skill / Workflow (Configured)\nStay consistent with configured Plan skill `{}` and stop after updating `.jjdr-flow/01-plan.md`.\n",
                        s
                    )
                })
                .unwrap_or_default();
            format!(
                "# JJDR Flow — Revise Plan\n\n\
Read `.jjdr-flow/01-plan.md` and revise it based on the user's feedback below.\n\
{skill_note}\n\
## User Feedback\n{feedback}\n\n\
## Instructions\n\
1. **DO NOT edit application source code yet.**\n\
2. Update `.jjdr-flow/01-plan.md` cleanly to address the feedback.\n\
3. Summarize what changed in the revised plan and stop for approval.\n",
                skill_note = skill_note,
                feedback = ctx
                    .feedback
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Refine and tighten the plan.")
            )
        }

        FlowPromptKind::Build => {
            let prior_block = format_prior_docs_block(&ctx.available_prior_docs, Some("01-plan.md"));
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::Build) {
                let skill_block = format_skill_first_block(
                    skill,
                    "Build",
                    None,
                    true,
                    "- Read `.jjdr-flow/01-plan.md` (and any approved prior stage documents) and follow the approved scope.\n\
- If clarification or user decision is required before finishing, ask clearly and stop without claiming implementation is complete.",
                );
                return format!(
                    "# JJDR Flow — Build\n\n\
The plan in `.jjdr-flow/01-plan.md` has been **approved**. Implement it on branch `{branch}` (base `{base_branch}`).\n\
{prior_block}{docs_block}{build_block}{skill_block}",
                    branch = ctx.branch,
                    base_branch = base_branch,
                    prior_block = prior_block,
                    docs_block = docs_block,
                    build_block = build_block,
                    skill_block = skill_block
                );
            }
            format!(
                "# JJDR Flow — Build\n\n\
The plan in `.jjdr-flow/01-plan.md` has been **approved**. Now implement it on branch `{branch}`.\n\
{prior_block}{docs_block}{build_block}\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md` thoroughly and follow the approved scope and steps.\n\
2. Keep changes clean, well-structured, and free of regressions.\n\
3. If clarification or user decision is required before finishing, ask clearly and stop without claiming implementation is complete.\n\
4. When implementation is complete, summarize modified files, key behavior, and any remaining checks.\n",
                branch = ctx.branch,
                prior_block = prior_block,
                docs_block = docs_block,
                build_block = build_block
            )
        }

        FlowPromptKind::SelfReview => {
            let preset_block = format_preset_guidance(ctx.preset, FlowPromptKind::SelfReview);
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::SelfReview) {
                let skill_block = format_skill_first_block(
                    skill,
                    "Self-Review",
                    Some(".jjdr-flow/02-self-review.md"),
                    false,
                    "- Inspect `git diff {base}...HEAD` plus any uncommitted changes (`git diff` / `git status`) and `.jjdr-flow/01-plan.md` (if present).\n\
- Start `.jjdr-flow/02-self-review.md` with `## Verdict: CLEAN` (if ready) or `## Verdict: NEEDS_FIX` (if actionable issues remain) so JJDR can detect the review verdict."
                        .replace("{base}", base_branch)
                        .as_str(),
                );
                return format!(
                    "# JJDR Flow — Self-Review\n\n\
Perform a strict self-review of branch `{branch}` against `{base_branch}`.\n\
{docs_block}{build_block}{skill_block}{preset_block}",
                    branch = ctx.branch,
                    base_branch = base_branch,
                    docs_block = docs_block,
                    build_block = build_block,
                    skill_block = skill_block,
                    preset_block = preset_block
                );
            }
            let skill_block =
                format_skill_guidance(None, "self-review", ".jjdr-flow/02-self-review.md");
            let artifact_rule = format_mandatory_artifact_block(".jjdr-flow/02-self-review.md");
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
4. {artifact_rule}\n\
5. **Do NOT modify application code during this review step.** Stop after verifying `.jjdr-flow/02-self-review.md` is written.\n",
                branch = ctx.branch,
                base_branch = base_branch,
                docs_block = docs_block,
                build_block = build_block,
                skill_block = skill_block,
                preset_block = preset_block,
                artifact_rule = artifact_rule,
            )
        }

        FlowPromptKind::SelfReviewFix => {
            let skill_note = ctx
                .resolve_stage_skill(&FlowStageId::SelfReview)
                .or_else(|| ctx.resolve_stage_skill(&FlowStageId::Build))
                .map(|s| {
                    format!(
                        "\n## Project Skill / Workflow (Configured)\nRespect project skill `{}` conventions while applying fixes, and stop after updating `.jjdr-flow/02-self-review.md`.\n",
                        s
                    )
                })
                .unwrap_or_default();
            format!(
                "# JJDR Flow — Apply Self-Review Fixes\n\n\
Read `.jjdr-flow/02-self-review.md` and fix the reported Critical and Warning findings.\n\
**Code edits ARE now permitted** — unlike the read-only self-review step, actively modify application source code to resolve actionable Critical and Warning issues.\n\
{skill_note}{feedback_block}{build_block}\n\
## Instructions\n\
1. Address each actionable code-level Critical and Warning finding carefully without introducing regressions.\n\
2. If any warning is blocked purely by local environment constraints (for example missing `node_modules` or `ci_only` build policy), do NOT stall or loop trying to run it — fix all code-level findings and record the environment note clearly under `## Fixes Applied`.\n\
3. **You MUST update `.jjdr-flow/02-self-review.md`** before ending your turn: add a `## Fixes Applied` section noting what was fixed (and any environment-only notes) AND update the verdict line to `## Verdict: CLEAN` once code-level Critical/Warning issues are resolved (or explain any remaining code blockers).\n\
4. Summarize the fixes cleanly when done.\n",
                skill_note = skill_note,
                feedback_block = ctx
                    .feedback
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|f| format!("\n## Additional User Notes\n{}\n", f))
                    .unwrap_or_default(),
                build_block = build_block
            )
        }

        FlowPromptKind::PrDraft => {
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::Pr) {
                let skill_block = format_skill_first_block(
                    skill,
                    "PR Draft",
                    Some(".jjdr-flow/03-pr-draft.md"),
                    false,
                    "- Format line 1 of `.jjdr-flow/03-pr-draft.md` as `# <concise PR title>` followed by the PR body.\n\
- **Do NOT run `gh pr create` yet** — stop after writing `.jjdr-flow/03-pr-draft.md`.",
                );
                return format!(
                    "# JJDR Flow — Prepare PR Draft\n\n\
Prepare a Pull Request draft for branch `{branch}` against `{base_branch}`.\n\
{docs_block}{skill_block}",
                    branch = ctx.branch,
                    base_branch = base_branch,
                    docs_block = docs_block,
                    skill_block = skill_block
                );
            }
            let artifact_rule = format_mandatory_artifact_block(".jjdr-flow/03-pr-draft.md");
            format!(
                "# JJDR Flow — Prepare PR Draft\n\n\
Prepare a clean, reviewer-friendly GitHub Pull Request draft for branch `{branch}` (base `{base_branch}`).\n\n\
## Instructions\n\
1. Read `.jjdr-flow/01-plan.md` (if present), `.jjdr-flow/02-self-review.md` (if present), and inspect `git diff --stat {base_branch}...HEAD` (plus uncommitted changes if any).\n\
2. Write `.jjdr-flow/03-pr-draft.md` using this exact structure:\n\
   - Line 1: `# <concise PR title>`\n\
   - Blank line, followed by PR body sections (`## Summary`, `## Changes`, `## Verification / CI Notes`).\n\
3. {artifact_rule}\n\
4. **Do NOT run `gh pr create` yet** — stop after verifying `.jjdr-flow/03-pr-draft.md` is written so the user can review and confirm.\n",
                branch = ctx.branch,
                base_branch = base_branch,
                artifact_rule = artifact_rule,
            )
        }

        FlowPromptKind::PrCreate => {
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::Pr) {
                let extra = format!(
                    "- Ensure branch `{branch}` changes (excluding `.jjdr-flow/`) are committed and pushed, then create a normal (Ready for Review) Pull Request against `{base_branch}` (use `.jjdr-flow/03-pr-draft.md` if it already exists).\n\
- **CRITICAL**: Create a normal (Ready for Review) Pull Request — do NOT pass `--draft` or `-d` even if a repository skill or template defaults to draft.\n\
- Print the created PR URL clearly when done so JJDR can detect and advance to Code Review.",
                    branch = ctx.branch,
                    base_branch = base_branch,
                );
                let skill_block =
                    format_skill_first_block(skill, "Create Pull Request", None, true, &extra);
                return format!(
                    "# JJDR Flow — Create Pull Request\n\n\
Create a normal (Ready for Review) GitHub Pull Request for branch `{branch}` against `{base_branch}`.\n\
{docs_block}{skill_block}",
                    branch = ctx.branch,
                    base_branch = base_branch,
                    docs_block = docs_block,
                    skill_block = skill_block
                );
            }
            format!(
                "# JJDR Flow — Create Pull Request\n\n\
Create a clean, reviewer-friendly normal (Ready for Review) GitHub Pull Request for branch `{branch}` against `{base_branch}`.\n\n\
## Instructions\n\
1. Check `git status`. If there are uncommitted implementation changes (ignoring `.jjdr-flow/`), stage and commit them with a clear commit message, then push `{branch}` to origin.\n\
2. Check if `.jjdr-flow/03-pr-draft.md` already exists and is non-empty:\n\
   - If it exists: use its first `# ...` heading line (stripped of `# `) as `--title` and the remaining content as `--body`.\n\
   - If it does not exist yet: read `.jjdr-flow/01-plan.md` / `.jjdr-flow/02-self-review.md` (if present) and `git diff --stat {base_branch}...HEAD`, write a concise title and summary (`## Summary`, `## Changes`, `## Verification / CI Notes`) to `.jjdr-flow/03-pr-draft.md`, and use them.\n\
3. Create a normal (Ready for Review) PR against `{base_branch}` using `gh pr create --base {base_branch} --title \"...\" --body \"...\"`. **CRITICAL**: Do NOT pass `--draft` or `-d`.\n\
4. Print the created PR URL clearly when done.\n",
                branch = ctx.branch,
                base_branch = base_branch,
            )
        }

        FlowPromptKind::CodeReviewFix => {
            let pr_label = match (ctx.pr_number, ctx.pr_url.as_deref()) {
                (Some(n), Some(u)) if !u.trim().is_empty() => format!("PR #{} ({})", n, u.trim()),
                (Some(n), _) => format!("PR #{}", n),
                _ => format!("the Pull Request for branch `{}`", ctx.branch),
            };
            let clean_reviewers: Vec<String> = ctx
                .reviewers
                .iter()
                .map(|r| r.trim().trim_start_matches('@').to_string())
                .filter(|r| !r.is_empty())
                .collect();
            let reviewer_line = if clean_reviewers.is_empty() {
                "PR reviewers".to_string()
            } else {
                clean_reviewers
                    .iter()
                    .map(|r| format!("@{}", r))
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            let round_num = ctx.review_round.max(1);
            let feedback_block = ctx
                .feedback
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|f| format!("\n## Additional User Instructions\n{}\n", f))
                .unwrap_or_default();
            let pr_inspect_hint = ctx
                .pr_number
                .map(|n| format!("`gh pr view {} --comments` and review threads via `gh api`", n))
                .unwrap_or_else(|| "`gh pr view --comments`".to_string());

            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::CodeReview) {
                let extra = format!(
                    "- Target: {pr_label} · Branch `{branch}` (base `{base_branch}`) · Review Round R{round_num} · Reviewers: {reviewer_line}.\n\
- Fetch and review all unresolved review comments using {pr_inspect_hint}.\n\
- Apply clean code fixes without regressions, commit, and push to `{branch}` so reviewers can run the next re-review round.\n\
- **STOP after pushing the fixes** — do NOT merge the PR or advance to Cleanup.",
                    pr_label = pr_label,
                    branch = ctx.branch,
                    base_branch = base_branch,
                    round_num = round_num,
                    reviewer_line = reviewer_line,
                    pr_inspect_hint = pr_inspect_hint,
                );
                let skill_block = format_skill_first_block(
                    skill,
                    "Code Review Fix (Address PR Feedback)",
                    None,
                    true,
                    &extra,
                );
                return format!(
                    "# JJDR Flow — Address PR Code Review Feedback (Round R{round_num})\n\n\
Address the code review comments on {pr_label} for branch `{branch}` (base `{base_branch}`).\n\
Reviewers: {reviewer_line}\n\
{feedback_block}{docs_block}{build_block}{skill_block}",
                    round_num = round_num,
                    pr_label = pr_label,
                    branch = ctx.branch,
                    base_branch = base_branch,
                    reviewer_line = reviewer_line,
                    feedback_block = feedback_block,
                    docs_block = docs_block,
                    build_block = build_block,
                    skill_block = skill_block,
                );
            }

            let custom_template_block = ctx
                .comment_fix_template
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|tpl| {
                    let rendered = tpl
                        .replace("{{pr_number}}", &ctx.pr_number.map(|n| n.to_string()).unwrap_or_default())
                        .replace("{{pr_url}}", ctx.pr_url.as_deref().unwrap_or(""))
                        .replace("@{{reviewer}}", &reviewer_line)
                        .replace("{{reviewer}}", &clean_reviewers.join(", "))
                        .replace("{{head_branch}}", &ctx.branch)
                        .replace("{{base_branch}}", base_branch);
                    format!("\n## Team Comment-Fix Guidance\n{}\n", rendered)
                })
                .unwrap_or_default();

            format!(
                "# JJDR Flow — Address PR Code Review Feedback (Round R{round_num})\n\n\
Address the code review comments on {pr_label} for branch `{branch}` (base `{base_branch}`).\n\
Reviewers: {reviewer_line}\n\
{custom_template_block}{feedback_block}{docs_block}{build_block}\n\
## Instructions\n\
1. Inspect all unresolved GitHub PR review comments and review threads using {pr_inspect_hint}.\n\
2. Carefully verify each comment against the actual code and apply clean fixes without introducing regressions.\n\
3. Stage, commit (excluding `.jjdr-flow/`), and push your fixes to `{branch}` so reviewers can run the next re-review round.\n\
4. Summarize what was fixed (and any comment intentionally declined with rationale), then **STOP** here — do NOT merge the PR.\n",
                round_num = round_num,
                pr_label = pr_label,
                branch = ctx.branch,
                base_branch = base_branch,
                reviewer_line = reviewer_line,
                custom_template_block = custom_template_block,
                feedback_block = feedback_block,
                docs_block = docs_block,
                build_block = build_block,
                pr_inspect_hint = pr_inspect_hint,
            )
        }

        FlowPromptKind::PrSummary => {
            if let Some(skill) = ctx.resolve_stage_skill(&FlowStageId::Cleanup) {
                let skill_block = format_skill_first_block(
                    skill,
                    "PR Retrospective Summary",
                    Some(".jjdr-flow/05-summary.md"),
                    false,
                    "- Summarize the shipped work on branch `{branch}` against `{base_branch}` into `.jjdr-flow/05-summary.md`."
                        .replace("{branch}", &ctx.branch)
                        .replace("{base_branch}", base_branch)
                        .as_str(),
                );
                return format!(
                    "# JJDR Flow — Generate PR Retrospective Summary\n\n\
## Goal\n{goal}\n\
{docs_block}{skill_block}",
                    goal = ctx.goal.trim(),
                    docs_block = docs_block,
                    skill_block = skill_block
                );
            }
            format!(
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
            )
        }

        FlowPromptKind::CustomStage => {
            let spec = ctx.custom_stage.as_ref();
            let stage_id = spec
                .map(|s| FlowStageId::Custom(s.id.clone()))
                .unwrap_or_else(|| FlowStageId::Custom("c_stage".into()));
            let stage_label = spec
                .map(|s| s.label.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Custom Stage");
            let mode = spec.map(|s| s.mode).unwrap_or(CustomStageMode::DocGate);
            let allow_edits = spec
                .map(|s| s.allow_code_edits)
                .unwrap_or(mode == CustomStageMode::ActionGate);
            let doc_filename = if mode == CustomStageMode::DocGate {
                Some(
                    spec.and_then(|s| s.doc_file.clone())
                        .unwrap_or_else(|| default_custom_doc_filename(stage_id.as_str())),
                )
            } else {
                None
            };
            let artifact_rel = doc_filename.as_deref().map(|f| format!(".jjdr-flow/{}", f));
            let prior_block =
                format_prior_docs_block(&ctx.available_prior_docs, doc_filename.as_deref());
            let hint_block = spec
                .and_then(|s| s.prompt_hint.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|h| format!("\n## Stage Guidance\n{}\n", h))
                .unwrap_or_default();

            if let Some(skill) = ctx.resolve_stage_skill(&stage_id) {
                let skill_block = format_skill_first_block(
                    skill,
                    stage_label,
                    artifact_rel.as_deref(),
                    allow_edits,
                    "",
                );
                return format!(
                    "# JJDR Flow — {stage_label}\n\n\
You are in the **{stage_label}** stage for branch `{branch}` (base `{base_branch}`).\n\n\
## Goal\n{goal}\n\
{hint_block}{prior_block}{docs_block}{build_block}{skill_block}",
                    stage_label = stage_label,
                    branch = ctx.branch,
                    base_branch = base_branch,
                    goal = ctx.goal.trim(),
                    hint_block = hint_block,
                    prior_block = prior_block,
                    docs_block = docs_block,
                    build_block = build_block,
                    skill_block = skill_block
                );
            }

            let edit_rule = if allow_edits {
                "You may edit application source code and tests as needed for this stage."
            } else {
                "**DO NOT edit application source code during this stage.** Analyze read-only and produce the stage artifact only."
            };
            let completion_step = match artifact_rel {
                Some(ref rel) => format!(
                    "Write a clear, structured Markdown report for **{stage_label}** to `{rel}` (match the language of the Goal above). {mandatory}",
                    stage_label = stage_label,
                    rel = rel,
                    mandatory = format_mandatory_artifact_block(rel),
                ),
                None => format!(
                    "Complete the **{stage_label}** work cleanly on branch `{branch}`, then stop and summarize the outcome for human review.",
                    stage_label = stage_label,
                    branch = ctx.branch
                ),
            };
            format!(
                "# JJDR Flow — {stage_label}\n\n\
You are in the **{stage_label}** stage for branch `{branch}` (base `{base_branch}`).\n\n\
## Goal\n{goal}\n\
{hint_block}{prior_block}{docs_block}{build_block}\n\
## Instructions\n\
1. {edit_rule}\n\
2. {completion_step}\n\
3. Stop at this stage boundary for human review in JJDR before proceeding further.\n",
                stage_label = stage_label,
                branch = ctx.branch,
                base_branch = base_branch,
                goal = ctx.goal.trim(),
                hint_block = hint_block,
                prior_block = prior_block,
                docs_block = docs_block,
                build_block = build_block,
                edit_rule = edit_rule,
                completion_step = completion_step
            )
        }

        FlowPromptKind::CustomStageRevise => {
            let spec = ctx.custom_stage.as_ref();
            let stage_id = spec
                .map(|s| FlowStageId::Custom(s.id.clone()))
                .unwrap_or_else(|| FlowStageId::Custom("c_stage".into()));
            let stage_label = spec
                .map(|s| s.label.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Custom Stage");
            let doc_filename = spec
                .and_then(|s| s.doc_file.clone())
                .unwrap_or_else(|| default_custom_doc_filename(stage_id.as_str()));
            let artifact_rel = format!(".jjdr-flow/{}", doc_filename);
            let allow_edits = spec.map(|s| s.allow_code_edits).unwrap_or(false);
            let edit_rule = if allow_edits {
                "Apply any needed code/artifact updates cleanly without introducing regressions."
            } else {
                "**DO NOT edit application source code during this revision.**"
            };
            let skill_note = ctx
                .resolve_stage_skill(&stage_id)
                .map(|s| {
                    format!(
                        "\n## Project Skill / Workflow (Configured)\nStay consistent with configured skill `{}` and stop after updating `{}`.\n",
                        s, artifact_rel
                    )
                })
                .unwrap_or_default();
            format!(
                "# JJDR Flow — Revise {stage_label}\n\n\
Read `{artifact_rel}` and revise it based on the user's feedback below.\n\
{skill_note}{build_block}\n\
## User Feedback\n{feedback}\n\n\
## Instructions\n\
1. {edit_rule}\n\
2. Update `{artifact_rel}` cleanly to address the feedback.\n\
3. Summarize what changed and stop for human approval.\n",
                stage_label = stage_label,
                artifact_rel = artifact_rel,
                skill_note = skill_note,
                build_block = build_block,
                feedback = ctx
                    .feedback
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Refine and tighten the stage output."),
                edit_rule = edit_rule
            )
        }

        FlowPromptKind::SyncStageDoc => {
            let doc_filename = ctx
                .target_doc_filename
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("01-plan.md");
            let stage_label = ctx
                .target_stage_label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Plan");
            let artifact_rel = format!(".jjdr-flow/{}", doc_filename);
            let edit_rule = if ctx.target_allow_code_edits {
                "Focus only on writing the stage document now."
            } else {
                "**DO NOT edit application source code.** Write ONLY the stage artifact file below."
            };
            format!(
                "# JJDR Flow — Save Stage Artifact ({stage_label})\n\n\
You already produced or discussed the **{stage_label}** output in this terminal session, but `{artifact_rel}` has not been written yet.\n\n\
## Instructions\n\
1. **Do NOT redo full codebase analysis from scratch.** Use the plan/report you already prepared in this session.\n\
2. {edit_rule}\n\
3. Write the complete Markdown output directly to `{artifact_rel}` (`.jjdr-flow/` is already created, writable, and git-excluded via `.git/info/exclude`).\n\
4. Verify that `{artifact_rel}` exists and is non-empty, then confirm briefly and stop for human approval in JJDR.\n",
                stage_label = stage_label,
                artifact_rel = artifact_rel,
                edit_rule = edit_rule,
            )
        }
    }
}
