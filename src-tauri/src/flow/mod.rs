pub mod archive;
pub mod autopilot;
pub mod build_summary;
pub mod cleanup;
pub mod custom;
pub mod doc_recovery;
pub mod machine;
pub mod pr_detect;
pub mod prompts;
pub mod prompts_autopilot;
pub mod prompts_dispatch;
pub mod registry;
pub mod review_tracker;
pub mod skills;
pub mod storage;

#[cfg(test)]
mod custom_tests;
#[cfg(test)]
mod prompts_tests;
#[cfg(test)]
mod registry_tests;
#[cfg(test)]
mod regression_tests;

pub use autopilot::{FlowAutopilotState, FlowAutopilotStatus, MAX_AUTOPILOT_SELF_REVIEW_FIXES};
pub use build_summary::{FlowBuildFileStat, FlowBuildSummary};
pub use cleanup::{FlowCleanupBundleResult, FlowCleanupCompleteResult};
pub use doc_recovery::FlowCandidateDoc;
pub use pr_detect::FlowDetectedPr;
pub use custom::{
    default_custom_doc_filename, is_canonical_default_pipeline, is_reserved_stage_id,
    is_valid_custom_doc_filename, is_valid_custom_stage_id, sanitize_custom_stage_id,
    sanitize_custom_stages, sanitize_project_pipeline, sanitize_stage_skills, CustomStageMode,
    FlowCustomStageSpec, FlowSkillChainMode, MAX_CUSTOM_FLOW_STAGES,
};
pub use registry::{
    builtin_stage_spec, is_allowed_stage_doc, is_exportable_stage_doc, next_stage_in_pipeline,
    preset_spec, resolve_stage_meta, sanitize_pipeline, stage_order_index, stage_spec,
    FlowDocRole, FlowPresetSpec, FlowStageKind, FlowStageSpec, ResolvedStageMeta,
    FLOW_PRESET_SPECS, FLOW_STAGE_SPECS, STAGE_NOTE_CREATING_PR, STAGE_NOTE_DRAFTING_PR,
    STAGE_NOTE_NO_CHANGES, STAGE_NOTE_WAITING_QUESTION,
};
pub use review_tracker::{
    FlowReviewEvent, FlowReviewEventKind, FlowReviewTracker, MAX_FLOW_REVIEW_EVENTS,
};
pub use skills::{discover_repo_skills, RepoSkillInfo, MAX_DISCOVERED_REPO_SKILLS};

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Deserializer, Serialize, Serializer};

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

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum FlowStageId {
    Plan,
    Build,
    SelfReview,
    Pr,
    CodeReview,
    Cleanup,
    Custom(String),
}

impl Serialize for FlowStageId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for FlowStageId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        FlowStageId::parse_id(&raw).ok_or_else(|| {
            serde::de::Error::custom(format!("invalid flow stage id: {}", raw))
        })
    }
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

    pub fn parse_id(raw: &str) -> Option<Self> {
        let norm = raw.trim().to_ascii_lowercase();
        match norm.as_str() {
            "plan" => Some(Self::Plan),
            "build" => Some(Self::Build),
            "self_review" => Some(Self::SelfReview),
            "pr" => Some(Self::Pr),
            "code_review" | "pr_fix" => Some(Self::CodeReview),
            "cleanup" | "merge" => Some(Self::Cleanup),
            other if is_valid_custom_stage_id(other) => Some(Self::Custom(other.to_string())),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::Plan => "plan",
            Self::Build => "build",
            Self::SelfReview => "self_review",
            Self::Pr => "pr",
            Self::CodeReview => "code_review",
            Self::Cleanup => "cleanup",
            Self::Custom(id) => id.as_str(),
        }
    }

    pub fn is_custom(&self) -> bool {
        matches!(self, Self::Custom(_))
    }

    pub fn canonical(&self) -> FlowStageId {
        self.clone()
    }

    pub fn index(&self) -> usize {
        FLOW_STAGE_SPECS
            .iter()
            .position(|spec| &spec.id == self)
            .unwrap_or(FLOW_STAGE_SPECS.len())
    }

    pub fn next(&self) -> Option<FlowStageId> {
        let idx = FLOW_STAGE_SPECS.iter().position(|spec| &spec.id == self)?;
        FLOW_STAGE_SPECS.get(idx + 1).map(|spec| spec.id.clone())
    }

    pub fn doc_filename(&self) -> Option<&'static str> {
        builtin_stage_spec(self).and_then(|s| s.doc_filename)
    }

    pub fn label(&self) -> &str {
        match builtin_stage_spec(self) {
            Some(spec) => spec.label,
            None => self.as_str(),
        }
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_stages: Vec<FlowCustomStageSpec>,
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
    #[serde(default, skip_serializing_if = "FlowAutopilotState::is_default")]
    pub autopilot: FlowAutopilotState,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_stages: Vec<FlowCustomStageSpec>,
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
    current_stage: Option<&FlowStageId>,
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
