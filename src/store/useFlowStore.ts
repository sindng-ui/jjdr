import { create } from "zustand";
import type {
  ActiveFlowWorkspace,
  FlowAutopilotCountdown,
  FlowAutopilotState,
  FlowCustomStageSpec,
  FlowPipelineConfigTarget,
  FlowPromoteTarget,
  FlowStageId,
  FlowState,
} from "../types/flow";
import { normalizePath } from "../workers/dashboardLogic";

export const MAX_TRACKED_FLOWS = 300;
const MAX_ZEN_AUTO_OPEN_STAMPS = 200;

function capStringMap(
  map: Record<string, string>,
  limit: number
): Record<string, string> {
  const keys = Object.keys(map);
  if (keys.length <= limit) return map;
  const next: Record<string, string> = {};
  for (const k of keys.slice(keys.length - limit)) {
    next[k] = map[k];
  }
  return next;
}

function isSamePipeline(
  a?: readonly FlowStageId[] | null,
  b?: readonly FlowStageId[] | null
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i += 1) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

function isSameCustomStages(
  a?: readonly FlowCustomStageSpec[] | null,
  b?: readonly FlowCustomStageSpec[] | null
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i += 1) {
    const ca = a![i];
    const cb = b![i];
    if (
      ca.id !== cb.id ||
      ca.label !== cb.label ||
      (ca.short_label ?? null) !== (cb.short_label ?? null) ||
      ca.mode !== cb.mode ||
      (ca.doc_file ?? null) !== (cb.doc_file ?? null) ||
      (ca.skill ?? null) !== (cb.skill ?? null) ||
      (ca.prompt_hint ?? null) !== (cb.prompt_hint ?? null) ||
      ca.allow_code_edits !== cb.allow_code_edits ||
      ca.skip_in_hotfix !== cb.skip_in_hotfix
    ) {
      return false;
    }
  }
  return true;
}

function isSameAutopilot(
  a?: FlowAutopilotState | null,
  b?: FlowAutopilotState | null
): boolean {
  const ea = Boolean(a?.enabled);
  const eb = Boolean(b?.enabled);
  if (ea !== eb) return false;
  const sa = a?.status ?? "off";
  const sb = b?.status ?? "off";
  if (sa !== sb) return false;
  if ((a?.pause_reason ?? null) !== (b?.pause_reason ?? null)) return false;
  if ((a?.pause_detail ?? null) !== (b?.pause_detail ?? null)) return false;
  if (Boolean(a?.auto_resumable) !== Boolean(b?.auto_resumable)) return false;
  if ((a?.self_review_fix_attempts ?? 0) !== (b?.self_review_fix_attempts ?? 0)) {
    return false;
  }
  if ((a?.review_requested_pr ?? null) !== (b?.review_requested_pr ?? null)) {
    return false;
  }
  return (a?.last_transition_ms ?? null) === (b?.last_transition_ms ?? null);
}

function isSameFlowState(a: FlowState | undefined, b: FlowState): boolean {
  if (!a) return false;
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.project_id !== b.project_id ||
    a.branch !== b.branch ||
    a.updated_ms !== b.updated_ms ||
    a.current_stage !== b.current_stage ||
    (a.preset ?? "full") !== (b.preset ?? "full") ||
    !isSamePipeline(a.pipeline, b.pipeline) ||
    !isSameCustomStages(a.custom_stages, b.custom_stages) ||
    !isSameAutopilot(a.autopilot, b.autopilot) ||
    a.waiting_for_answer !== b.waiting_for_answer ||
    (a.pr_number ?? null) !== (b.pr_number ?? null) ||
    (a.pr_url ?? null) !== (b.pr_url ?? null) ||
    a.goal !== b.goal
  ) {
    return false;
  }
  const ta = a.review_tracker;
  const tb = b.review_tracker;
  if (
    (ta?.current_round ?? 0) !== (tb?.current_round ?? 0) ||
    (ta?.request_count ?? 0) !== (tb?.request_count ?? 0) ||
    (ta?.feedback_count ?? 0) !== (tb?.feedback_count ?? 0) ||
    (ta?.fix_count ?? 0) !== (tb?.fix_count ?? 0) ||
    (ta?.events?.length ?? 0) !== (tb?.events?.length ?? 0) ||
    (ta?.events?.[ta.events.length - 1]?.id ?? "") !==
      (tb?.events?.[tb.events.length - 1]?.id ?? "")
  ) {
    return false;
  }
  const stageKeysA = Object.keys(a.stages);
  const stageKeysB = Object.keys(b.stages) as FlowStageId[];
  if (stageKeysA.length !== stageKeysB.length) return false;
  for (const key of stageKeysB) {
    const sa = a.stages[key];
    const sb = b.stages[key];
    if (
      !sa ||
      sa.status !== sb.status ||
      sa.doc_revision !== sb.doc_revision ||
      (sa.doc_updated_ms ?? null) !== (sb.doc_updated_ms ?? null) ||
      (sa.started_ms ?? null) !== (sb.started_ms ?? null) ||
      (sa.completed_ms ?? null) !== (sb.completed_ms ?? null) ||
      (sa.session_mode ?? null) !== (sb.session_mode ?? null) ||
      (sa.note ?? null) !== (sb.note ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function isOlderSnapshot(
  existing: FlowState | undefined,
  incoming: FlowState
): boolean {
  return Boolean(
    existing &&
      existing.id === incoming.id &&
      incoming.updated_ms < existing.updated_ms
  );
}

function capFlowsMap(
  map: Record<string, FlowState>
): Record<string, FlowState> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_TRACKED_FLOWS) return map;
  const sorted = keys.sort(
    (a, b) => (map[b]?.updated_ms ?? 0) - (map[a]?.updated_ms ?? 0)
  );
  const next: Record<string, FlowState> = {};
  for (const k of sorted.slice(0, MAX_TRACKED_FLOWS)) {
    next[k] = map[k];
  }
  return next;
}

export interface FlowStoreState {
  flowsByWorktree: Record<string, FlowState>;
  activeFlowWorkspace: ActiveFlowWorkspace | null;
  promoteFlowTarget: FlowPromoteTarget | null;
  flowArchiveModalOpen: boolean;
  pipelineConfigTarget: FlowPipelineConfigTarget | null;
  zenAutoOpenedStamps: Record<string, string>;
  autopilotCountdownByWt: Record<string, FlowAutopilotCountdown | undefined>;

  mergeScannedFlows: (
    scanned: Record<string, FlowState>,
    validNormWorktreePaths?: Set<string>
  ) => void;
  upsertFlow: (worktreePath: string, flow: FlowState) => void;
  removeFlow: (worktreePath: string) => void;
  removeFlows: (worktreePaths: string[]) => void;
  setActiveFlowWorkspace: (workspace: ActiveFlowWorkspace | null) => void;
  setViewingFlowStage: (stage: FlowStageId) => void;
  setFlowEditingDoc: (editing: boolean) => void;
  setFlowBrowseAllFiles: (browse: boolean) => void;
  bumpFlowDocVersion: (worktreePath?: string) => void;
  setPromoteFlowTarget: (target: FlowPromoteTarget | null) => void;
  setFlowArchiveModalOpen: (open: boolean) => void;
  setPipelineConfigTarget: (target: FlowPipelineConfigTarget | null) => void;
  markZenAutoOpened: (cardKey: string, stampToken: string) => void;
  clearZenAutoOpened: (cardKey: string) => void;
  setAutopilotCountdown: (
    worktreePath: string,
    countdown: FlowAutopilotCountdown | null
  ) => void;
}

export const useFlowStore = create<FlowStoreState>((set) => ({
  flowsByWorktree: {},
  activeFlowWorkspace: null,
  promoteFlowTarget: null,
  flowArchiveModalOpen: false,
  pipelineConfigTarget: null,
  zenAutoOpenedStamps: {},
  autopilotCountdownByWt: {},

  mergeScannedFlows: (scanned, validNormWorktreePaths) =>
    set((state) => {
      let changed = false;
      const next: Record<string, FlowState> = {};

      if (validNormWorktreePaths) {
        for (const [k, v] of Object.entries(state.flowsByWorktree)) {
          if (validNormWorktreePaths.has(k)) {
            next[k] = v;
          } else {
            changed = true;
          }
        }
      } else {
        Object.assign(next, state.flowsByWorktree);
      }

      for (const [rawKey, incoming] of Object.entries(scanned)) {
        const key = normalizePath(rawKey);
        const cur = next[key];
        if (isOlderSnapshot(cur, incoming)) continue;
        if (!isSameFlowState(cur, incoming)) {
          next[key] = incoming;
          changed = true;
        }
      }

      const clearActive = Boolean(
        validNormWorktreePaths &&
          state.activeFlowWorkspace &&
          !validNormWorktreePaths.has(
            normalizePath(state.activeFlowWorkspace.worktreePath)
          )
      );
      const clearPromote = Boolean(
        validNormWorktreePaths &&
          state.promoteFlowTarget &&
          !validNormWorktreePaths.has(
            normalizePath(state.promoteFlowTarget.worktreePath)
          )
      );

      if (!changed && !clearActive && !clearPromote) return state;
      return {
        ...(changed ? { flowsByWorktree: capFlowsMap(next) } : {}),
        ...(clearActive ? { activeFlowWorkspace: null } : {}),
        ...(clearPromote ? { promoteFlowTarget: null } : {}),
      };
    }),

  upsertFlow: (worktreePath, flow) =>
    set((state) => {
      const key = normalizePath(worktreePath);
      const existing = state.flowsByWorktree[key];
      if (isOlderSnapshot(existing, flow)) return state;
      if (isSameFlowState(existing, flow)) return state;
      return {
        flowsByWorktree: capFlowsMap({
          ...state.flowsByWorktree,
          [key]: flow,
        }),
      };
    }),

  removeFlow: (worktreePath) =>
    set((state) => {
      const key = normalizePath(worktreePath);
      const hadFlow = key in state.flowsByWorktree;
      const clearActive = Boolean(
        state.activeFlowWorkspace &&
          normalizePath(state.activeFlowWorkspace.worktreePath) === key
      );
      const clearPromote = Boolean(
        state.promoteFlowTarget &&
          normalizePath(state.promoteFlowTarget.worktreePath) === key
      );
      const hadCountdown = key in state.autopilotCountdownByWt;
      if (!hadFlow && !clearActive && !clearPromote && !hadCountdown) return state;
      const next = hadFlow ? { ...state.flowsByWorktree } : state.flowsByWorktree;
      if (hadFlow) delete next[key];
      const nextCountdowns = hadCountdown
        ? { ...state.autopilotCountdownByWt }
        : state.autopilotCountdownByWt;
      if (hadCountdown) delete nextCountdowns[key];
      return {
        ...(hadFlow ? { flowsByWorktree: next } : {}),
        ...(hadCountdown ? { autopilotCountdownByWt: nextCountdowns } : {}),
        ...(clearActive ? { activeFlowWorkspace: null } : {}),
        ...(clearPromote ? { promoteFlowTarget: null } : {}),
      };
    }),

  removeFlows: (worktreePaths) =>
    set((state) => {
      if (worktreePaths.length === 0) return state;
      const normSet = new Set(worktreePaths.map((p) => normalizePath(p)));
      let removedAny = false;
      const next: Record<string, FlowState> = {};
      for (const [k, v] of Object.entries(state.flowsByWorktree)) {
        if (normSet.has(k)) {
          removedAny = true;
        } else {
          next[k] = v;
        }
      }
      const clearActive = Boolean(
        state.activeFlowWorkspace &&
          normSet.has(normalizePath(state.activeFlowWorkspace.worktreePath))
      );
      const clearPromote = Boolean(
        state.promoteFlowTarget &&
          normSet.has(normalizePath(state.promoteFlowTarget.worktreePath))
      );
      let removedCountdowns = false;
      const nextCountdowns: Record<string, FlowAutopilotCountdown | undefined> = {};
      for (const [k, v] of Object.entries(state.autopilotCountdownByWt)) {
        if (normSet.has(k)) {
          removedCountdowns = true;
        } else {
          nextCountdowns[k] = v;
        }
      }
      if (!removedAny && !clearActive && !clearPromote && !removedCountdowns) return state;
      return {
        ...(removedAny ? { flowsByWorktree: next } : {}),
        ...(removedCountdowns ? { autopilotCountdownByWt: nextCountdowns } : {}),
        ...(clearActive ? { activeFlowWorkspace: null } : {}),
        ...(clearPromote ? { promoteFlowTarget: null } : {}),
      };
    }),

  setActiveFlowWorkspace: (workspace) =>
    set((state) =>
      state.activeFlowWorkspace === workspace
        ? state
        : { activeFlowWorkspace: workspace }
    ),

  setViewingFlowStage: (stage) =>
    set((state) => {
      if (!state.activeFlowWorkspace) return state;
      if (
        state.activeFlowWorkspace.viewingStage === stage &&
        !state.activeFlowWorkspace.browseAllFiles &&
        !state.activeFlowWorkspace.editingDoc
      ) {
        return state;
      }
      return {
        activeFlowWorkspace: {
          ...state.activeFlowWorkspace,
          viewingStage: stage,
          browseAllFiles: false,
          editingDoc: false,
        },
      };
    }),

  setFlowEditingDoc: (editing) =>
    set((state) => {
      if (!state.activeFlowWorkspace) return state;
      if (state.activeFlowWorkspace.editingDoc === editing) return state;
      return {
        activeFlowWorkspace: {
          ...state.activeFlowWorkspace,
          editingDoc: editing,
        },
      };
    }),

  setFlowBrowseAllFiles: (browse) =>
    set((state) => {
      if (!state.activeFlowWorkspace) return state;
      if (state.activeFlowWorkspace.browseAllFiles === browse) return state;
      return {
        activeFlowWorkspace: {
          ...state.activeFlowWorkspace,
          browseAllFiles: browse,
          editingDoc: false,
        },
      };
    }),

  bumpFlowDocVersion: (worktreePath) =>
    set((state) => {
      if (!state.activeFlowWorkspace) return state;
      if (
        worktreePath &&
        normalizePath(state.activeFlowWorkspace.worktreePath) !==
          normalizePath(worktreePath)
      ) {
        return state;
      }
      return {
        activeFlowWorkspace: {
          ...state.activeFlowWorkspace,
          docVersionTick: state.activeFlowWorkspace.docVersionTick + 1,
        },
      };
    }),

  setPromoteFlowTarget: (target) =>
    set((state) =>
      state.promoteFlowTarget === target ? state : { promoteFlowTarget: target }
    ),
  setFlowArchiveModalOpen: (open) =>
    set((state) =>
      state.flowArchiveModalOpen === open ? state : { flowArchiveModalOpen: open }
    ),
  setPipelineConfigTarget: (target) =>
    set((state) =>
      state.pipelineConfigTarget === target
        ? state
        : { pipelineConfigTarget: target }
    ),
  markZenAutoOpened: (cardKey, stampToken) =>
    set((state) => {
      if (state.zenAutoOpenedStamps[cardKey] === stampToken) return state;
      const next = { ...state.zenAutoOpenedStamps };
      delete next[cardKey];
      next[cardKey] = stampToken;
      return {
        zenAutoOpenedStamps: capStringMap(next, MAX_ZEN_AUTO_OPEN_STAMPS),
      };
    }),
  clearZenAutoOpened: (cardKey) =>
    set((state) => {
      if (!(cardKey in state.zenAutoOpenedStamps)) return state;
      const next = { ...state.zenAutoOpenedStamps };
      delete next[cardKey];
      return { zenAutoOpenedStamps: next };
    }),
  setAutopilotCountdown: (worktreePath, countdown) =>
    set((state) => {
      const key = normalizePath(worktreePath);
      if (!key) return state;
      const prev = state.autopilotCountdownByWt[key];
      if (!countdown) {
        if (!prev) return state;
        const next = { ...state.autopilotCountdownByWt };
        delete next[key];
        return { autopilotCountdownByWt: next };
      }
      if (
        prev &&
        prev.targetStage === countdown.targetStage &&
        prev.targetLabel === countdown.targetLabel &&
        prev.deadlineMs === countdown.deadlineMs &&
        prev.actionKind === countdown.actionKind
      ) {
        return state;
      }
      const next = { ...state.autopilotCountdownByWt, [key]: countdown };
      const keys = Object.keys(next);
      if (keys.length > MAX_TRACKED_FLOWS) {
        delete next[keys[0]];
      }
      return { autopilotCountdownByWt: next };
    }),
}));
