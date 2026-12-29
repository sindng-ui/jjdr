use std::collections::HashMap;

use uuid::Uuid;

use super::custom::{
    is_canonical_default_pipeline, sanitize_custom_stages, sanitize_project_pipeline,
    FlowCustomStageSpec,
};
use super::prompts::FlowPromptKind;
use super::registry::{
    next_stage_in_pipeline, preset_spec, resolve_stage_meta, sanitize_pipeline, stage_order_index,
    FlowDocRole, FlowStageKind, STAGE_NOTE_CREATING_PR, STAGE_NOTE_DRAFTING_PR,
    STAGE_NOTE_NO_CHANGES, STAGE_NOTE_WAITING_QUESTION,
};
use super::review_tracker::{FlowReviewEventKind, FlowReviewTracker};
use super::{
    normalize_legacy_stage_map, FlowPresetId, FlowSessionMode, FlowStageId, FlowStageRecord,
    FlowStageStatus, FlowState,
};

impl FlowState {
    /// Returns the active stage pipeline for this Flow, falling back to canonical `FlowStageId::ALL`.
    pub fn effective_pipeline(&self) -> Vec<FlowStageId> {
        match self.pipeline.as_deref() {
            Some(custom) if !custom.is_empty() => sanitize_pipeline(custom),
            _ => FlowStageId::ALL.to_vec(),
        }
    }

    /// Looks up the custom stage specification for `stage`, if it is a custom stage.
    pub fn custom_stage_spec(&self, stage: &FlowStageId) -> Option<&FlowCustomStageSpec> {
        match stage {
            FlowStageId::Custom(cid) => self.custom_stages.iter().find(|c| c.id == *cid),
            _ => None,
        }
    }

    /// Returns the markdown document filename for `stage` (built-in or custom DocGate).
    pub fn stage_doc_filename(&self, stage: &FlowStageId) -> Option<String> {
        if let Some(fname) = resolve_stage_meta(stage, &self.custom_stages).doc_filename {
            return Some(fname);
        }
        self.stages
            .get(stage)
            .and_then(|rec| rec.doc_file.clone())
            .filter(|f| super::registry::is_allowed_stage_doc(f))
    }

    pub fn new(project_id: String, branch: String, goal: String, ts_ms: u64) -> Self {
        Self::new_with_config(project_id, branch, goal, &[], &[], ts_ms)
    }

    pub fn new_with_config(
        project_id: String,
        branch: String,
        goal: String,
        custom_stages: &[FlowCustomStageSpec],
        project_pipeline: &[String],
        ts_ms: u64,
    ) -> Self {
        let trimmed_goal = goal.trim().to_string();
        let has_goal = !trimmed_goal.is_empty();
        let sanitized_custom = sanitize_custom_stages(custom_stages);
        let resolved_pipeline = sanitize_project_pipeline(project_pipeline, &sanitized_custom);
        let stored_pipeline = if resolved_pipeline.is_empty()
            || (sanitized_custom.is_empty() && is_canonical_default_pipeline(&resolved_pipeline))
        {
            None
        } else {
            Some(resolved_pipeline)
        };

        let mut state = Self {
            version: 1,
            id: Uuid::new_v4().to_string(),
            project_id,
            branch,
            goal: trimmed_goal,
            preset: FlowPresetId::Full,
            pipeline: stored_pipeline,
            custom_stages: sanitized_custom,
            current_stage: FlowStageId::Plan,
            stages: HashMap::new(),
            waiting_for_answer: false,
            pr_number: None,
            pr_url: None,
            review_tracker: FlowReviewTracker::default(),
            created_ms: ts_ms,
            updated_ms: ts_ms,
        };
        state.ensure_all_stages();
        if let Some(plan_rec) = state.stages.get_mut(&FlowStageId::Plan) {
            plan_rec.session_mode = Some(FlowSessionMode::SameSession);
            if has_goal {
                plan_rec.status = FlowStageStatus::Active;
                plan_rec.started_ms = Some(ts_ms);
            }
        }
        state
    }

    /// Applies updated project-level custom stages & pipeline safely onto an existing Flow:
    /// - Never deletes completed (`Done`) stage records or document metadata
    /// - Keeps the current active custom stage intact if it was removed from project settings
    pub fn apply_project_flow_config(
        &mut self,
        custom_stages: &[FlowCustomStageSpec],
        project_pipeline: &[String],
        ts_ms: u64,
    ) {
        let mut next_custom = sanitize_custom_stages(custom_stages);
        let mut next_pipeline = sanitize_project_pipeline(project_pipeline, &next_custom);

        // Preserve currently active custom stage if user removed it while a worktree is on it
        if let FlowStageId::Custom(ref cur_id) = self.current_stage {
            if !next_custom.iter().any(|c| c.id == *cur_id) {
                if let Some(existing) = self.custom_stages.iter().find(|c| c.id == *cur_id).cloned()
                {
                    next_custom.push(existing);
                }
            }
            if !next_pipeline.is_empty() && !next_pipeline.contains(&self.current_stage) {
                let insert_pos = next_pipeline.len().saturating_sub(1);
                next_pipeline.insert(insert_pos, self.current_stage.clone());
            }
        }

        // Also preserve specs for any custom stage that already has completed/doc history
        for prev in &self.custom_stages {
            let sid = FlowStageId::Custom(prev.id.clone());
            let has_history = self.stages.get(&sid).is_some_and(|rec| {
                rec.status == FlowStageStatus::Done
                    || rec.doc_updated_ms.is_some()
                    || rec.doc_revision > 0
            });
            if has_history && !next_custom.iter().any(|c| c.id == prev.id) {
                next_custom.push(prev.clone());
            }
        }

        self.custom_stages = next_custom;
        self.pipeline = if next_pipeline.is_empty()
            || (self.custom_stages.is_empty() && is_canonical_default_pipeline(&next_pipeline))
        {
            None
        } else {
            Some(next_pipeline)
        };
        self.ensure_all_stages();
        if self.preset != FlowPresetId::Full {
            let cur_preset = self.preset;
            self.apply_preset(cur_preset, ts_ms);
        }
        self.updated_ms = ts_ms;
    }

    pub fn apply_preset(&mut self, preset: FlowPresetId, ts_ms: u64) {
        self.ensure_all_stages();
        self.preset = preset;
        let spec = preset_spec(preset);
        let pipeline = self.effective_pipeline();
        let initial_stage = pipeline.first().cloned().unwrap_or(FlowStageId::Plan);

        for stage in &pipeline {
            let should_skip_custom = preset == FlowPresetId::Hotfix
                && self
                    .custom_stage_spec(stage)
                    .is_some_and(|c| c.skip_in_hotfix);
            let should_skip = spec.skipped_stages.contains(stage) || should_skip_custom;
            if let Some(rec) = self.stages.get_mut(stage) {
                if should_skip {
                    if rec.status == FlowStageStatus::Pending {
                        rec.status = FlowStageStatus::Skipped;
                        rec.completed_ms = Some(ts_ms);
                    }
                } else if self.current_stage == initial_stage
                    && rec.status == FlowStageStatus::Skipped
                {
                    rec.status = FlowStageStatus::Pending;
                    rec.completed_ms = None;
                }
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

    fn is_non_gate_doc_stage(&self, stage: &FlowStageId) -> bool {
        let meta = resolve_stage_meta(stage, &self.custom_stages);
        let stage_note = self.stages.get(stage).and_then(|r| r.note.as_deref());
        !meta.allows_doc_gate_promotion
            || (meta.doc_role == FlowDocRole::OptionalDraft
                && (self.pr_number.is_some() || stage_note == Some(STAGE_NOTE_CREATING_PR)))
    }

    /// Pure deterministic state transition for `flow_check_stage_doc`.
    /// Returns `true` only when `self` actually mutated and should be persisted.
    /// - `allow_mark_waiting`: only true on confirmed AI idle edge transitions (never on passive reads/polls).
    /// - `ai_running`: when true, clears stale `waiting_for_answer` and blocks marking waiting.
    pub fn apply_stage_doc_check(
        &mut self,
        stage: FlowStageId,
        non_empty: bool,
        mtime: Option<u64>,
        ts_ms: u64,
        allow_mark_waiting: bool,
        ai_running: bool,
    ) -> bool {
        self.apply_stage_doc_check_with_reason(
            stage,
            non_empty,
            mtime,
            ts_ms,
            allow_mark_waiting,
            ai_running,
            None,
        )
    }

    pub fn apply_stage_doc_check_with_reason(
        &mut self,
        stage: FlowStageId,
        non_empty: bool,
        mtime: Option<u64>,
        ts_ms: u64,
        allow_mark_waiting: bool,
        ai_running: bool,
        action_gate_waiting_reason: Option<&str>,
    ) -> bool {
        self.ensure_all_stages();
        let stage = stage.canonical();
        let mut cleared_waiting = false;
        if ai_running && self.waiting_for_answer {
            self.waiting_for_answer = false;
            self.updated_ms = ts_ms;
            cleared_waiting = true;
        }
        let meta = resolve_stage_meta(&stage, &self.custom_stages);
        let cur_status = self.stages.get(&stage).map(|r| r.status);

        // ActionGate stages (e.g., Build or custom ActionGate) have no mandatory doc:
        // - If AI is actively running, auto-revert stale AwaitingApproval back to Active and clear waiting notes.
        // - If AI stopped with a question or 0 code changes (`action_gate_waiting_reason`), stay Active + waiting_for_answer.
        // - Otherwise transition Active -> AwaitingApproval on confirmed idle edges (`allow_mark_waiting`).
        if meta.kind == FlowStageKind::ActionGate {
            if ai_running {
                let mut mutated = cleared_waiting;
                if let Some(rec) = self.stages.get_mut(&stage) {
                    if rec.status == FlowStageStatus::AwaitingApproval {
                        rec.status = FlowStageStatus::Active;
                        rec.completed_ms = None;
                        mutated = true;
                    }
                    if matches!(
                        rec.note.as_deref(),
                        Some(STAGE_NOTE_WAITING_QUESTION | STAGE_NOTE_NO_CHANGES)
                    ) {
                        rec.note = None;
                        mutated = true;
                    }
                }
                if mutated {
                    self.updated_ms = ts_ms;
                }
                return mutated;
            }
            if allow_mark_waiting && cur_status == Some(FlowStageStatus::Active) {
                if let Some(reason) = action_gate_waiting_reason
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let mut mutated = false;
                    if meta.allows_waiting_for_answer && !self.waiting_for_answer {
                        self.waiting_for_answer = true;
                        mutated = true;
                    }
                    if let Some(rec) = self.stages.get_mut(&stage) {
                        if rec.note.as_deref() != Some(reason) {
                            rec.note = Some(reason.to_string());
                            mutated = true;
                        }
                    }
                    if mutated {
                        self.updated_ms = ts_ms;
                    }
                    return mutated || cleared_waiting;
                }
                if let Some(rec) = self.stages.get_mut(&stage) {
                    rec.note = None;
                }
                self.mark_stage_awaiting_approval(stage, None, false, ts_ms);
                return true;
            }
            return cleared_waiting;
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
        // Non-gate docs (AppendLog, Summary) and OptionalDraft during 1-click PR creation
        // must never flip Active into AwaitingApproval.
        let is_non_gate = self.is_non_gate_doc_stage(&stage);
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
            return cleared_waiting;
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
                && !ai_running
                && allow_mark_waiting
                && meta.allows_waiting_for_answer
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
        cleared_waiting
    }

    pub fn ensure_all_stages(&mut self) {
        let promoted_from_five_stage = self.pr_number.is_some()
            && !self.stages.contains_key(&FlowStageId::CodeReview)
            && self.current_stage == FlowStageId::Pr;
        normalize_legacy_stage_map(&mut self.stages, Some(&self.current_stage), self.pr_number);
        if promoted_from_five_stage {
            self.current_stage = FlowStageId::CodeReview;
        }
        let mut required: Vec<FlowStageId> = FlowStageId::ALL.to_vec();
        for stage in self.effective_pipeline() {
            if !required.contains(&stage) {
                required.push(stage);
            }
        }
        for c in &self.custom_stages {
            let cid = FlowStageId::Custom(c.id.clone());
            if !required.contains(&cid) {
                required.push(cid);
            }
        }
        for stage in required {
            let doc_file = resolve_stage_meta(&stage, &self.custom_stages).doc_filename;
            self.stages
                .entry(stage)
                .and_modify(|rec| {
                    if rec.doc_file.is_none() && doc_file.is_some() {
                        rec.doc_file = doc_file.clone();
                    }
                })
                .or_insert_with(|| FlowStageRecord {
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
        let prev = self.current_stage.clone();
        let pipeline = self.effective_pipeline();

        if prev != target {
            if let Some(rec) = self.stages.get_mut(&prev) {
                if mark_current == FlowStageStatus::Done || mark_current == FlowStageStatus::Skipped
                {
                    rec.status = mark_current;
                    rec.completed_ms = Some(ts_ms);
                    rec.note = None;
                }
            }

            if let (Some(prev_idx), Some(target_idx)) = (
                stage_order_index(&pipeline, &prev),
                stage_order_index(&pipeline, &target),
            ) {
                if target_idx > prev_idx + 1 {
                    for mid in &pipeline[(prev_idx + 1)..target_idx] {
                        if let Some(rec) = self.stages.get_mut(mid) {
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
        self.jump_to_stage(target, FlowStageStatus::Skipped, ts_ms);
    }

    /// Jumps to `target`, marking uncompleted intermediate stages on forward jumps as
    /// either `Skipped` (default) or `Done` (when syncing left Flow state with right-terminal progress).
    pub fn jump_to_stage(
        &mut self,
        target: FlowStageId,
        intermediate_status: FlowStageStatus,
        ts_ms: u64,
    ) {
        self.ensure_all_stages();
        let target = target.canonical();
        let prev = self.current_stage.clone();
        let pipeline = self.effective_pipeline();
        let prev_idx = stage_order_index(&pipeline, &prev);
        let target_idx = stage_order_index(&pipeline, &target);
        let mark_mid = if intermediate_status == FlowStageStatus::Done {
            FlowStageStatus::Done
        } else {
            FlowStageStatus::Skipped
        };

        if let (Some(p_idx), Some(t_idx)) = (prev_idx, target_idx) {
            if t_idx > p_idx {
                for s in &pipeline[p_idx..t_idx] {
                    if let Some(rec) = self.stages.get_mut(s) {
                        if rec.status != FlowStageStatus::Done {
                            rec.status = mark_mid;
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

    /// Applies state transitions associated with preparing a stage prompt.
    /// Returns `true` when `self` was mutated and should be persisted.
    pub fn apply_prompt_dispatch(
        &mut self,
        kind: FlowPromptKind,
        target_stage: Option<FlowStageId>,
        mark_current: Option<FlowStageStatus>,
        session_mode: Option<FlowSessionMode>,
        ts_ms: u64,
    ) -> bool {
        let mut mutated = false;

        if let Some(target) = target_stage {
            let mark = mark_current.unwrap_or(FlowStageStatus::Done);
            self.transition_to(target.canonical(), mark, session_mode, ts_ms);
            mutated = true;
        } else if kind == FlowPromptKind::SyncStageDoc {
            self.ensure_all_stages();
            if let Some(rec) = self.stages.get_mut(&self.current_stage) {
                rec.status = FlowStageStatus::Active;
                if rec.doc_updated_ms.is_some() {
                    rec.started_ms = Some(ts_ms);
                } else {
                    rec.started_ms.get_or_insert(ts_ms);
                }
                rec.completed_ms = None;
            }
            self.waiting_for_answer = false;
            self.updated_ms = ts_ms;
            mutated = true;
        } else if matches!(
            kind,
            FlowPromptKind::PlanRevise
                | FlowPromptKind::SelfReviewFix
                | FlowPromptKind::CustomStageRevise
                | FlowPromptKind::CustomStage
        ) {
            self.mark_current_revise(ts_ms);
            mutated = true;
        }

        if matches!(kind, FlowPromptKind::PrCreate | FlowPromptKind::PrDraft) {
            self.ensure_all_stages();
            self.current_stage = FlowStageId::Pr;
            if let Some(pr_rec) = self.stages.get_mut(&FlowStageId::Pr) {
                pr_rec.status = FlowStageStatus::Active;
                pr_rec.started_ms = Some(ts_ms);
                pr_rec.completed_ms = None;
                pr_rec.note = Some(
                    if kind == FlowPromptKind::PrCreate {
                        STAGE_NOTE_CREATING_PR
                    } else {
                        STAGE_NOTE_DRAFTING_PR
                    }
                    .into(),
                );
            }
            self.waiting_for_answer = false;
            self.updated_ms = ts_ms;
            mutated = true;
        } else if kind == FlowPromptKind::CodeReviewFix {
            self.ensure_all_stages();
            self.current_stage = FlowStageId::CodeReview;
            if let Some(cr_rec) = self.stages.get_mut(&FlowStageId::CodeReview) {
                cr_rec.status = FlowStageStatus::Active;
                cr_rec.started_ms.get_or_insert(ts_ms);
                cr_rec.completed_ms = None;
                cr_rec.doc_revision = cr_rec.doc_revision.saturating_add(1);
            }
            self.waiting_for_answer = false;
            self.updated_ms = ts_ms;
            mutated = true;
        } else if kind == FlowPromptKind::PrSummary {
            self.ensure_all_stages();
            self.current_stage = FlowStageId::Cleanup;
            if let Some(cleanup_rec) = self.stages.get_mut(&FlowStageId::Cleanup) {
                cleanup_rec.status = FlowStageStatus::Active;
                cleanup_rec.started_ms.get_or_insert(ts_ms);
                cleanup_rec.completed_ms = None;
            }
            self.waiting_for_answer = false;
            self.updated_ms = ts_ms;
            mutated = true;
        }

        mutated
    }

    /// Updates stage record metadata after a user manually edits and saves a stage markdown document.
    pub fn apply_manual_doc_save(
        &mut self,
        stage: FlowStageId,
        filename: &str,
        updated_ms: u64,
        is_non_empty: bool,
        ts_ms: u64,
    ) {
        self.ensure_all_stages();
        let canonical = stage.canonical();
        let promotes_gate = !self.is_non_gate_doc_stage(&canonical);
        if let Some(rec) = self.stages.get_mut(&canonical) {
            rec.doc_file = Some(filename.into());
            rec.doc_updated_ms = Some(updated_ms);
            rec.doc_revision = rec.doc_revision.saturating_add(1);
            if promotes_gate && rec.status == FlowStageStatus::Active && is_non_empty {
                rec.status = FlowStageStatus::AwaitingApproval;
            }
        }
        self.waiting_for_answer = false;
        self.updated_ms = ts_ms;
    }

    /// Marks the Cleanup stage done before permanent archiving.
    pub fn mark_cleanup_done(&mut self, ts_ms: u64) {
        self.ensure_all_stages();
        if let Some(rec) = self.stages.get_mut(&FlowStageId::Cleanup) {
            rec.status = FlowStageStatus::Done;
            rec.completed_ms = Some(ts_ms);
        }
        self.current_stage = FlowStageId::Cleanup;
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
        // when a real PR exists at a merge-eligible stage, or the flow is already in Cleanup.
        let eligible_for_merge = (has_pr
            && resolve_stage_meta(&self.current_stage, &self.custom_stages).supports_passive_merge)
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
            let pipeline = self.effective_pipeline();
            let post_review_custom = if self.current_stage != FlowStageId::Cleanup {
                next_stage_in_pipeline(&pipeline, &FlowStageId::CodeReview)
                    .or_else(|| {
                        if !pipeline.contains(&FlowStageId::CodeReview) {
                            next_stage_in_pipeline(&pipeline, &FlowStageId::Pr)
                        } else {
                            None
                        }
                    })
                    .filter(|next| {
                        next.is_custom()
                            && self
                                .stages
                                .get(next)
                                .is_some_and(|r| r.status == FlowStageStatus::Pending)
                    })
            } else {
                None
            };
            if let Some(next_custom) = post_review_custom {
                if let Some(rec) = self.stages.get_mut(&next_custom) {
                    rec.status = FlowStageStatus::Pending;
                    rec.completed_ms = None;
                    rec.note = None;
                    changed = true;
                }
                if self.current_stage != next_custom {
                    self.current_stage = next_custom;
                    changed = true;
                }
            } else {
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
                let pipeline = self.effective_pipeline();
                let next_stage = next_stage_in_pipeline(&pipeline, &FlowStageId::Pr)
                    .unwrap_or(FlowStageId::CodeReview);
                if let Some(pr_rec) = self.stages.get_mut(&FlowStageId::Pr) {
                    pr_rec.status = FlowStageStatus::Done;
                    pr_rec.completed_ms = Some(ts_ms);
                    pr_rec.note = None;
                }
                if let Some(next_rec) = self.stages.get_mut(&next_stage) {
                    if next_stage.is_custom() {
                        next_rec.status = FlowStageStatus::Pending;
                    } else {
                        next_rec.status = FlowStageStatus::Active;
                        next_rec.started_ms.get_or_insert(ts_ms);
                    }
                    next_rec.completed_ms = None;
                    next_rec.note = None;
                }
                self.current_stage = next_stage;
                changed = true;
            } else if self.current_stage == FlowStageId::Cleanup
                && has_changes_requested
                && self.effective_pipeline().contains(&FlowStageId::CodeReview)
            {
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

        if !resolve_stage_meta(&self.current_stage, &self.custom_stages).allows_waiting_for_answer
            && self.waiting_for_answer
        {
            self.waiting_for_answer = false;
            changed = true;
        }
        if changed {
            self.updated_ms = ts_ms;
        }
        changed
    }
}
