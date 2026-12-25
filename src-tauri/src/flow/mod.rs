pub mod cleanup;
pub mod prompts;
pub mod review_tracker;
pub mod storage;

#[cfg(test)]
mod regression_tests;

pub use cleanup::{FlowCleanupBundleResult, FlowCleanupCompleteResult};
pub use review_tracker::{
    FlowReviewEvent, FlowReviewEventKind, FlowReviewTracker, MAX_FLOW_REVIEW_EVENTS,
};

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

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
        match self {
            FlowStageId::Plan => 0,
            FlowStageId::Build => 1,
            FlowStageId::SelfReview => 2,
            FlowStageId::Pr => 3,
            FlowStageId::CodeReview => 4,
            FlowStageId::Cleanup => 5,
        }
    }

    pub fn next(self) -> Option<FlowStageId> {
        let idx = self.index() + 1;
        Self::ALL.get(idx).copied()
    }

    pub fn doc_filename(self) -> Option<&'static str> {
        match self {
            FlowStageId::Plan => Some("01-plan.md"),
            FlowStageId::SelfReview => Some("02-self-review.md"),
            FlowStageId::Pr => Some("03-pr-draft.md"),
            FlowStageId::CodeReview => Some("04-pr-log.md"),
            FlowStageId::Cleanup => Some("05-summary.md"),
            FlowStageId::Build => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            FlowStageId::Plan => "plan",
            FlowStageId::Build => "build",
            FlowStageId::SelfReview => "self_review",
            FlowStageId::Pr => "pr",
            FlowStageId::CodeReview => "code_review",
            FlowStageId::Cleanup => "cleanup",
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
        doc_updated_ms: if had_pr_log { pr_rec.doc_updated_ms } else { None },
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

impl FlowState {
    /// Returns the markdown document filename for `stage`.
    pub fn stage_doc_filename(&self, stage: FlowStageId) -> Option<&'static str> {
        stage.doc_filename()
    }
    pub fn new(project_id: String, branch: String, goal: String, ts_ms: u64) -> Self {
        let trimmed_goal = goal.trim().to_string();
        let has_goal = !trimmed_goal.is_empty();
        let mut stages = HashMap::new();
        for stage in FlowStageId::ALL {
            let is_plan = stage == FlowStageId::Plan;
            stages.insert(
                stage,
                FlowStageRecord {
                    status: if is_plan && has_goal {
                        FlowStageStatus::Active
                    } else {
                        FlowStageStatus::Pending
                    },
                    started_ms: if is_plan && has_goal { Some(ts_ms) } else { None },
                    completed_ms: None,
                    doc_file: stage.doc_filename().map(String::from),
                    doc_updated_ms: None,
                    doc_revision: 0,
                    session_mode: if is_plan {
                        Some(FlowSessionMode::SameSession)
                    } else {
                        None
                    },
                    note: None,
                },
            );
        }

        Self {
            version: 1,
            id: Uuid::new_v4().to_string(),
            project_id,
            branch,
            goal: trimmed_goal,
            preset: FlowPresetId::Full,
            current_stage: FlowStageId::Plan,
            stages,
            waiting_for_answer: false,
            pr_number: None,
            pr_url: None,
            review_tracker: FlowReviewTracker::default(),
            created_ms: ts_ms,
            updated_ms: ts_ms,
        }
    }

    pub fn apply_preset(&mut self, preset: FlowPresetId, ts_ms: u64) {
        self.ensure_all_stages();
        self.preset = preset;
        if let Some(review_rec) = self.stages.get_mut(&FlowStageId::SelfReview) {
            if preset == FlowPresetId::Hotfix {
                if review_rec.status == FlowStageStatus::Pending {
                    review_rec.status = FlowStageStatus::Skipped;
                    review_rec.completed_ms = Some(ts_ms);
                }
            } else if self.current_stage == FlowStageId::Plan
                && review_rec.status == FlowStageStatus::Skipped
            {
                review_rec.status = FlowStageStatus::Pending;
                review_rec.completed_ms = None;
            }
        }
        self.updated_ms = ts_ms;
    }

    pub fn start_plan_with_goal(
        &mut self,
        goal: String,
        preset: Option<FlowPresetId>,
        ts_ms: u64,
    ) {
        self.ensure_all_stages();
        self.goal = goal.trim().to_string();
        self.current_stage = FlowStageId::Plan;
        if let Some(p) = preset {
            self.apply_preset(p, ts_ms);
        }
        if let Some(rec) = self.stages.get_mut(&FlowStageId::Plan) {
            rec.status = FlowStageStatus::Active;
            rec.started_ms = Some(ts_ms);
            rec.completed_ms = None;
        }
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    /// Pure deterministic state transition for `flow_check_stage_doc`.
    /// Returns `true` only when `self` actually mutated and should be persisted.
    pub fn apply_stage_doc_check(
        &mut self,
        stage: FlowStageId,
        non_empty: bool,
        mtime: Option<u64>,
        ts_ms: u64,
    ) -> bool {
        self.ensure_all_stages();
        let stage = stage.canonical();
        let cur_status = self.stages.get(&stage).map(|r| r.status);

        // Build stage has no mandatory doc; AI completion moves Build into awaiting_approval directly.
        if stage == FlowStageId::Build {
            if cur_status == Some(FlowStageStatus::Active) {
                self.mark_stage_awaiting_approval(stage, None, false, ts_ms);
                return true;
            }
            return false;
        }

        let stage_started = self
            .stages
            .get(&stage)
            .and_then(|r| r.started_ms)
            .unwrap_or(0);
        let prev_doc_mtime = self
            .stages
            .get(&stage)
            .and_then(|r| r.doc_updated_ms)
            .unwrap_or(0);

        // Append-only / optional docs (`code_review` 04-pr-log.md, `cleanup` 05-summary.md)
        // and 1-click `creating_pr` must never flip Active into AwaitingApproval.
        let is_non_gate = matches!(stage, FlowStageId::CodeReview | FlowStageId::Cleanup)
            || (stage == FlowStageId::Pr
                && (self.pr_number.is_some()
                    || self
                        .stages
                        .get(&FlowStageId::Pr)
                        .and_then(|r| r.note.as_deref())
                        == Some("creating_pr")));
        if is_non_gate {
            if non_empty {
                if let Some(m) = mtime {
                    if m > prev_doc_mtime {
                        if let Some(rec) = self.stages.get_mut(&stage) {
                            rec.doc_updated_ms = Some(m);
                            rec.doc_revision = rec.doc_revision.saturating_add(1);
                        }
                        self.updated_ms = ts_ms;
                        return true;
                    }
                }
            }
            return false;
        }

        // Allow 1.5s filesystem mtime granularity tolerance on Windows NTFS/FAT,
        // while requiring strictly newer mtime (`m > prev_doc_mtime`) during revisions
        // so a fast revise within 1.5s never falsely completes on the old document.
        let is_fresh_doc = non_empty
            && mtime
                .map(|m| {
                    if prev_doc_mtime > 0 {
                        m > prev_doc_mtime && m.saturating_add(1500) >= stage_started
                    } else {
                        true
                    }
                })
                .unwrap_or(true);

        if cur_status == Some(FlowStageStatus::Active) {
            if is_fresh_doc {
                let bumped = mtime.map(|m| m > prev_doc_mtime).unwrap_or(true);
                self.mark_stage_awaiting_approval(stage, mtime, bumped, ts_ms);
                return true;
            }
            if !non_empty
                && stage == FlowStageId::Plan
                && ts_ms.saturating_sub(stage_started) >= 3_000
                && !self.waiting_for_answer
            {
                self.waiting_for_answer = true;
                self.updated_ms = ts_ms;
                return true;
            }
        } else if non_empty {
            if let Some(m) = mtime {
                if m > prev_doc_mtime {
                    if let Some(rec) = self.stages.get_mut(&stage) {
                        rec.doc_updated_ms = Some(m);
                        rec.doc_revision = rec.doc_revision.saturating_add(1);
                    }
                    self.updated_ms = ts_ms;
                    return true;
                }
            }
        }
        false
    }

    pub fn ensure_all_stages(&mut self) {
        let promoted_from_five_stage = self.pr_number.is_some()
            && !self.stages.contains_key(&FlowStageId::CodeReview)
            && self.current_stage == FlowStageId::Pr;
        normalize_legacy_stage_map(&mut self.stages, Some(self.current_stage), self.pr_number);
        if promoted_from_five_stage {
            self.current_stage = FlowStageId::CodeReview;
        }
        for stage in FlowStageId::ALL {
            let doc_file = stage.doc_filename().map(String::from);
            self.stages.entry(stage).or_insert_with(|| FlowStageRecord {
                status: FlowStageStatus::Pending,
                started_ms: None,
                completed_ms: None,
                doc_file,
                doc_updated_ms: None,
                doc_revision: 0,
                session_mode: None,
                note: None,
            });
        }
    }

    pub fn transition_to(
        &mut self,
        target: FlowStageId,
        mark_current: FlowStageStatus,
        session_mode: Option<FlowSessionMode>,
        ts_ms: u64,
    ) {
        self.ensure_all_stages();
        let target = target.canonical();
        let prev = self.current_stage;

        if prev != target {
            if let Some(rec) = self.stages.get_mut(&prev) {
                if mark_current == FlowStageStatus::Done || mark_current == FlowStageStatus::Skipped
                {
                    rec.status = mark_current;
                    rec.completed_ms = Some(ts_ms);
                    rec.note = None;
                }
            }

            let prev_idx = prev.index();
            let target_idx = target.index();
            if target_idx > prev_idx + 1 {
                for idx in (prev_idx + 1)..target_idx {
                    let mid = FlowStageId::ALL[idx];
                    if let Some(rec) = self.stages.get_mut(&mid) {
                        if matches!(
                            rec.status,
                            FlowStageStatus::Pending
                                | FlowStageStatus::Active
                                | FlowStageStatus::AwaitingApproval
                        ) {
                            rec.status = FlowStageStatus::Skipped;
                            rec.completed_ms = Some(ts_ms);
                            rec.note = None;
                        }
                    }
                }
            }
        }

        if let Some(rec) = self.stages.get_mut(&target) {
            rec.status = FlowStageStatus::Active;
            rec.started_ms = Some(ts_ms);
            rec.completed_ms = None;
            rec.note = None;
            if let Some(mode) = session_mode {
                rec.session_mode = Some(mode);
            }
        }

        self.current_stage = target;
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    pub fn skip_to_stage(&mut self, target: FlowStageId, ts_ms: u64) {
        self.ensure_all_stages();
        let target = target.canonical();
        let prev = self.current_stage;
        let prev_idx = prev.index();
        let target_idx = target.index();

        if target_idx > prev_idx {
            for idx in prev_idx..target_idx {
                let s = FlowStageId::ALL[idx];
                if let Some(rec) = self.stages.get_mut(&s) {
                    if rec.status != FlowStageStatus::Done {
                        rec.status = FlowStageStatus::Skipped;
                        rec.completed_ms = Some(ts_ms);
                        rec.note = None;
                    }
                }
            }
        } else if prev != target {
            if let Some(rec) = self.stages.get_mut(&prev) {
                if rec.status == FlowStageStatus::Active
                    || rec.status == FlowStageStatus::AwaitingApproval
                {
                    rec.status = FlowStageStatus::Pending;
                    rec.note = None;
                }
            }
        }

        if let Some(rec) = self.stages.get_mut(&target) {
            rec.status = FlowStageStatus::Active;
            rec.started_ms = Some(ts_ms);
            rec.completed_ms = None;
            rec.note = None;
        }
        self.current_stage = target;
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    pub fn mark_stage_awaiting_approval(
        &mut self,
        stage: FlowStageId,
        doc_updated_ms: Option<u64>,
        bump_rev: bool,
        ts_ms: u64,
    ) {
        self.ensure_all_stages();
        if let Some(rec) = self.stages.get_mut(&stage) {
            rec.status = FlowStageStatus::AwaitingApproval;
            if let Some(mtime) = doc_updated_ms {
                rec.doc_updated_ms = Some(mtime);
            }
            if bump_rev {
                rec.doc_revision = rec.doc_revision.saturating_add(1);
            }
        }
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    pub fn mark_current_revise(&mut self, ts_ms: u64) {
        self.ensure_all_stages();
        if let Some(rec) = self.stages.get_mut(&self.current_stage) {
            rec.status = FlowStageStatus::Active;
            rec.started_ms = Some(ts_ms);
            rec.completed_ms = None;
        }
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    /// Passively syncs PR / Review / Merged states observed from existing JJDR trackers.
    /// Returns `true` only when any field actually changed.
    pub fn sync_pr_and_merge(
        &mut self,
        pr_number: Option<u32>,
        pr_url: Option<String>,
        has_changes_requested: bool,
        all_approved: bool,
        is_merged: bool,
        ts_ms: u64,
    ) -> bool {
        self.ensure_all_stages();
        let mut changed = false;

        if pr_number.is_some() && self.pr_number != pr_number {
            self.pr_number = pr_number;
            changed = true;
        }
        if pr_url.as_ref().is_some_and(|u| !u.is_empty()) && self.pr_url != pr_url {
            self.pr_url = pr_url;
            changed = true;
        }

        let has_pr = self.pr_number.is_some();
        // Brand-new or uncommitted branches at 0 commits ahead of default_branch report
        // `is_merged=true` from `git branch --merged`. Only allow passive Cleanup promotion
        // when a real PR exists at Pr+ stage, or the flow is already explicitly in Cleanup.
        let eligible_for_merge =
            (has_pr && self.current_stage.index() >= FlowStageId::Pr.index())
                || self.current_stage == FlowStageId::Cleanup;

        if is_merged && eligible_for_merge {
            for done_stage in [FlowStageId::Pr, FlowStageId::CodeReview] {
                if let Some(rec) = self.stages.get_mut(&done_stage) {
                    if rec.status == FlowStageStatus::Active
                        || rec.status == FlowStageStatus::AwaitingApproval
                    {
                        rec.status = FlowStageStatus::Done;
                        rec.completed_ms = Some(ts_ms);
                        rec.note = None;
                        changed = true;
                    } else if rec.status == FlowStageStatus::Pending {
                        rec.status = if has_pr {
                            FlowStageStatus::Done
                        } else {
                            FlowStageStatus::Skipped
                        };
                        rec.completed_ms = Some(ts_ms);
                        rec.note = None;
                        changed = true;
                    }
                }
            }
            if let Some(cleanup_rec) = self.stages.get_mut(&FlowStageId::Cleanup) {
                if cleanup_rec.status != FlowStageStatus::AwaitingApproval
                    && cleanup_rec.status != FlowStageStatus::Done
                {
                    cleanup_rec.status = FlowStageStatus::AwaitingApproval;
                    cleanup_rec.started_ms.get_or_insert(ts_ms);
                    changed = true;
                }
            }
            if self.current_stage != FlowStageId::Cleanup {
                self.current_stage = FlowStageId::Cleanup;
                changed = true;
            }
            if has_pr {
                let pr_num = self.pr_number.unwrap_or(0);
                if self.review_tracker.record_event(
                    format!("merged:{}", pr_num),
                    FlowReviewEventKind::Merged,
                    Vec::new(),
                    format!("PR #{} 머지 확인", pr_num),
                    ts_ms,
                ) {
                    changed = true;
                }
            }
            if self.waiting_for_answer {
                self.waiting_for_answer = false;
                changed = true;
            }
        } else if has_pr {
            if self.current_stage == FlowStageId::Pr {
                if let Some(pr_rec) = self.stages.get_mut(&FlowStageId::Pr) {
                    pr_rec.status = FlowStageStatus::Done;
                    pr_rec.completed_ms = Some(ts_ms);
                    pr_rec.note = None;
                }
                if let Some(rev_rec) = self.stages.get_mut(&FlowStageId::CodeReview) {
                    rev_rec.status = FlowStageStatus::Active;
                    rev_rec.started_ms.get_or_insert(ts_ms);
                    rev_rec.completed_ms = None;
                    rev_rec.note = None;
                }
                self.current_stage = FlowStageId::CodeReview;
                changed = true;
            } else if self.current_stage == FlowStageId::Cleanup && has_changes_requested {
                if let Some(cleanup_rec) = self.stages.get_mut(&FlowStageId::Cleanup) {
                    if cleanup_rec.status == FlowStageStatus::Active {
                        cleanup_rec.status = FlowStageStatus::Pending;
                        cleanup_rec.completed_ms = None;
                    }
                }
                if let Some(rev_rec) = self.stages.get_mut(&FlowStageId::CodeReview) {
                    if rev_rec.status != FlowStageStatus::Active {
                        rev_rec.status = FlowStageStatus::Active;
                        rev_rec.started_ms.get_or_insert(ts_ms);
                        rev_rec.completed_ms = None;
                    }
                }
                self.current_stage = FlowStageId::CodeReview;
                changed = true;
            } else if self.current_stage == FlowStageId::CodeReview {
                let _ = all_approved; // Stage 5 shows "Approved" banner; auto-advances on actual GitHub merge.
                if let Some(rev_rec) = self.stages.get_mut(&FlowStageId::CodeReview) {
                    if rev_rec.status != FlowStageStatus::Active {
                        rev_rec.status = FlowStageStatus::Active;
                        rev_rec.started_ms.get_or_insert(ts_ms);
                        rev_rec.completed_ms = None;
                        changed = true;
                    }
                }
            }
        }

        if self.current_stage != FlowStageId::Plan && self.waiting_for_answer {
            self.waiting_for_answer = false;
            changed = true;
        }
        if changed {
            self.updated_ms = ts_ms;
        }
        changed
    }
}
