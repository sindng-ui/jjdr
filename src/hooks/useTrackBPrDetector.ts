import { useEffect, useRef } from "react";
import {
  inspectPrForReviewRequest,
  isTauriRuntime,
} from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useFlowStore } from "../store/useFlowStore";
import { useUiStore } from "../store/useUiStore";
import { detectPrCreatedSignal } from "../utils/teamReviews";
import { normalizePath } from "../workers/dashboardLogic";

const MAX_INSPECTED_PRS = 500;

function markInspectedPr(set: Set<string>, key: string): void {
  set.add(key);
  while (set.size > MAX_INSPECTED_PRS) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/**
 * Track B PR Creation Detector:
 * Watches live terminal previews when Team Orchestration is enabled, detects `gh pr create`
 * completions, and delegates authoritative 3-stage verification (`author == me`, `OPEN`,
 * `!isDraft`, `createdAt <= 15m`, `prompted_pr_keys`) to Rust `inspect_pr_for_review_request`.
 * Zero work when Team Orchestration is disabled.
 */
export function useTrackBPrDetector() {
  // Deduplicate inspections within the current app session per (projectId, prNumber)
  const inspectedRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef<Set<string>>(new Set());
  // Skip redundant regex scans when a session's preview/status hasn't changed
  const lastCheckedSigRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let mounted = true;
    let prevAllSessions = useAppStore.getState().computed.allSessions;
    let prevHydrated = useAppStore.getState().hydrated;
    let prevTeamEnabled = useAppStore.getState().settings.team?.enabled ?? false;
    let prevTrackOutgoing =
      useAppStore.getState().settings.team?.track_outgoing_prs !== false;
    const prevSessionByAddr = new Map<string, (typeof prevAllSessions)[number]>();
    const prevPreviewByAddr = new Map<
      string,
      { lines: string[]; msg: string | null | undefined }
    >();

    const scanSessions = () => {
      const app = useAppStore.getState();
      if (
        !app.hydrated ||
        !(app.settings.team?.enabled ?? false) ||
        app.settings.team?.track_outgoing_prs === false ||
        app.settings.app_mode === "review_only"
      )
        return;
      const allSessions = app.computed.allSessions;
      const autoReviewJobsByWorktree = app.autoReviewJobsByWorktree;

      if (allSessions.length === 0) {
        lastCheckedSigRef.current.clear();
        prevSessionByAddr.clear();
        prevPreviewByAddr.clear();
        return;
      }

      const needsPrune =
        lastCheckedSigRef.current.size > allSessions.length ||
        prevPreviewByAddr.size > allSessions.length;
      const activeAddrs = needsPrune ? new Set<string>() : null;

      for (const session of allSessions) {
        if (!session.projectId || !session.worktreePath) continue;
        if (session.terminal.state !== "live") continue;
        if (activeAddrs) activeAddrs.add(session.address);

        if (prevSessionByAddr.get(session.address) === session) {
          continue;
        }
        prevSessionByAddr.set(session.address, session);

        const prevSnap = prevPreviewByAddr.get(session.address);
        if (
          prevSnap &&
          prevSnap.lines === session.previewLines &&
          prevSnap.msg === session.terminal.status?.msg
        ) {
          continue;
        }
        prevPreviewByAddr.set(session.address, {
          lines: session.previewLines,
          msg: session.terminal.status?.msg,
        });

        const tail = session.previewLines[session.previewLines.length - 1] ?? "";
        const sig = `${session.terminal.turn}|${session.terminal.status?.msg ?? ""}|${session.previewLines.length}|${tail}`;
        if (lastCheckedSigRef.current.get(session.address) === sig) {
          continue;
        }
        lastCheckedSigRef.current.set(session.address, sig);

        const normWt = normalizePath(session.worktreePath);
        // Never treat ephemeral reviewer worktrees (local or repoless `<owner>-<repo>-rev-pr<N>-<id>`) as authored PR creation
        if (autoReviewJobsByWorktree[normWt]) continue;
        if (/-rev-pr\d+-[a-z0-9]+(?:\/|$)/i.test(normWt)) continue;

        const signal = detectPrCreatedSignal(
          session.previewLines,
          session.terminal.status?.msg
        );
        if (!signal) continue;

        const dedupKey = `${session.projectId}#${signal.prNumber}`;
        if (
          inspectedRef.current.has(dedupKey) ||
          inFlightRef.current.has(dedupKey)
        ) {
          continue;
        }

        inFlightRef.current.add(dedupKey);
        const projectId = session.projectId;
        const worktreePath = session.worktreePath;

        void inspectPrForReviewRequest({
          projectId,
          worktreePath,
          prNumber: signal.prNumber,
          prUrlHint: signal.prUrl,
          manual: false,
        })
          .then((candidate) => {
            inFlightRef.current.delete(dedupKey);
            markInspectedPr(inspectedRef.current, dedupKey);
            if (!mounted || !candidate.eligible_for_auto_prompt) return;

            const ui = useUiStore.getState();
            const wtFlow = useFlowStore.getState().flowsByWorktree[normalizePath(worktreePath)];
            if (wtFlow?.autopilot?.enabled && wtFlow.autopilot.status === "running") return;
            // Avoid clobbering an already-open picker modal
            if (ui.reviewPickerTarget) return;
            ui.setPendingPrReviewPrompt(candidate);
          })
          .catch(() => {
            inFlightRef.current.delete(dedupKey);
            // Mark inspected to avoid hammering `gh` on non-repo or transient invalid PR numbers
            markInspectedPr(inspectedRef.current, dedupKey);
          });
      }

      if (
        activeAddrs &&
        (lastCheckedSigRef.current.size > activeAddrs.size ||
          prevPreviewByAddr.size > activeAddrs.size)
      ) {
        for (const addr of lastCheckedSigRef.current.keys()) {
          if (!activeAddrs.has(addr)) {
            lastCheckedSigRef.current.delete(addr);
            prevSessionByAddr.delete(addr);
            prevPreviewByAddr.delete(addr);
          }
        }
        for (const addr of prevPreviewByAddr.keys()) {
          if (!activeAddrs.has(addr)) {
            prevPreviewByAddr.delete(addr);
            prevSessionByAddr.delete(addr);
          }
        }
      }
    };

    scanSessions();
    const unsub = useAppStore.subscribe((state) => {
      const teamEnabled = state.settings.team?.enabled ?? false;
      const trackOutgoing = state.settings.team?.track_outgoing_prs !== false;
      if (prevTrackOutgoing && !trackOutgoing) {
        useUiStore.getState().setPendingPrReviewPrompt(null);
      }
      if (
        state.computed.allSessions !== prevAllSessions ||
        state.hydrated !== prevHydrated ||
        teamEnabled !== prevTeamEnabled ||
        trackOutgoing !== prevTrackOutgoing
      ) {
        prevAllSessions = state.computed.allSessions;
        prevHydrated = state.hydrated;
        prevTeamEnabled = teamEnabled;
        prevTrackOutgoing = trackOutgoing;
        scanSessions();
      }
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, []);
}
