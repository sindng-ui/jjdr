import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  FileDiff,
  FileText,
  Trash2,
  Users,
} from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { formatElapsed } from "../../utils/format";
import { normalizePath } from "../../workers/dashboardLogic";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  inspectPrForReviewRequest,
  openExternalUrl,
  readTextFile,
} from "../../services/tauriBridge";
import { normalizePrNumber, normalizePrUrl } from "../../utils/missionDetector";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";
import {
  getCanonicalWorktreeBranch,
  resolveWorktreePrBadge,
  selectWorktreeMatchedOpenPr,
} from "../../utils/worktreePrBadge";
import { selectCanonicalWorktreeAuthoredReview } from "../../utils/worktreeReviewStatus";
import { buildZenHeroBriefing, type ZenHeroTone } from "../../utils/zenHeroBriefing";
import { selectSessionByAddressInBucket } from "../../utils/zenBucketSelectors";
import { QuickReplyBar } from "../shared/QuickReplyBar";
import { AuthorReviewStatusBar } from "../team/AuthorReviewStatusBar";
import { FlowZenGateBanner } from "../flow/FlowZenGateBanner";
import { ZenPebbleStampStub } from "./ZenPebbleStampStub";

const INK_SPARK_VECTORS: ReadonlyArray<readonly [number, number]> = [
  [-58, -32],
  [58, -28],
  [-70, 12],
  [68, 16],
  [-28, -46],
  [30, 44],
  [-48, 36],
  [46, -42],
];

const NARROW_LAYOUT_THRESHOLD_PX = 560;
const STUB_WIDTH_PX = 142;

const TONE_PALETTE: Record<
  ZenHeroTone,
  { fg: string; soft: string; border: string }
> = {
  approval: {
    fg: "var(--action-fg)",
    soft: "var(--action-soft)",
    border: "var(--action-border)",
  },
  needs_input: {
    fg: "var(--action-fg)",
    soft: "var(--action-soft)",
    border: "var(--action-border)",
  },
  auto_review: {
    fg: "var(--accent)",
    soft: "var(--accent-soft)",
    border: "var(--accent-border)",
  },
  merged: {
    fg: "var(--accent)",
    soft: "var(--accent-soft)",
    border: "var(--accent-border)",
  },
  ready: {
    fg: "var(--ready-fg)",
    soft: "var(--ready-soft)",
    border: "var(--ready-border)",
  },
};

interface ZenHeroCardProps {
  session: EnrichedSession;
  queueIndex: number;
  queueTotal: number;
  remainingCount: number;
  enterAnimClass: string;
  exitAnimClass: string;
  stampLabel: string | null;
  thumpActive: boolean;
  stubTearActive: boolean;
  stampPulseNonce: number;
  onPrimaryAction: () => void;
  onSkip?: () => void;
  onOpenDiff?: () => void;
  onDismissMerged?: () => void;
}

/**
 * Z1 Zen Pebble Slip Hero Card (Zero-Blur, 0-idle CPU, O(1) store selectors):
 * - Sculpted 32px pebble squircle with subtle top-left radial state mist.
 * - Left-top 32px tabular-nums #PR anchor (clean circular state orb when no PR).
 * - Direct breathing briefing + adaptive contextual work pills + soft capsule QuickReply.
 * - Integrated perforated right stamp stub with rotary punch & tear-off choreography.
 */
export const ZenHeroCard = React.memo(function ZenHeroCard({
  session,
  queueIndex,
  queueTotal,
  remainingCount,
  enterAnimClass,
  exitAnimClass,
  stampLabel,
  thumpActive,
  stubTearActive,
  stampPulseNonce,
  onPrimaryAction,
  onSkip,
  onOpenDiff,
  onDismissMerged,
}: ZenHeroCardProps) {
  const normWtPath = normalizePath(session.worktreePath);
  const isMain = Boolean(session.worktree?.is_main);
  const effectiveBranch = getCanonicalWorktreeBranch(session);
  const cardMeta = useAppStore((s) => s.worktreeMeta[normWtPath]);
  const autoReviewJob = useAppStore(
    (s) => s.autoReviewJobsByWorktree[normWtPath]
  );
  const teamEnabled = useAppStore((s) => s.settings.team?.enabled ?? false);
  const matchedOpenPr = useAppStore((s) =>
    selectWorktreeMatchedOpenPr(
      isMain,
      session.projectId,
      effectiveBranch,
      s.worktreeMeta[normWtPath],
      s.myOpenPrs,
      s.myOpenPrByProjectBranch
    )
  );
  const isAutoReview =
    Boolean(autoReviewJob) || isAutoReviewWorktreePath(session.worktreePath);
  const resolvedBadge = useMemo(
    () =>
      resolveWorktreePrBadge({
        isMain,
        worktreePath: session.worktreePath,
        titleText: "",
        cardMeta,
        matchedOpenPr,
      }),
    [isMain, session.worktreePath, cardMeta, matchedOpenPr]
  );
  const authoredReview = useAppStore((s) => {
    if (
      isMain ||
      isAutoReview ||
      !s.settings.team?.enabled ||
      s.settings.team?.track_outgoing_prs === false
    ) {
      return null;
    }
    const meta = s.worktreeMeta[normWtPath];
    const manualPr = normalizePrNumber(meta?.pr_number);
    if (meta?.pr_badge_hidden && manualPr === null) return null;
    const liveMatchedOpenPr = selectWorktreeMatchedOpenPr(
      isMain,
      session.projectId,
      effectiveBranch,
      meta,
      s.myOpenPrs,
      s.myOpenPrByProjectBranch
    );
    const exactPr = manualPr ?? normalizePrNumber(liveMatchedOpenPr?.pr_number);
    const liveProject = session.projectId
      ? s.projects.find((p) => p.id === session.projectId) ?? null
      : null;
    return selectCanonicalWorktreeAuthoredReview(s, {
      isMain,
      isAutoReview,
      project: liveProject,
      branch: effectiveBranch,
      prNumber: exactPr,
      prUrl: meta?.pr_url ?? liveMatchedOpenPr?.pr_url ?? null,
      expectedRepoUrl: liveMatchedOpenPr?.repo_url ?? null,
      prBadgeHidden: meta?.pr_badge_hidden,
      hasManualPr: manualPr !== null,
      exactPrNumber: exactPr,
    });
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);

  // Zero-reflow ResizeObserver reading contentRect.width to switch stub smoothly
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w <= 0) return;
      const next = w < NARROW_LAYOUT_THRESHOLD_PX;
      setNarrow((prev) => (prev === next ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const resolvedPr = useMemo(
    () => ({
      prNumber:
        autoReviewJob?.pr_number ??
        resolvedBadge?.prNumber ??
        (authoredReview
          ? normalizePrNumber(authoredReview.request.pr_number)
          : null),
      prUrl:
        autoReviewJob?.pr_url ??
        resolvedBadge?.prUrl ??
        (authoredReview ? normalizePrUrl(authoredReview.request.pr_url) : null),
    }),
    [autoReviewJob, resolvedBadge, authoredReview]
  );

  const liveSession =
    useAppStore((s) =>
      selectSessionByAddressInBucket(
        s.computed.byBucket[
          session.bucket === "needs_you" ? "needs_you" : "ready"
        ],
        session.address
      )
    ) ?? session;

  const briefing = useMemo(
    () =>
      buildZenHeroBriefing({
        session: liveSession,
        cardMeta,
        autoReviewJob,
        resolvedPr,
      }),
    [liveSession, cardMeta, autoReviewJob, resolvedPr]
  );

  const handleOpenPr = useCallback(() => {
    if (!briefing.prUrl) return;
    void openExternalUrl(briefing.prUrl);
  }, [briefing.prUrl]);

  const handleOpenReviewMarkdown = useCallback(async () => {
    if (!autoReviewJob?.report_path) return;
    try {
      await readTextFile(autoReviewJob.report_path);
      useUiStore.getState().setMarkdownViewerTarget({
        absolutePath: autoReviewJob.report_path,
        relativePath: `.jjdr-review/pr-${autoReviewJob.pr_number}.md`,
        projectName: autoReviewJob.project_name || session.projectName,
        rootPath: autoReviewJob.worktree_path || session.worktreePath,
      });
    } catch {
      useUiStore
        .getState()
        .showToast(
          "리뷰 MD 파일이 아직 생성되지 않았습니다. 우측 터미널 출력을 확인해 주세요.",
          "info"
        );
    }
  }, [autoReviewJob, session.projectName, session.worktreePath]);

  const handleRequestTeamReview = useCallback(async () => {
    if (!session.projectId || briefing.prNumber === null) return;
    try {
      const candidate = await inspectPrForReviewRequest({
        projectId: session.projectId,
        worktreePath: session.worktreePath,
        prNumber: briefing.prNumber,
        prUrlHint: briefing.prUrl,
        manual: true,
      });
      if (!candidate.eligible_for_auto_prompt) {
        useUiStore
          .getState()
          .showToast(
            `PR #${briefing.prNumber} cannot be reviewed (${
              candidate.skip_reason ?? "not open"
            }).`,
            "info"
          );
        return;
      }
      useUiStore
        .getState()
        .setReviewPickerTarget({ candidate, maxReviewers: 4 });
    } catch (err) {
      useUiStore
        .getState()
        .showToast(
          `Failed to inspect PR #${briefing.prNumber}: ${String(err)}`,
          "error"
        );
    }
  }, [
    session.projectId,
    session.worktreePath,
    briefing.prNumber,
    briefing.prUrl,
  ]);

  const palette = TONE_PALETTE[briefing.tone];
  const tabCount = session.worktreeSessionCount ?? 1;
  const isApproval = briefing.tone === "approval";
  const showReviewMd = Boolean(autoReviewJob?.report_path);
  const showRequestReview = Boolean(
    teamEnabled &&
      !autoReviewJob &&
      session.projectId &&
      briefing.prNumber !== null
  );
  const showDiff = Boolean(briefing.hasDiff && onOpenDiff);
  const showDismiss = Boolean(briefing.canDismissMerged && onDismissMerged);
  const hasAnyTool =
    showReviewMd ||
    Boolean(briefing.autoReviewAuthor) ||
    showDiff ||
    showRequestReview ||
    showDismiss;

  const leftMistBackground = `radial-gradient(62% 72% at 6% 4%, ${palette.soft} 0%, transparent 70%), var(--card-bg)`;

  return (
    <div
      ref={stageRef}
      className="relative w-full max-w-[664px] flex items-center justify-center py-4 px-1"
    >
      {/* Subtle single pebble depth shadow underneath when more cards are queued */}
      {remainingCount >= 1 && (
        <div
          title={`${remainingCount} more queued underneath`}
          className="pointer-events-none absolute inset-x-7 top-6 bottom-1 rounded-[32px]"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
            opacity: 0.42,
          }}
        />
      )}

      {/* Unified Z1 Pebble Slip */}
      <div
        className={`relative w-full rounded-[32px] overflow-visible select-none flex ${
          narrow ? "flex-col" : "flex-row"
        } ${enterAnimClass} ${exitAnimClass} ${
          thumpActive ? "zen-pebble-recoil" : ""
        }`}
        style={{
          background: "var(--card-bg)",
          border: `1px solid ${
            isApproval ? "var(--action-border)" : "var(--card-border)"
          }`,
          boxShadow: "var(--stage-shadow)",
        }}
      >
        {/* Deep 26px Sculptural Semicircular Perforation Notches (outer half clipped for razor-sharp seam) */}
        {!narrow ? (
          <>
            <div
              className="zen-pebble-notch"
              style={{
                top: "-14px",
                right: `${STUB_WIDTH_PX - 13}px`,
                clipPath: "inset(13px 0 0 0)",
              }}
            />
            <div
              className="zen-pebble-notch"
              style={{
                bottom: "-14px",
                right: `${STUB_WIDTH_PX - 13}px`,
                clipPath: "inset(0 0 13px 0)",
              }}
            />
          </>
        ) : (
          <>
            <div
              className="zen-pebble-notch"
              style={{
                left: "-14px",
                bottom: "103px",
                clipPath: "inset(0 0 0 13px)",
              }}
            />
            <div
              className="zen-pebble-notch"
              style={{
                right: "-14px",
                bottom: "103px",
                clipPath: "inset(0 13px 0 0)",
              }}
            />
          </>
        )}

        {/* Center Red Rounded Double-Border Stamp Slam Overlay */}
        {stampLabel && (
          <div
            className="pointer-events-none absolute top-0 left-0 z-30"
            style={
              narrow
                ? { right: 0, bottom: "116px" }
                : { right: `${STUB_WIDTH_PX}px`, bottom: 0 }
            }
          >
            <div
              className="zen-pebble-shock-ring absolute left-1/2 top-1/2 w-24 h-24 rounded-full"
              style={{ border: "2.5px solid #fb4d67" }}
            />
            <div
              className="zen-pebble-stamp-mark absolute left-1/2 top-1/2 px-7 py-2.5 rounded-full font-mono-code font-black text-2xl sm:text-3xl tracking-[0.2em] whitespace-nowrap"
              style={{
                color: "#fb4d67",
                border: "3.5px solid #fb4d67",
                background: "var(--modal-bg)",
                boxShadow:
                  "inset 0 0 0 2.5px var(--modal-bg), inset 0 0 0 4.5px #fb4d67",
              }}
            >
              ✓ {stampLabel}
            </div>
            {INK_SPARK_VECTORS.map(([sx, sy], idx) => (
              <span
                key={`ink-${idx}`}
                className="zen-ink-spark absolute left-1/2 top-1/2 w-1.5 h-1.5 rounded-full"
                style={
                  {
                    background: "#fb4d67",
                    "--sx": `${sx}px`,
                    "--sy": `${sy}px`,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        )}

        {/* Left Main Zen Monolith Body */}
        <div
          className="relative flex-1 min-w-0 overflow-hidden"
          style={{
            background: leftMistBackground,
            borderRadius: narrow ? "32px 32px 0 0" : "32px 0 0 32px",
          }}
        >
          <div className="relative z-10 p-6 sm:p-7 space-y-4">
            {/* Row 1: Giant #PR Left Anchor + Clean Context & Dominant Title */}
            <div className="flex items-center gap-3.5 min-w-0">
              {briefing.prNumber !== null ? (
                briefing.prUrl ? (
                  <button
                    type="button"
                    onClick={handleOpenPr}
                    title={`Open PR #${briefing.prNumber} in browser (${briefing.prUrl})`}
                    className="shrink-0 flex flex-col items-start justify-center px-3.5 py-2 rounded-[22px] cursor-pointer transition-opacity hover:opacity-90"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--accent-border)",
                    }}
                  >
                    <span
                      className="inline-flex items-center gap-1 text-[10px] font-mono-code font-bold tracking-widest uppercase leading-none"
                      style={{ color: "var(--accent)" }}
                    >
                      <span>PR</span>
                      <ExternalLink className="w-2.5 h-2.5 opacity-85" />
                    </span>
                    <div
                      className="font-mono-code font-black leading-none mt-1 flex items-baseline gap-0.5 tabular-nums"
                      style={{ color: "var(--text-primary)" }}
                    >
                      <span
                        className="text-lg font-bold"
                        style={{ color: "var(--accent)" }}
                      >
                        #
                      </span>
                      <span className="text-[30px] sm:text-[32px] tracking-tight">
                        {briefing.prNumber}
                      </span>
                    </div>
                  </button>
                ) : (
                  <div
                    className="shrink-0 flex flex-col items-start justify-center px-3.5 py-2 rounded-[22px]"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--accent-border)",
                    }}
                    title={`PR #${briefing.prNumber}`}
                  >
                    <span
                      className="text-[10px] font-mono-code font-bold tracking-widest uppercase leading-none"
                      style={{ color: "var(--accent)" }}
                    >
                      PR
                    </span>
                    <div
                      className="font-mono-code font-black leading-none mt-1 flex items-baseline gap-0.5 tabular-nums"
                      style={{ color: "var(--text-primary)" }}
                    >
                      <span
                        className="text-lg font-bold"
                        style={{ color: "var(--accent)" }}
                      >
                        #
                      </span>
                      <span className="text-[30px] sm:text-[32px] tracking-tight">
                        {briefing.prNumber}
                      </span>
                    </div>
                  </div>
                )
              ) : (
                <div
                  className="shrink-0 w-14 h-14 rounded-full flex items-center justify-center"
                  style={{
                    background: palette.soft,
                    border: `1px solid ${palette.border}`,
                  }}
                  title={briefing.stateLabel}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full"
                    style={{ background: palette.fg }}
                  />
                </div>
              )}

              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0"
                      style={{
                        background: palette.soft,
                        color: palette.fg,
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ background: palette.fg }}
                      />
                      {briefing.stateLabel}
                    </span>
                    <span
                      className="inline-flex items-center gap-1.5 font-semibold truncate"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: session.projectColor }}
                      />
                      <span className="truncate">{session.projectName}</span>
                    </span>
                  </div>
                  <span
                    className="text-[11px] font-mono-code tabular-nums shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {session.agentLabel}
                    {tabCount > 1 ? `+${tabCount - 1}` : ""} ·{" "}
                    {formatElapsed(liveSession.elapsedMs)}
                  </span>
                </div>

                <h2
                  className="text-lg sm:text-[20px] font-extrabold tracking-tight leading-snug truncate"
                  style={{ color: "var(--text-primary)" }}
                  title={
                    briefing.subline
                      ? `${briefing.title} (${briefing.subline})`
                      : briefing.title
                  }
                >
                  {briefing.title}
                </h2>

                {briefing.subline && (
                  <div
                    className="text-xs font-mono-code truncate"
                    style={{ color: "var(--text-muted)" }}
                    title={session.worktreePath}
                  >
                    {briefing.subline}
                  </div>
                )}
              </div>
            </div>

            {/* Row 2: Serene Direct Briefing (Mono pill ONLY for permission commands) */}
            <div
              className={`text-[13.5px] leading-relaxed whitespace-pre-wrap break-words max-h-32 overflow-y-auto ${
                briefing.isCommandStyle
                  ? "font-mono-code px-4 py-2.5 rounded-2xl"
                  : ""
              }`}
              style={
                briefing.isCommandStyle
                  ? {
                      background: "var(--input-bg)",
                      border: `1px solid ${palette.border}`,
                      color: "var(--text-primary)",
                    }
                  : { color: "var(--text-secondary)" }
              }
            >
              {briefing.summaryText}
            </div>

            {/* Row 3: Adaptive Contextual Work Pills + Authored Reviewer Strip + Capsule QuickReply */}
            <div className="pt-0.5 space-y-2.5">
              {hasAnyTool && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {showReviewMd && (
                    <button
                      type="button"
                      onClick={() => void handleOpenReviewMarkdown()}
                      className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold cursor-pointer shrink-0"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                        borderColor: "var(--accent-border)",
                      }}
                      title="Open AI Auto-Review report in built-in Markdown Viewer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Review MD</span>
                    </button>
                  )}

                  {briefing.autoReviewAuthor && (
                    <span
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-mono-code shrink-0"
                      style={{
                        background: briefing.autoReviewVerified
                          ? "var(--ready-soft)"
                          : "var(--pill-bg)",
                        color: briefing.autoReviewVerified
                          ? "var(--ready-fg)"
                          : "var(--text-secondary)",
                      }}
                    >
                      {briefing.autoReviewVerified && (
                        <Check className="w-3 h-3 stroke-[2.5]" />
                      )}
                      <span>
                        {briefing.autoReviewVerified ? "GitHub · " : "by "}@
                        {briefing.autoReviewAuthor}
                      </span>
                    </span>
                  )}

                  {showDiff && onOpenDiff && (
                    <button
                      type="button"
                      onClick={onOpenDiff}
                      className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono-code cursor-pointer shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                      title="Preview Git Diff"
                    >
                      <FileDiff className="w-3.5 h-3.5" />
                      <span
                        className="font-bold"
                        style={{ color: "var(--ready-fg)" }}
                      >
                        +{briefing.diffAdded}
                      </span>
                      <span
                        className="font-bold"
                        style={{ color: "var(--action-fg)" }}
                      >
                        -{briefing.diffDeleted}
                      </span>
                      {briefing.diffFiles > 0 && (
                        <span style={{ color: "var(--text-muted)" }}>
                          ({briefing.diffFiles}f)
                        </span>
                      )}
                    </button>
                  )}

                  {showRequestReview && (
                    <button
                      type="button"
                      onClick={() => void handleRequestTeamReview()}
                      className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold cursor-pointer shrink-0"
                      style={{
                        color: "var(--accent)",
                        borderColor: "var(--accent-border)",
                      }}
                      title={`Select teammates to auto-review PR #${briefing.prNumber}`}
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Request Review</span>
                    </button>
                  )}

                  {showDismiss && onDismissMerged && (
                    <button
                      type="button"
                      onClick={onDismissMerged}
                      className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold cursor-pointer shrink-0"
                      style={{
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                        borderColor: "var(--accent-border)",
                      }}
                      title="Merged branch — dismiss worker and clean up worktree"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Dismiss</span>
                    </button>
                  )}
                </div>
              )}

              {authoredReview && session.projectId && (
                <AuthorReviewStatusBar
                  review={authoredReview}
                  projectId={session.projectId}
                  projectName={session.projectName}
                  worktreePath={session.worktreePath}
                  compact
                />
              )}

              <FlowZenGateBanner
                projectId={session.projectId}
                projectName={session.projectName}
                worktreePath={session.worktreePath}
                branch={effectiveBranch}
                sessionAddress={session.address}
                omitPrPrefix={briefing.prNumber !== null}
              />

              {liveSession.terminal.state === "live" && (
                <QuickReplyBar session={liveSession} compact variant="zen_pill" />
              )}
            </div>
          </div>
        </div>

        {/* Right Integrated Perforated Stamp Stub */}
        <ZenPebbleStampStub
          queueIndex={queueIndex}
          queueTotal={queueTotal}
          remainingCount={remainingCount}
          accentColor={palette.fg}
          isApproval={isApproval}
          narrow={narrow}
          tearActive={stubTearActive}
          stampPulseNonce={stampPulseNonce}
          onTrigger={onPrimaryAction}
          onSkip={onSkip}
        />
      </div>
    </div>
  );
});
