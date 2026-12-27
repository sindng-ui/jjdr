pub mod archive;
pub mod cleanup;
pub mod machine;
pub mod prompts;
pub mod registry;
pub mod review_tracker;
pub mod storage;

#[cfg(test)]
mod registry_tests;
#[cfg(test)]
mod regression_tests;

pub use cleanup::{FlowCleanupBundleResult, FlowCleanupCompleteResult};
pub use registry::{
    is_allowed_stage_doc, is_exportable_stage_doc, next_stage_in_pipeline, preset_spec,
    sanitize_pipeline, stage_order_index, stage_spec, FlowDocRole, FlowPresetSpec, FlowStageKind,
    FlowStageSpec, FLOW_PRESET_SPECS, FLOW_STAGE_SPECS, STAGE_NOTE_CREATING_PR,
    STAGE_NOTE_DRAFTING_PR,
};
pub use review_tracker::{
    FlowReviewEvent, FlowReviewEventKind, FlowReviewTracker, MAX_FLOW_REVIEW_EVENTS,
};

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const FLOW_DIR_NAME: &str = ".jjdr-flow";
pub const FLOW_STATE_FILE: &str = "flow.json";
pub const FLOW_PROMPT_FILE: &str = "prompt-latest.md";
pub const FLOW_ARCHIVE_DIR_NAME: &str = "flow-archive";
pub const FLOW_ARCHIVE_META_FILE: &str = "archive-meta.json";

pub const MAX_FLOW_DOC_BYTES: usize = 1024 * 1024;
pub const MAX_FLOW_ARCHIVES_PER_PROJECT: usize = 100;
pub const MAX_TOTAL_FLOW_ARCHIVES: usize = 400;

pub const ALLOWED_FLOW_DOC_FILES: &[&str] = &[
    "01-plan.md",
    "02-self-review.md",
    "03-pr-draft.md",
    "04-pr-log.md",
    "05-summary.md",
    FLOW_PROMPT_FILE,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowStageId {
    Plan,
    Build,
    SelfReview,
    Pr,
    #[serde(alias = "pr_fix")]
    CodeReview,
    #[serde(alias = "merge")]
    Cleanup,
}

impl FlowStageId {
    pub const ALL: [FlowStageId; 6] = [
        FlowStageId::Plan,
        FlowStageId::Build,
        FlowStageId::SelfReview,
        FlowStageId::Pr,
        FlowStageId::CodeReview,
        FlowStageId::Cleanup,
    ];

    pub fn canonical(self) -> FlowStageId {
        self
    }

    pub fn index(self) -> usize {
        FLOW_STAGE_SPECS
            .iter()
            .position(|spec| spec.id == self)
            .unwrap_or(0)
    }

    pub fn next(self) -> Option<FlowStageId> {
        let idx = self.index() + 1;
        FLOW_STAGE_SPECS.get(idx).map(|spec| spec.id)
    }

    pub fn doc_filename(self) -> Option<&'static str> {
        stage_spec(self).doc_filename
    }

    pub fn label(self) -> &'static str {
        stage_spec(self).label
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowStageStatus {
    Pending,
    Active,
    AwaitingApproval,
    Done,
    Skipped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowSessionMode {
    SameSession,
    NewSession,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlowPresetId {
    #[default]
    Full,
    Hotfix,
    RefactorDocs,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowStageRecord {
    pub status: FlowStageStatus,
    #[serde(default)]
    pub started_ms: Option<u64>,
    #[serde(default)]
    pub completed_ms: Option<u64>,
    #[serde(default)]
    pub doc_file: Option<String>,
    #[serde(default)]
    pub doc_updated_ms: Option<u64>,
    #[serde(default)]
    pub doc_revision: u32,
    #[serde(default)]
    pub session_mode: Option<FlowSessionMode>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowState {
    #[serde(default = "default_flow_version")]
    pub version: u32,
    pub id: String,
    pub project_id: String,
    pub branch: String,
    pub goal: String,
    #[serde(default)]
    pub preset: FlowPresetId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<Vec<FlowStageId>>,
    pub current_stage: FlowStageId,
    pub stages: HashMap<FlowStageId, FlowStageRecord>,
    #[serde(default)]
    pub waiting_for_answer: bool,
    #[serde(default)]
    pub pr_number: Option<u32>,
    #[serde(default)]
    pub pr_url: Option<String>,
    #[serde(default)]
    pub review_tracker: FlowReviewTracker,
    pub created_ms: u64,
    pub updated_ms: u64,
}

fn default_flow_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowStageDocCheck {
    pub exists: bool,
    pub non_empty: bool,
    pub updated_ms: Option<u64>,
    pub abs_path: Option<String>,
    pub state: FlowState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowArchiveSummary {
    pub archive_id: String,
    pub project_id: String,
    pub project_name: String,
    pub branch: String,
    pub goal: String,
    #[serde(default)]
    pub pr_number: Option<u32>,
    #[serde(default)]
    pub pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pipeline: Option<Vec<FlowStageId>>,
    pub created_ms: u64,
    pub archived_ms: u64,
    pub archive_dir: String,
    #[serde(default)]
    pub doc_files: Vec<String>,
    pub stages: HashMap<FlowStageId, FlowStageRecord>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Migrates 5-stage `flow.json` / `archive-meta.json` (where `code_review` was folded into `pr`)
/// cleanly into the canonical 6-stage map while preserving legacy `pr_fix` / `merge` serde aliases.
pub fn normalize_legacy_stage_map(
    stages: &mut HashMap<FlowStageId, FlowStageRecord>,
    current_stage: Option<FlowStageId>,
    pr_number: Option<u32>,
) {
    if pr_number.is_none() || stages.contains_key(&FlowStageId::CodeReview) {
        return;
    }
    let Some(pr_rec) = stages.get_mut(&FlowStageId::Pr) else {
        return;
    };
    let had_pr_log = pr_rec.doc_file.as_deref() == Some("04-pr-log.md");
    let review_status = match current_stage {
        Some(FlowStageId::Pr) => FlowStageStatus::Active,
        Some(FlowStageId::Cleanup) => FlowStageStatus::Done,
        _ => {
            if pr_rec.status == FlowStageStatus::Done {
                FlowStageStatus::Done
            } else {
                FlowStageStatus::Active
            }
        }
    };
    let code_review_rec = FlowStageRecord {
        status: review_status,
        started_ms: pr_rec.started_ms,
        completed_ms: if review_status == FlowStageStatus::Done {
            pr_rec.completed_ms
        } else {
            None
        },
        doc_file: Some("04-pr-log.md".into()),
        doc_updated_ms: if had_pr_log {
            pr_rec.doc_updated_ms
        } else {
            None
        },
        doc_revision: if had_pr_log { pr_rec.doc_revision } else { 0 },
        session_mode: pr_rec.session_mode,
        note: None,
    };
    pr_rec.status = FlowStageStatus::Done;
    pr_rec.doc_file = Some("03-pr-draft.md".into());
    pr_rec.note = None;
    if had_pr_log {
        pr_rec.doc_updated_ms = None;
        pr_rec.doc_revision = 0;
    }
    stages.insert(FlowStageId::CodeReview, code_review_rec);
}
