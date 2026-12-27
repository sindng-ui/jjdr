use serde::{Deserialize, Serialize};

use super::{FlowPresetId, FlowStageId, FLOW_PROMPT_FILE};

pub const STAGE_NOTE_CREATING_PR: &str = "creating_pr";
pub const STAGE_NOTE_DRAFTING_PR: &str = "drafting_pr";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowStageKind {
    DocGate,
    ActionGate,
    ExternalAction,
    Workspace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowDocRole {
    Gate,
    OptionalDraft,
    AppendLog,
    Summary,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowStageSpec {
    pub id: FlowStageId,
    pub label: &'static str,
    pub kind: FlowStageKind,
    pub doc_filename: Option<&'static str>,
    pub doc_role: FlowDocRole,
    pub allows_waiting_for_answer: bool,
    pub allows_doc_gate_promotion: bool,
    pub supports_passive_merge: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowPresetSpec {
    pub id: FlowPresetId,
    pub skipped_stages: &'static [FlowStageId],
}

pub const FLOW_STAGE_SPECS: &[FlowStageSpec] = &[
    FlowStageSpec {
        id: FlowStageId::Plan,
        label: "plan",
        kind: FlowStageKind::DocGate,
        doc_filename: Some("01-plan.md"),
        doc_role: FlowDocRole::Gate,
        allows_waiting_for_answer: true,
        allows_doc_gate_promotion: true,
        supports_passive_merge: false,
    },
    FlowStageSpec {
        id: FlowStageId::Build,
        label: "build",
        kind: FlowStageKind::ActionGate,
        doc_filename: None,
        doc_role: FlowDocRole::None,
        allows_waiting_for_answer: false,
        allows_doc_gate_promotion: false,
        supports_passive_merge: false,
    },
    FlowStageSpec {
        id: FlowStageId::SelfReview,
        label: "self_review",
        kind: FlowStageKind::DocGate,
        doc_filename: Some("02-self-review.md"),
        doc_role: FlowDocRole::Gate,
        allows_waiting_for_answer: false,
        allows_doc_gate_promotion: true,
        supports_passive_merge: false,
    },
    FlowStageSpec {
        id: FlowStageId::Pr,
        label: "pr",
        kind: FlowStageKind::ExternalAction,
        doc_filename: Some("03-pr-draft.md"),
        doc_role: FlowDocRole::OptionalDraft,
        allows_waiting_for_answer: false,
        allows_doc_gate_promotion: true,
        supports_passive_merge: true,
    },
    FlowStageSpec {
        id: FlowStageId::CodeReview,
        label: "code_review",
        kind: FlowStageKind::Workspace,
        doc_filename: Some("04-pr-log.md"),
        doc_role: FlowDocRole::AppendLog,
        allows_waiting_for_answer: false,
        allows_doc_gate_promotion: false,
        supports_passive_merge: true,
    },
    FlowStageSpec {
        id: FlowStageId::Cleanup,
        label: "cleanup",
        kind: FlowStageKind::Workspace,
        doc_filename: Some("05-summary.md"),
        doc_role: FlowDocRole::Summary,
        allows_waiting_for_answer: false,
        allows_doc_gate_promotion: false,
        supports_passive_merge: true,
    },
];

pub const FLOW_PRESET_SPECS: &[FlowPresetSpec] = &[
    FlowPresetSpec {
        id: FlowPresetId::Full,
        skipped_stages: &[],
    },
    FlowPresetSpec {
        id: FlowPresetId::Hotfix,
        skipped_stages: &[FlowStageId::SelfReview],
    },
    FlowPresetSpec {
        id: FlowPresetId::RefactorDocs,
        skipped_stages: &[],
    },
];

pub fn stage_spec(id: FlowStageId) -> &'static FlowStageSpec {
    for spec in FLOW_STAGE_SPECS {
        if spec.id == id {
            return spec;
        }
    }
    &FLOW_STAGE_SPECS[0]
}

pub fn preset_spec(id: FlowPresetId) -> &'static FlowPresetSpec {
    for spec in FLOW_PRESET_SPECS {
        if spec.id == id {
            return spec;
        }
    }
    &FLOW_PRESET_SPECS[0]
}

pub fn is_allowed_stage_doc(filename: &str) -> bool {
    if filename == FLOW_PROMPT_FILE {
        return true;
    }
    FLOW_STAGE_SPECS
        .iter()
        .any(|spec| spec.doc_filename == Some(filename))
}

pub fn is_exportable_stage_doc(filename: &str) -> bool {
    !filename.eq_ignore_ascii_case(FLOW_PROMPT_FILE) && is_allowed_stage_doc(filename)
}

/// Deduplicates a custom pipeline while preserving its caller-specified stage order.
/// Falls back to the canonical default pipeline if the input is empty.
pub fn sanitize_pipeline(raw: &[FlowStageId]) -> Vec<FlowStageId> {
    let mut out = Vec::with_capacity(raw.len().max(FLOW_STAGE_SPECS.len()));
    for &stage in raw {
        let canonical = stage.canonical();
        if !out.contains(&canonical) {
            out.push(canonical);
        }
    }
    if out.is_empty() {
        FLOW_STAGE_SPECS.iter().map(|s| s.id).collect()
    } else {
        out
    }
}

pub fn stage_order_index(pipeline: &[FlowStageId], stage: FlowStageId) -> Option<usize> {
    let canonical = stage.canonical();
    pipeline.iter().position(|&s| s == canonical)
}

pub fn next_stage_in_pipeline(pipeline: &[FlowStageId], stage: FlowStageId) -> Option<FlowStageId> {
    let idx = stage_order_index(pipeline, stage)?;
    pipeline.get(idx + 1).copied()
}
