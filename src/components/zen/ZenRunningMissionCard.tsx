import React, { useMemo } from "react";
import { ExternalLink, Pencil, Terminal } from "lucide-react";
import type {
  AutoMissionInfo,
  AutoReviewJob,
  EnrichedSession,
  ReviewRequestWithAssignments,
  WorktreeCardMeta,
} from "../../types/domain";
import type { ChillWorkingCategory } from "../../utils/zenChillOverview";
import {
  getWorkerPersona,
  type WorkerPersona,
} from "../../utils/workerPersona";
import { WorkerMonsterAvatar } from "./WorkerMonsterAvatar";
import { formatElapsed } from "../../utils/format";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  normalizePrNumber,
  resolveEffectiveMission,
  type EffectiveMission,
} from "../../utils/missionDetector";
import {
  formatAssignmentChip,
  normalizeReviewModelTier,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import {
  getCanonicalWorktreeBranch,
  resolveWorktreePrBadge,
  selectWorktreeMatchedOpenPr,
  shouldShowWorktreePrPrefix,
} from "../../utils/worktreePrBadge";
import {
  getWorktreeReviewTonePalette,
  resolveWorktreeOutgoingReviewStatus,
} from "../../utils/worktreeReviewStatus";
import { openExternalUrl } from "../../services/tauriBridge";
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import { MissionBadges } from "../shared/MissionBadges";
import { FlowStageChip } from "../flow/FlowStageChip";
import { useAppStore } from "../../store/useAppStore";
import { usePrBadgePopoverStore } from "../../store/prBadgePopoverStore";

interface ZenRunningMissionCardProps {
  session: EnrichedSession;
  cardMeta?: WorktreeCardMeta;
  autoMission?: AutoMissionInfo;
  nowMs: number;
  isPeeking: boolean;
  compact?: boolean;
  scenicTranslucent?: boolean;
  category?: ChillWorkingCategory;
  autoReviewJob?: AutoReviewJob | null;
  authoredReview?: ReviewRequestWithAssignments | null;
  missionOverride?: EffectiveMission | null;
  prNumberOverride?: number | null;
  prUrlOverride?: string | null;
  personaOverride?: WorkerPersona;
  onPeek: (session: EnrichedSession) => void;
  onEdit?: (session: EnrichedSession) => void;
}

function getInlineReviewerKo(status: string): string {
  switch (status) {
    case "changes_requested":
      return "수정!";
    case "approved":
      return "승인";
    case "commented":
      return "코멘트";
    case "dismissed":
      return "해제";
    default:
      return "대기";
  }
}

/**
 * Compact active-mission card displayed inside Zen Inbox's "Time to chill" briefing.
 * Supports clicking to peek the live terminal, one-click Edit, Auto-Review PR# + requester display,
 * and My PR inline review status badges.
 */
export const ZenRunningMissionCard = React.memo(function ZenRunningMissionCard({
  session: s,
  cardMeta,
  autoMission,
  nowMs,
  isPeeking,
  compact = false,
  scenicTranslucent = false,
  autoReviewJob: autoReviewJobProp,
  authoredReview = null,
  missionOverride = null,
  prNumberOverride,
  prUrlOverride,
  personaOverride,
  onPeek,
  onEdit,
}: ZenRunningMissionCardProps) {
  const explicitProgress =
    typeof s.terminal.status?.progress === "number"
      ? s.terminal.status.progress
      : null;
  const statusBaseMs = s.terminal.status_ms || s.terminal.created_ms;
  const liveElapsedMs = statusBaseMs
    ? Math.max(s.elapsedMs, Math.max(0, nowMs - statusBaseMs))
    : s.elapsedMs;
  const progressVis = computeRunningProgressVisual(
    liveElapsedMs,
    explicitProgress
  );
  const normPath = normalizePath(s.worktreePath);
  const storeAutoReviewJob = useAppStore((st) =>
    autoReviewJobProp === undefined
      ? st.autoReviewJobsByWorktree[normPath]
      : undefined
  );
  const autoReviewJob =
    autoReviewJobProp !== undefined ? autoReviewJobProp : storeAutoReviewJob ?? null;

  const fallbackPersona = useMemo(() => getWorkerPersona(normPath), [normPath]);
  const persona = personaOverride ?? fallbackPersona;
  const cardDisplayName = cardMeta?.display_name?.trim() || "";
  const cardNote = cardMeta?.note?.trim() || "";
  const branchText = s.branch || "(detached)";
  const canEdit = Boolean(s.projectId && onEdit);
  const mission = useMemo(
    () =>
      missionOverride ??
      resolveEffectiveMission(cardMeta, autoMission, {
        branch: s.branch,
        statusMsg: s.terminal.status?.msg,
        previewLines: s.previewLines,
      }),
    [
      missionOverride,
      cardMeta,
      autoMission,
      s.branch,
      s.terminal.status?.msg,
      s.previewLines,
    ]
  );

  const canonicalBranch = getCanonicalWorktreeBranch(s);
  const standaloneMatchedOpenPr = useAppStore((st) =>
    prNumberOverride === undefined
      ? selectWorktreeMatchedOpenPr(
          Boolean(s.worktree?.is_main),
          s.projectId,
          canonicalBranch,
          st.worktreeMeta[normPath],
          st.myOpenPrs,
          st.myOpenPrByProjectBranch
        )
      : undefined
  );
  const standaloneBadge =
    prNumberOverride === undefined
      ? resolveWorktreePrBadge({
          isMain: Boolean(s.worktree?.is_main),
          worktreePath: s.worktreePath,
          titleText: "",
          cardMeta,
          matchedOpenPr: standaloneMatchedOpenPr,
        })
      : null;

  const effectivePrNumber =
    prNumberOverride !== undefined
      ? autoReviewJob?.pr_number ?? prNumberOverride
      : autoReviewJob?.pr_number ??
        standaloneBadge?.prNumber ??
        (cardMeta?.pr_badge_hidden
          ? null
          : authoredReview?.request.pr_number ?? null);
  const effectivePrUrl =
    prNumberOverride !== undefined
      ? autoReviewJob?.pr_url || (prUrlOverride ?? null)
      : autoReviewJob?.pr_url ||
        standaloneBadge?.prUrl ||
        (cardMeta?.pr_badge_hidden
          ? null
          : authoredReview?.request.pr_url ?? null);

  const reviewStatus = !autoReviewJob
    ? resolveWorktreeOutgoingReviewStatus(authoredReview)
    : null;
  const reviewPalette = reviewStatus
    ? getWorktreeReviewTonePalette(reviewStatus.tone)
    : null;
  const canOpenPrPopover = Boolean(!autoReviewJob && s.projectId);
  const cardTitleText = autoReviewJob
    ? autoReviewJob.pr_title || branchText
    : cardDisplayName || branchText;
  const showPrPrefix = shouldShowWorktreePrPrefix(
    effectivePrNumber,
    cardTitleText,
    {
      isManual: normalizePrNumber(cardMeta?.pr_number) !== null,
      isAutoReview: Boolean(autoReviewJob),
    }
  );

  const openPrPopover = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!s.projectId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    usePrBadgePopoverStore.getState().open({
      x: rect.left,
      y: rect.bottom + 6,
      projectId: s.projectId,
      projectName: s.projectName,
      worktreePath: s.worktreePath,
      branch: canonicalBranch,
    });
  };

  const inlineReviewers = useMemo(() => {
    if (!authoredReview || authoredReview.assignments.length === 0) return [];
    const sorted = [...authoredReview.assignments].sort((a, b) => {
      const pa = a.status === "changes_requested" || a.status === "dismissed" ? 0 : a.status === "requested" ? 1 : 2;
      const pb = b.status === "changes_requested" || b.status === "dismissed" ? 0 : b.status === "requested" ? 1 : 2;
      return pa - pb;
    });
    return sorted.slice(0, 2).map((a) => ({
      id: a.reviewer_id,
      ko: getInlineReviewerKo(a.status),
      chip: formatAssignmentChip(a),
    }));
  }, [authoredReview]);

  const autoTierMeta = autoReviewJob
    ? REVIEW_MODEL_TIER_META[
        normalizeReviewModelTier(
          autoReviewJob.actual_tier ??
            (autoReviewJob.fallback_used ? "low" : autoReviewJob.requested_tier)
        )
      ]
    : null;

  const tooltipTitle = autoReviewJob
    ? `Auto-Review PR #${autoReviewJob.pr_number} by @${autoReviewJob.author_id} — ${autoReviewJob.pr_title || branchText}`
    : cardDisplayName
    ? `${persona.name} · ${cardDisplayName} — ${s.projectName} / ${branchText}`
    : `${persona.name} · ${s.projectName} / ${branchText}`;

  if (compact) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => onPeek(s)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onPeek(s);
          }
        }}
        title={`${tooltipTitle}${s.terminal.status?.msg ? ` — ${s.terminal.status.msg}` : ""}`}
        className={`group jjdr-card-lift text-left rounded-xl px-2.5 py-1.5 space-y-1 cursor-pointer outline-none ${
          scenicTranslucent ? "zen-chill-glass-card" : ""
        }`}
        style={
          scenicTranslucent
            ? {
                borderColor: isPeeking ? "var(--accent-border)" : undefined,
                boxShadow: isPeeking ? "var(--card-selected-shadow)" : undefined,
              }
            : {
                background: "rgba(13, 20, 38, 0.85)",
                border: `1px solid ${
                  isPeeking ? "var(--accent-border)" : "rgba(255, 255, 255, 0.16)"
                }`,
                boxShadow: isPeeking ? "var(--card-selected-shadow)" : undefined,
              }
        }
      >
        <div className="flex items-center justify-between gap-1.5 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <WorkerMonsterAvatar
              persona={persona}
              mood="working"
              size={20}
              className="shrink-0"
            />
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: s.projectColor }}
            />
            {showPrPrefix &&
              effectivePrNumber !== null &&
              (canOpenPrPopover ? (
                <button
                  type="button"
                  onClick={openPrPopover}
                  onKeyDown={(e) => e.stopPropagation()}
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-bold cursor-pointer transition-opacity hover:opacity-80"
                  style={
                    reviewPalette
                      ? {
                          background: reviewPalette.bg,
                          border: `1px solid ${reviewPalette.border}`,
                          color: reviewPalette.fg,
                        }
                      : {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent-border)",
                          color: "var(--accent)",
                        }
                  }
                  title={
                    reviewStatus
                      ? `PR #${effectivePrNumber} · ${reviewStatus.tooltip} (클릭하여 변경 · GitHub 열기)`
                      : `PR #${effectivePrNumber} (클릭하여 변경 · GitHub 열기)`
                  }
                >
                  #{effectivePrNumber}
                </button>
              ) : (
                <span
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-bold"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  #{effectivePrNumber}
                </span>
              ))}
            {!showPrPrefix &&
              canOpenPrPopover &&
              reviewStatus &&
              reviewPalette &&
              inlineReviewers.length === 0 && (
                <button
                  type="button"
                  onClick={openPrPopover}
                  onKeyDown={(e) => e.stopPropagation()}
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9px] font-bold tracking-tight cursor-pointer transition-opacity hover:opacity-80"
                  style={{
                    background: reviewPalette.bg,
                    border: `1px solid ${reviewPalette.border}`,
                    color: reviewPalette.fg,
                  }}
                  title={`${reviewStatus.tooltip} (PR #${reviewStatus.prNumber} · 클릭하여 설정)`}
                >
                  {reviewStatus.shortLabel}
                </button>
              )}
            {autoReviewJob ? (
              <span className="text-[11px] font-mono-code font-bold text-sky-200 truncate">
                @{autoReviewJob.author_id}
              </span>
            ) : (
              <>
                <span className="text-[11px] font-mono-code font-bold text-slate-100 truncate">
                  {cardDisplayName || branchText}
                </span>
                {s.projectId && (
                  <FlowStageChip
                    projectId={s.projectId}
                    projectName={s.projectName}
                    worktreePath={s.worktreePath}
                    branch={canonicalBranch}
                    sessionAddress={s.address}
                    returnToZenInbox
                  />
                )}
              </>
            )}
            {autoReviewJob?.is_rereview && (
              <span
                className="shrink-0 px-1 py-0.2 rounded-full text-[8.5px] font-extrabold uppercase"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                R{autoReviewJob.review_round ?? 2}
              </span>
            )}
            {autoTierMeta && (
              <span
                className="shrink-0 px-1 py-0.2 rounded-full text-[8.5px] font-bold"
                style={{
                  background: autoReviewJob?.fallback_used
                    ? "var(--warn-soft)"
                    : autoTierMeta.bg,
                  color: autoReviewJob?.fallback_used
                    ? "var(--warn-fg)"
                    : autoTierMeta.fg,
                }}
              >
                {autoTierMeta.shortLabel}
              </span>
            )}
            {!autoReviewJob && inlineReviewers.length > 0 && (
              <span
                className="shrink-0 px-1.5 py-0.2 rounded-full text-[8.5px] font-mono-code font-semibold truncate max-w-[92px]"
                style={{
                  background:
                    inlineReviewers[0].chip.tone === "action"
                      ? "var(--action-soft)"
                      : inlineReviewers[0].chip.tone === "ready"
                      ? "var(--ready-soft)"
                      : "var(--run-soft)",
                  color:
                    inlineReviewers[0].chip.tone === "action"
                      ? "var(--action-fg)"
                      : inlineReviewers[0].chip.tone === "ready"
                      ? "var(--ready-fg)"
                      : "var(--run-fg)",
                }}
                title={inlineReviewers.map((r) => r.chip.tooltip).join("\n")}
              >
                @{inlineReviewers[0].id} {inlineReviewers[0].ko}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isPeeking && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[8.5px] font-bold font-mono-code uppercase"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                View
              </span>
            )}
            <span
              className="font-mono-code text-[10px] font-semibold tabular-nums"
              style={{ color: progressVis.color }}
            >
              {explicitProgress !== null
                ? `${progressVis.percent}%`
                : formatElapsed(liveElapsedMs)}
            </span>
            {effectivePrUrl && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void openExternalUrl(effectivePrUrl);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                title={`GitHub에서 PR #${effectivePrNumber ?? ""} 열기`}
                aria-label="Open PR on GitHub"
                className="p-0.5 rounded-full cursor-pointer transition-opacity opacity-0 group-hover:opacity-90 hover:bg-white/10 text-slate-300"
              >
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            )}
            {canEdit && !autoReviewJob && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit?.(s);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                title="Edit card name, PR# note, or branch"
                aria-label="Edit card"
                className="p-0.5 rounded-full cursor-pointer transition-opacity opacity-0 group-hover:opacity-90 hover:bg-white/10 text-slate-300"
              >
                <Pencil className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="h-1 flex-1 rounded-full overflow-hidden"
            style={{ background: "rgba(255, 255, 255, 0.14)" }}
          >
            <div
              className="h-full w-full rounded-full"
              style={{
                transform: `scaleX(${Math.max(0, Math.min(1, progressVis.percent / 100))})`,
                transformOrigin: "left center",
                backgroundColor: progressVis.color,
                transition: "transform 600ms ease, background-color 600ms ease",
              }}
            />
          </div>
          <span className="text-[9.5px] text-slate-200/85 truncate max-w-[52%]">
            {autoReviewJob
              ? autoReviewJob.pr_title || s.terminal.status?.msg || s.agentLabel
              : s.terminal.status?.msg || s.agentLabel}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onPeek(s)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onPeek(s);
        }
      }}
      title={tooltipTitle}
      className="group jjdr-card-lift text-left rounded-2xl p-3 space-y-1.5 cursor-pointer outline-none"
      style={{
        background: "var(--run-bg)",
        border: `1px solid ${
          isPeeking ? "var(--accent-border)" : "var(--run-border)"
        }`,
        boxShadow: isPeeking ? "var(--card-selected-shadow)" : undefined,
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <WorkerMonsterAvatar
            persona={persona}
            mood="working"
            size={30}
            className="shrink-0"
          />
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 min-w-0">
              {showPrPrefix &&
                effectivePrNumber !== null &&
                (canOpenPrPopover ? (
                  <button
                    type="button"
                    onClick={openPrPopover}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-bold cursor-pointer transition-opacity hover:opacity-80"
                    style={
                      reviewPalette
                        ? {
                            background: reviewPalette.bg,
                            border: `1px solid ${reviewPalette.border}`,
                            color: reviewPalette.fg,
                          }
                        : {
                            background: "var(--accent-soft)",
                            border: "1px solid var(--accent-border)",
                            color: "var(--accent)",
                          }
                    }
                    title={
                      reviewStatus
                        ? `PR #${effectivePrNumber} · ${reviewStatus.tooltip} (클릭하여 변경 · GitHub 열기)`
                        : `PR #${effectivePrNumber} (클릭하여 변경 · GitHub 열기)`
                    }
                  >
                    <span>#{effectivePrNumber}</span>
                    {reviewStatus && (
                      <>
                        <span className="opacity-55">·</span>
                        <span className="font-sans text-[9.5px] font-bold tracking-tight">
                          {reviewStatus.compactChipLabel}
                        </span>
                      </>
                    )}
                  </button>
                ) : (
                  <span
                    className="shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-bold"
                    style={{
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                  >
                    #{effectivePrNumber}
                  </span>
                ))}
              {!showPrPrefix &&
                canOpenPrPopover &&
                reviewStatus &&
                reviewPalette && (
                  <button
                    type="button"
                    onClick={openPrPopover}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="shrink-0 px-1.5 py-0.2 rounded-full text-[9.5px] font-bold tracking-tight cursor-pointer transition-opacity hover:opacity-80"
                    style={{
                      background: reviewPalette.bg,
                      border: `1px solid ${reviewPalette.border}`,
                      color: reviewPalette.fg,
                    }}
                    title={`${reviewStatus.tooltip} (PR #${reviewStatus.prNumber} · 클릭하여 설정)`}
                  >
                    {reviewStatus.shortLabel}
                  </button>
                )}
              {autoReviewJob ? (
                <>
                  <span
                    className="font-mono-code font-extrabold shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    by @{autoReviewJob.author_id}
                  </span>
                  <span
                    className="font-semibold truncate"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {autoReviewJob.pr_title || branchText}
                  </span>
                </>
              ) : (
                <>
                  <span
                    className="font-extrabold truncate"
                    style={{ color: persona.palette.body }}
                  >
                    {persona.name}
                  </span>
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: s.projectColor }}
                  />
                  <span
                    className="font-mono-code font-semibold truncate"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {cardDisplayName || branchText}
                  </span>
                  {s.projectId && (
                    <FlowStageChip
                      projectId={s.projectId}
                      projectName={s.projectName}
                      worktreePath={s.worktreePath}
                      branch={canonicalBranch}
                      sessionAddress={s.address}
                      showFullLabel
                      returnToZenInbox
                    />
                  )}
                </>
              )}
            </div>
            <div
              className="flex items-center gap-1.5 font-mono-code text-[10px] min-w-0 flex-wrap"
              style={{ color: "var(--text-secondary)" }}
            >
              {!autoReviewJob && (
                <MissionBadges mission={mission} size="xs" hidePr />
              )}
              {autoReviewJob && (
                <span
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9px] font-extrabold uppercase tracking-wide"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                    border: "1px solid var(--accent-border)",
                  }}
                >
                  {autoReviewJob.is_rereview
                    ? `RE-REVIEW #${autoReviewJob.review_round ?? 2}`
                    : "AUTO-REVIEW"}
                </span>
              )}
              {autoTierMeta && (
                <span
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9px] font-sans font-bold"
                  style={{
                    background: autoReviewJob?.fallback_used
                      ? "var(--warn-soft)"
                      : autoTierMeta.bg,
                    color: autoReviewJob?.fallback_used
                      ? "var(--warn-fg)"
                      : autoTierMeta.fg,
                  }}
                >
                  {autoTierMeta.label}
                </span>
              )}
              {inlineReviewers.map((r) => (
                <span
                  key={r.id}
                  className="shrink-0 px-1.5 py-0.2 rounded-full text-[9px] font-mono-code font-semibold"
                  style={{
                    background:
                      r.chip.tone === "action"
                        ? "var(--action-soft)"
                        : r.chip.tone === "ready"
                        ? "var(--ready-soft)"
                        : "var(--run-soft)",
                    color:
                      r.chip.tone === "action"
                        ? "var(--action-fg)"
                        : r.chip.tone === "ready"
                        ? "var(--ready-fg)"
                        : "var(--run-fg)",
                  }}
                  title={r.chip.tooltip}
                >
                  @{r.id} {r.ko}
                </span>
              ))}
              <span className="truncate">
                {s.projectName} / {branchText}
              </span>
              {cardNote && (
                <span
                  className="shrink-0 max-w-[110px] truncate px-1.5 py-0.2 rounded-full text-[9px] font-semibold"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-primary)",
                    border: "1px solid var(--divider)",
                  }}
                  title={cardNote}
                >
                  {cardNote}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isPeeking && (
            <span
              className="px-1.5 py-0.5 rounded-full text-[9px] font-bold font-mono-code uppercase"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              Viewing
            </span>
          )}
          <span
            className="font-mono-code text-[11px] font-semibold tabular-nums"
            style={{ color: progressVis.color }}
          >
            {explicitProgress !== null
              ? `${progressVis.percent}%`
              : formatElapsed(liveElapsedMs)}
          </span>
          {effectivePrUrl && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openExternalUrl(effectivePrUrl);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              title={`GitHub에서 PR #${effectivePrNumber ?? ""} 열기`}
              aria-label="Open PR on GitHub"
              className="p-1 rounded-full cursor-pointer transition-opacity opacity-60 group-hover:opacity-100 hover:bg-black/10"
              style={{ color: "var(--text-secondary)" }}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          {canEdit && !autoReviewJob && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit?.(s);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              title="Edit card name, PR# note, or branch"
              aria-label="Edit card"
              className="p-1 rounded-full cursor-pointer transition-opacity opacity-60 group-hover:opacity-100 hover:bg-black/10"
              style={{ color: "var(--text-secondary)" }}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
      <div
        className="h-1.5 rounded-full overflow-hidden"
        style={{ background: "var(--input-bg)" }}
      >
        <div
          className="h-full w-full rounded-full"
          style={{
            transform: `scaleX(${Math.max(0, Math.min(1, progressVis.percent / 100))})`,
            transformOrigin: "left center",
            backgroundColor: progressVis.color,
            transition: "transform 600ms ease, background-color 600ms ease",
          }}
        />
      </div>
      <div
        className="flex items-center justify-between text-[11px]"
        style={{ color: "var(--text-muted)" }}
      >
        <span className="inline-flex items-center gap-1 min-w-0 flex-1 overflow-hidden">
          <span className="shrink-0">{s.agentLabel} ·</span>
          {(() => {
            const fallbackActivity =
              s.liveDigest !== undefined
                ? null
                : extractLiveActivityDetail(
                    s.previewLines,
                    s.terminal.status?.msg
                  );
            const digest =
              s.liveDigest !== undefined
                ? s.liveDigest
                : fallbackActivity?.digest ?? null;
            const stage =
              s.liveDigest !== undefined
                ? s.liveDigestStage ?? null
                : fallbackActivity?.stage ?? null;
            return (
              <LiveDigestLine
                digest={digest}
                stage={stage}
                fallbackText="Working..."
                className="min-w-0 flex-1"
              />
            );
          })()}
        </span>
        <Terminal
          className="w-3 h-3 shrink-0 ml-1"
          style={{
            color: isPeeking ? "var(--accent)" : undefined,
            opacity: isPeeking ? 1 : 0.75,
          }}
        />
      </div>
    </div>
  );
});
