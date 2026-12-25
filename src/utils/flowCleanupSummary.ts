import type { FlowState } from "../types/flow";

const FLOW_CLEANUP_PREFS_KEY = "jjdr.flow_cleanup_prefs.v1";

export type FlowCleanupActionMode =
  | "delete_worktree"
  | "close_flow_only"
  | "keep_all";

export interface FlowCleanupPrefs {
  exportBundle: boolean;
  includeReadme: boolean;
  saveArchive: boolean;
  cleanupMode: FlowCleanupActionMode;
}

const DEFAULT_CLEANUP_PREFS: FlowCleanupPrefs = {
  exportBundle: false,
  includeReadme: true,
  saveArchive: true,
  cleanupMode: "delete_worktree",
};

function sanitizeSlugSegment(raw: string, maxLen = 44): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return cleaned || "flow";
}

/**
 * Generates a clean, single-segment PR archive folder name for `<repo>/docs/pr-archive/`.
 * Example: `PR-42_feat-oauth-refresh` or `2026-12-25_feat-oauth-refresh`.
 */
export function suggestPrArchiveFolderName(
  flow: Pick<FlowState, "pr_number" | "branch" | "created_ms">
): string {
  const slug = sanitizeSlugSegment(flow.branch, 44);
  if (flow.pr_number != null && flow.pr_number > 0) {
    return `PR-${flow.pr_number}_${slug}`.slice(0, 64);
  }
  const dt = new Date(flow.created_ms || Date.now());
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}_${slug}`.slice(0, 64);
}

/**
 * Builds a concise Markdown completion summary for Slack / team share / weekly reports.
 */
export function buildPrCompletionClipboardSummary(
  flow: Pick<FlowState, "pr_number" | "pr_url" | "branch" | "goal" | "review_tracker">,
  opts?: { prUrl?: string | null; isMerged?: boolean }
): string {
  const prUrl = opts?.prUrl ?? flow.pr_url ?? null;
  const headerTag = flow.pr_number != null ? `[PR #${flow.pr_number}]` : `[${flow.branch}]`;
  const title = flow.goal.trim() || flow.branch;
  const lines: string[] = [`${headerTag} ${title}`];
  if (prUrl) {
    lines.push(`- PR: ${prUrl}`);
  }
  lines.push(`- Branch: \`${flow.branch}\` (${opts?.isMerged ? "Merged" : "Open"})`);

  const tracker = flow.review_tracker;
  if (
    tracker &&
    (tracker.request_count > 0 || tracker.feedback_count > 0 || tracker.fix_count > 0)
  ) {
    lines.push(
      `- Code Review: Round ${tracker.current_round} (요청 ${tracker.request_count}회 · 피드백 ${tracker.feedback_count}건 · 반영 ${tracker.fix_count}회)`
    );
  }
  return lines.join("\n");
}

/**
 * Formats long-running Stage 5 Code Review elapsed duration clearly (minutes -> hours -> days).
 */
export function formatCodeReviewAgeLabel(
  startedMs: number | null | undefined,
  nowMs: number
): string {
  if (!startedMs || startedMs <= 0) return "방금 시작";
  const diffMs = Math.max(0, nowMs - startedMs);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "방금 시작";
  if (mins < 60) return `${mins}분 경과`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}시간 경과`;
  const days = Math.floor(hours / 24) + 1;
  return `${days}일차`;
}

export function readFlowCleanupPrefs(): FlowCleanupPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_CLEANUP_PREFS;
    }
    const raw = window.localStorage.getItem(FLOW_CLEANUP_PREFS_KEY);
    if (!raw) return DEFAULT_CLEANUP_PREFS;
    const parsed = JSON.parse(raw) as Partial<FlowCleanupPrefs>;
    const mode = parsed.cleanupMode;
    const validMode: FlowCleanupActionMode =
      mode === "delete_worktree" || mode === "close_flow_only" || mode === "keep_all"
        ? mode
        : DEFAULT_CLEANUP_PREFS.cleanupMode;
    return {
      exportBundle:
        typeof parsed.exportBundle === "boolean"
          ? parsed.exportBundle
          : DEFAULT_CLEANUP_PREFS.exportBundle,
      includeReadme:
        typeof parsed.includeReadme === "boolean"
          ? parsed.includeReadme
          : DEFAULT_CLEANUP_PREFS.includeReadme,
      saveArchive:
        typeof parsed.saveArchive === "boolean"
          ? parsed.saveArchive
          : DEFAULT_CLEANUP_PREFS.saveArchive,
      cleanupMode: validMode,
    };
  } catch {
    return DEFAULT_CLEANUP_PREFS;
  }
}

export function writeFlowCleanupPrefs(prefs: FlowCleanupPrefs): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(FLOW_CLEANUP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}
