import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import type { EnrichedSession } from "../types/domain";
import {
  ackAutoReviewJob,
  acknowledgeGeminiSession,
} from "../services/tauriBridge";
import { cardKeyForSession } from "./worktreeSessions";
import {
  computeSessionDigest,
  normalizePath,
} from "../workers/dashboardLogic";
import { incrementTodayClearedCount } from "./zenQueue";
import { recordZenRecapEvent } from "./zenRecap";
import { extractLiveActivityDigest } from "./liveDigest";
import { playZenStampSfx, readStoredZenSfxEnabled } from "./zenSound";

export interface AcknowledgeReadySessionOptions {
  playSfx?: boolean;
  incrementDailyCount?: boolean;
  showFeedbackToast?: boolean;
  toastLabel?: string;
}

export interface AcknowledgeReadySessionResult {
  cardKey: string;
  stampKey: string;
  autoReviewAcked: boolean;
  nextClearedToday?: number;
}

/**
 * Computes the unique ready/action stamp for a session card so explicit user
 * acknowledgments do not resurface at the exact same turn/status/digest.
 */
export function computeSessionReadyStamp(s: EnrichedSession): string {
  const digest = computeSessionDigest(s.terminal, s.previewLines);
  const st = s.terminal.status?.state ?? "";
  const statusMs = st === "blocked" ? `:${s.terminal.status_ms ?? 0}` : "";
  return `${s.address}:${s.terminal.turn}:${st}${statusMs}:${digest}`;
}

/**
 * Shared "완료 확인 / Zen 도장 찍기" handler used by both Zen Inbox and Radar.
 * Persists acknowledgment in AppStore/Gemini/Auto-Review, records Daily Recap,
 * increments the daily counter, and optionally plays stamp SFX + feedback toast.
 */
export function acknowledgeReadySession(
  session: EnrichedSession,
  options: AcknowledgeReadySessionOptions = {}
): AcknowledgeReadySessionResult {
  const cardKey = cardKeyForSession(session);
  const digest = computeSessionDigest(session.terminal, session.previewLines);
  const stampKey = computeSessionReadyStamp(session);
  const normWtPath = normalizePath(session.worktreePath);

  const app = useAppStore.getState();
  app.acknowledgeSession(session.address, session.terminal.turn, digest);
  void acknowledgeGeminiSession(session.address).catch(() => {});

  const labeledReqId = session.terminal.labels["jjdr.request_id"]?.trim();
  const autoJob =
    (labeledReqId
      ? app.autoReviewJobs.find((j) => j.request_id === labeledReqId)
      : undefined) ??
    app.autoReviewJobsByWorktree[normWtPath] ??
    app.autoReviewJobs.find(
      (j) => j.terminal_address === session.address && j.phase !== "acked"
    );
  let autoReviewAcked = false;
  if (autoJob && autoJob.phase !== "acked") {
    autoReviewAcked = true;
    app.markAutoReviewAcking(normWtPath);
    void ackAutoReviewJob(autoJob.request_id).catch((err) => {
      useAppStore.getState().clearAutoReviewAcking(normWtPath);
      useUiStore.getState().showToast(String(err), "error", 3800);
      console.warn("[sessionAck] ackAutoReviewJob failed:", autoJob.request_id, err);
    });
  }

  const ui = useUiStore.getState();
  ui.dismissZenCardStamp(cardKey, stampKey);
  ui.recordZenAcked(cardKey);

  const meta = app.worktreeMeta[normWtPath];
  recordZenRecapEvent({
    kind: "cleared",
    cardKey,
    worktreePath: session.worktreePath,
    projectId: session.projectId,
    projectName: session.projectName,
    projectColor: session.projectColor,
    branch: session.branch,
    displayName: meta?.display_name ?? undefined,
    note: meta?.note ?? undefined,
    addedLines: session.worktree?.added_lines,
    deletedLines: session.worktree?.deleted_lines,
    isMerged: session.worktree?.is_merged,
    summary:
      (session.liveDigest !== undefined
        ? session.liveDigest
        : extractLiveActivityDigest(
            session.previewLines,
            session.terminal.status?.msg
          )) || "",
  });

  let nextClearedToday: number | undefined;
  if (options.incrementDailyCount !== false) {
    nextClearedToday = incrementTodayClearedCount();
  }

  if (options.playSfx !== false) {
    playZenStampSfx(readStoredZenSfxEnabled());
  }

  if (options.showFeedbackToast) {
    const label =
      options.toastLabel?.trim() ||
      meta?.display_name?.trim() ||
      session.branch ||
      session.terminal.name ||
      session.address;
    ui.showToast(`"${label}" 완료 확인됨`, "success", 1800);
  }

  return {
    cardKey,
    stampKey,
    autoReviewAcked,
    nextClearedToday,
  };
}
