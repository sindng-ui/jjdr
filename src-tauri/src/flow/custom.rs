use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::FlowStageId;

pub const MAX_CUSTOM_FLOW_STAGES: usize = 8;
pub const MAX_CUSTOM_STAGE_LABEL_CHARS: usize = 40;
pub const MAX_CUSTOM_STAGE_SHORT_LABEL_CHARS: usize = 16;
pub const MAX_STAGE_SKILL_CHARS: usize = 120;
pub const MAX_CUSTOM_PROMPT_HINT_CHARS: usize = 1000;
pub const MAX_STAGE_SKILLS_ENTRIES: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CustomStageMode {
    /// AI writes a markdown artifact (`.jjdr-flow/c-<slug>.md`) and waits for human approval.
    #[default]
    DocGate,
    /// AI performs work without a mandatory doc and gates on completion.
    ActionGate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowSkillChainMode {
    /// Universal prompt-guided skill execution (safe across all AI CLIs).
    #[default]
    Prompt,
    /// Native leading `/skill` or `$skill` invocation followed by 1-line prompt-latest.md reference.
    DirectSlash,
}

impl FlowSkillChainMode {
    pub fn from_opt_str(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("direct_slash") => Self::DirectSlash,
            _ => Self::Prompt,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prompt => "prompt",
            Self::DirectSlash => "direct_slash",
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FlowCustomStageSpec {
    pub id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_label: Option<String>,
    #[serde(default)]
    pub mode: CustomStageMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doc_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_hint: Option<String>,
    #[serde(default)]
    pub allow_code_edits: bool,
    #[serde(default = "default_true")]
    pub skip_in_hotfix: bool,
}

pub fn is_reserved_stage_id(id: &str) -> bool {
    matches!(
        id,
        "plan" | "build" | "self_review" | "pr" | "code_review" | "cleanup" | "pr_fix" | "merge"
    )
}

pub fn is_valid_custom_stage_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.len() < 2 || bytes.len() > 40 {
        return false;
    }
    if is_reserved_stage_id(id) || id.contains("..") {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

/// Strictly validates custom flow doc filenames inside `.jjdr-flow/`:
/// must match `^c-[a-z0-9][a-z0-9_-]{0,40}\.md$` (6..=48 chars, no path separators or `..`).
pub fn is_valid_custom_doc_filename(filename: &str) -> bool {
    if filename.len() < 6 || filename.len() > 48 || filename.contains("..") {
        return false;
    }
    let Some(stem) = filename
        .strip_prefix("c-")
        .and_then(|s| s.strip_suffix(".md"))
    else {
        return false;
    };
    let bytes = stem.as_bytes();
    if bytes.is_empty() || bytes.len() > 41 {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return false;
    }
    if bytes[bytes.len() - 1] == b'-' {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
}

pub fn default_custom_doc_filename(stage_id: &str) -> String {
    let stripped = stage_id
        .strip_prefix("c_")
        .or_else(|| stage_id.strip_prefix("c-"))
        .unwrap_or(stage_id);
    let mut stem = String::with_capacity(stripped.len().min(36));
    let mut last_dash = false;
    for ch in stripped.chars() {
        if ch.is_ascii_alphanumeric() {
            stem.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if (ch == '_' || ch == '-') && !last_dash && !stem.is_empty() {
            stem.push('-');
            last_dash = true;
        }
        if stem.len() >= 36 {
            break;
        }
    }
    let cleaned = stem.trim_matches('-');
    if cleaned.is_empty() {
        "c-stage.md".to_string()
    } else {
        format!("c-{}.md", cleaned)
    }
}

fn clamp_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    trimmed.chars().take(max_chars).collect()
}

fn ascii_slug(raw: &str, max_len: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_len));
    let mut last_sep = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_sep = false;
        } else if !last_sep && !out.is_empty() {
            out.push('_');
            last_sep = true;
        }
        if out.len() >= max_len {
            break;
        }
    }
    out.trim_matches('_').to_string()
}

pub fn sanitize_custom_stage_id(
    raw_id: &str,
    fallback_label: &str,
    used: &HashSet<String>,
) -> String {
    let trimmed = raw_id.trim().to_ascii_lowercase();
    let candidate = if is_valid_custom_stage_id(&trimmed) {
        trimmed
    } else {
        let slug = ascii_slug(
            if !trimmed.is_empty() {
                &trimmed
            } else {
                fallback_label
            },
            28,
        );
        if slug.is_empty() {
            "c_step".to_string()
        } else if slug.starts_with("c_") || slug.starts_with("c-") {
            slug
        } else {
            format!("c_{}", slug)
        }
    };

    if is_valid_custom_stage_id(&candidate) && !used.contains(&candidate) {
        return candidate;
    }

    let base: String = candidate.chars().take(32).collect();
    for idx in 2..=999 {
        let next = format!("{}_{}", base.trim_end_matches('_'), idx);
        if is_valid_custom_stage_id(&next) && !used.contains(&next) {
            return next;
        }
    }
    format!("c_step_{}", used.len() + 1)
}

fn unique_custom_doc_filename(
    requested: Option<&str>,
    stage_id: &str,
    used_docs: &HashSet<String>,
) -> String {
    if let Some(raw) = requested.map(str::trim) {
        if is_valid_custom_doc_filename(raw) && !used_docs.contains(raw) {
            return raw.to_string();
        }
    }
    let base = default_custom_doc_filename(stage_id);
    if !used_docs.contains(&base) {
        return base;
    }
    let stem = base
        .strip_prefix("c-")
        .and_then(|s| s.strip_suffix(".md"))
        .unwrap_or("stage");
    let short_stem: String = stem.chars().take(30).collect();
    for idx in 2..=999 {
        let next = format!("c-{}-{}.md", short_stem.trim_end_matches('-'), idx);
        if is_valid_custom_doc_filename(&next) && !used_docs.contains(&next) {
            return next;
        }
    }
    format!("c-stage-{}.md", used_docs.len() + 1)
}

pub fn sanitize_custom_stages(raw: &[FlowCustomStageSpec]) -> Vec<FlowCustomStageSpec> {
    let mut out = Vec::with_capacity(raw.len().min(MAX_CUSTOM_FLOW_STAGES));
    let mut used_ids = HashSet::new();
    let mut used_docs = HashSet::new();

    for spec in raw.iter().take(MAX_CUSTOM_FLOW_STAGES) {
        let label = clamp_chars(&spec.label, MAX_CUSTOM_STAGE_LABEL_CHARS);
        if label.is_empty() {
            continue;
        }
        let id = sanitize_custom_stage_id(&spec.id, &label, &used_ids);
        used_ids.insert(id.clone());

        let short_label = spec
            .short_label
            .as_deref()
            .map(|s| clamp_chars(s, MAX_CUSTOM_STAGE_SHORT_LABEL_CHARS))
            .filter(|s| !s.is_empty());

        let doc_file = match spec.mode {
            CustomStageMode::DocGate => {
                let fname = unique_custom_doc_filename(spec.doc_file.as_deref(), &id, &used_docs);
                used_docs.insert(fname.clone());
                Some(fname)
            }
            CustomStageMode::ActionGate => None,
        };

        let skill = spec
            .skill
            .as_deref()
            .map(|s| clamp_chars(s, MAX_STAGE_SKILL_CHARS))
            .filter(|s| !s.is_empty());

        let prompt_hint = spec
            .prompt_hint
            .as_deref()
            .map(|s| clamp_chars(s, MAX_CUSTOM_PROMPT_HINT_CHARS))
            .filter(|s| !s.is_empty());

        out.push(FlowCustomStageSpec {
            id,
            label,
            short_label,
            mode: spec.mode,
            doc_file,
            skill,
            prompt_hint,
            allow_code_edits: spec.allow_code_edits,
            skip_in_hotfix: spec.skip_in_hotfix,
        });
    }
    out
}

pub fn sanitize_stage_skills(raw: &HashMap<String, String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (k, v) in raw {
        if out.len() >= MAX_STAGE_SKILLS_ENTRIES {
            break;
        }
        let key = k.trim().to_ascii_lowercase();
        let val = clamp_chars(v, MAX_STAGE_SKILL_CHARS);
        if key.is_empty() || val.is_empty() {
            continue;
        }
        if let Some(parsed) = FlowStageId::parse_id(&key) {
            out.insert(parsed.as_str().to_string(), val);
        }
    }
    out
}

/// Sanitizes a project's configured Flow pipeline while enforcing safe lifecycle anchors:
/// - Always starts with `Plan`, always ends with `Cleanup`
/// - Guarantees core anchors `Build` and `Pr` in canonical order (`Plan ... Build ... Pr ... Cleanup`)
/// - Preserves optional built-ins (`SelfReview`, `CodeReview`) when requested (or default if `raw` empty)
/// - Preserves valid custom stage IDs present in `custom_stages` in their user-defined order
/// - Returns empty `Vec` if `raw` and `custom_stages` are both empty (use canonical 6-stage default).
pub fn sanitize_project_pipeline(
    raw: &[String],
    custom_stages: &[FlowCustomStageSpec],
) -> Vec<FlowStageId> {
    if raw.is_empty() && custom_stages.is_empty() {
        return Vec::new();
    }

    let valid_custom_ids: HashSet<&str> = custom_stages.iter().map(|c| c.id.as_str()).collect();
    let mut seen = HashSet::new();
    let mut parsed: Vec<FlowStageId> = Vec::new();

    if raw.is_empty() {
        // Default 6-stage + append any custom stages before Cleanup
        for s in FlowStageId::ALL {
            if s == FlowStageId::Cleanup {
                for c in custom_stages {
                    let cid = FlowStageId::Custom(c.id.clone());
                    if seen.insert(cid.clone()) {
                        parsed.push(cid);
                    }
                }
            }
            if seen.insert(s.clone()) {
                parsed.push(s);
            }
        }
        return parsed;
    }

    for entry in raw {
        let Some(stage) = FlowStageId::parse_id(entry.trim()) else {
            continue;
        };
        if let FlowStageId::Custom(ref id) = stage {
            if !valid_custom_ids.contains(id.as_str()) {
                continue;
            }
        }
        if seen.insert(stage.clone()) {
            parsed.push(stage);
        }
    }

    // Remove Plan & Cleanup so we can anchor them strictly at start and end
    parsed.retain(|s| *s != FlowStageId::Plan && *s != FlowStageId::Cleanup);

    // Ensure core middle anchors Build and Pr exist in canonical relative order
    if !parsed.contains(&FlowStageId::Build) {
        parsed.insert(0, FlowStageId::Build);
    }
    if !parsed.contains(&FlowStageId::Pr) {
        if let Some(cr_pos) = parsed.iter().position(|s| *s == FlowStageId::CodeReview) {
            parsed.insert(cr_pos, FlowStageId::Pr);
        } else {
            parsed.push(FlowStageId::Pr);
        }
    }

    // Ensure Build comes before Pr, SelfReview (if present) after Build & before Pr, CodeReview (if present) after Pr
    let build_pos = parsed.iter().position(|s| *s == FlowStageId::Build).unwrap_or(0);
    let pr_pos = parsed.iter().position(|s| *s == FlowStageId::Pr).unwrap_or(parsed.len());
    if pr_pos < build_pos {
        parsed.remove(pr_pos);
        let new_build_pos = parsed.iter().position(|s| *s == FlowStageId::Build).unwrap_or(0);
        parsed.insert(new_build_pos + 1, FlowStageId::Pr);
    }
    if let Some(cr_pos) = parsed.iter().position(|s| *s == FlowStageId::CodeReview) {
        let cur_pr_pos = parsed.iter().position(|s| *s == FlowStageId::Pr).unwrap_or(0);
        if cr_pos < cur_pr_pos {
            parsed.remove(cr_pos);
            let new_pr_pos = parsed.iter().position(|s| *s == FlowStageId::Pr).unwrap_or(0);
            parsed.insert(new_pr_pos + 1, FlowStageId::CodeReview);
        }
    }

    // Ensure any custom stages not yet listed are placed right before Cleanup
    for c in custom_stages {
        let cid = FlowStageId::Custom(c.id.clone());
        if !parsed.contains(&cid) {
            parsed.push(cid);
        }
    }

    let mut out = Vec::with_capacity(parsed.len() + 2);
    out.push(FlowStageId::Plan);
    out.extend(parsed);
    out.push(FlowStageId::Cleanup);
    out
}

pub fn is_canonical_default_pipeline(pipeline: &[FlowStageId]) -> bool {
    pipeline.len() == FlowStageId::ALL.len()
        && pipeline
            .iter()
            .zip(FlowStageId::ALL.iter())
            .all(|(a, b)| a == b)
}
