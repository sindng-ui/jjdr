import React, { useMemo, useState } from "react";
import { Clock, Cpu, ExternalLink, Pencil, Terminal } from "lucide-react";
import type {
  AutoReviewJob,
  EnrichedSession,
  WorktreeCardMeta,
} from "../../types/domain";
import type {
  ChillWorkingBuckets,
  ChillWorkingCategory,
  ClassifiedWorkingItem,
} from "../../utils/zenChillOverview";
import {
  assignDistinctWorkerPersonas,
  getWorkerPersona,
  type WorkerPersona,
} from "../../utils/workerPersona";
import {
  normalizeReviewModelTier,
  REVIEW_MODEL_TIER_META,
} from "../../utils/teamReviews";
import { openExternalUrl } from "../../services/tauriBridge";
import { usePrBadgePopoverStore } from "../../store/prBadgePopoverStore";
import { formatElapsed } from "../../utils/format";
import { normalizePrNumber } from "../../utils/missionDetector";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import {
  getCanonicalWorktreeBranch,
  shouldShowWorktreePrPrefix,
} from "../../utils/worktreePrBadge";
import {
  getWorktreeReviewTonePalette,
  resolveWorktreeOutgoingReviewStatus,
} from "../../utils/worktreeReviewStatus";
import { WorkerMonsterAvatar } from "./WorkerMonsterAvatar";
import { FlowStageChip } from "../flow/FlowStageChip";

interface ZenChillClassicWorkingProps {
  buckets: ChillWorkingBuckets;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  nowMs: number;
  peekingAddress: string | null;
  activeFilter: "all" | ChillWorkingCategory;
  onChangeFilter: (next: "all" | ChillWorkingCategory) => void;
  onPeekSession: (session: EnrichedSession) => void;
  onEditSession?: (session: EnrichedSession) => void;
}

export const CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT = 6;

const FILTER_LABELS: Record<ChillWorkingCategory, string> = {
  my_pr: "My PR",
  auto_review: "Auto-Rev",
  other: "Other",
};

interface WorkingRowProps {
  item: ClassifiedWorkingItem;
  cardMeta?: WorktreeCardMeta;
  nowMs: number;
  isPeeking: boolean;
  showCategoryTag: boolean;
  personaOverride?: WorkerPersona;
  hasTopDivider: boolean;
  onPeek: (session: EnrichedSession) => void;
  onEdit?: (session: EnrichedSession) => void;
}

const ZenChillClassicWorkingRow = React.memo(function ZenChillClassicWorkingRow({
  item,
  cardMeta,
  nowMs,
  isPeeking,
  showCategoryTag,
  personaOverride,
  hasTopDivider,
  onPeek,
  onEdit,
}: WorkingRowProps) {
  const s = item.session;
  const autoReviewJob = item.autoReviewJob;
  const authoredReview = item.authoredReview;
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

  const fallbackPersona = useMemo(
    () => getWorkerPersona(item.normWorktreePath),
    [item.normWorktreePath]
  );
  const persona = personaOverride ?? fallbackPersona;
  const cardDisplayName = cardMeta?.display_name?.trim() || "";
  const branchText = s.branch || "(detached)";
  const canEdit = Boolean(s.projectId && onEdit);

  const effectivePrNumber = autoReviewJob?.pr_number ?? item.prNumber;
  const effectivePrUrl = autoReviewJob?.pr_url || item.prUrl || null;
  const reviewStatus = !autoReviewJob
    ? resolveWorktreeOutgoingReviewStatus(authoredReview)
    : null;
  const reviewPalette = reviewStatus
    ? getWorktreeReviewTonePalette(reviewStatus.tone)
    : null;
  const canOpenPrPopover = Boolean(!autoReviewJob && s.projectId);

  const autoTierMeta = autoReviewJob
    ? REVIEW_MODEL_TIER_META[
        normalizeReviewModelTier(
          autoReviewJob.actual_tier ??
            (autoReviewJob.fallback_used ? "low" : autoReviewJob.requested_tier)
        )
      ]
    : null;

  const fallbackActivity =
    s.liveDigest !== undefined
      ? null
      : extractLiveActivityDetail(s.previewLines, s.terminal.status?.msg);
  const digest =
    s.liveDigest !== undefined
      ? s.liveDigest
      : fallbackActivity?.digest ?? null;
  const digestStage =
    s.liveDigest !== undefined
      ? s.liveDigestStage ?? null
      : fallbackActivity?.stage ?? null;

  const primaryTitle = autoReviewJob
    ? autoReviewJob.pr_title || branchText
    : cardDisplayName || branchText;

  const showPrPrefix = shouldShowWorktreePrPrefix(
    effectivePrNumber,
    primaryTitle,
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
      branch: getCanonicalWorktreeBranch(s),
    });
  };

  const tooltipTitle = autoReviewJob
    ? `Auto-Review PR #${autoReviewJob.pr_number} by @${autoReviewJob.author_id} — ${primaryTitle}`
    : `${persona.name} · ${primaryTitle} — ${s.projectName} / ${branchText}`;

  const clampedScale = Math.max(0, Math.min(1, progressVis.percent / 100));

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
      className="relative group w-full text-left px-4 py-2.5 cursor-pointer outline-none zen-chill-row"
      style={{
        borderTop: hasTopDivider ? "1px solid var(--divider)" : undefined,
        background: isPeeking ? "var(--accent-soft)" : undefined,
      }}
    >
      {isPeeking && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-full"
          style={{ background: "var(--accent)" }}
        />
      )}

      {/* Line 1: Identity + Quiet Tag + Hover Actions + Elapsed */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <WorkerMonsterAvatar
            persona={persona}
            mood="working"
            size={22}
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
                className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.2 rounded-full text-[11px] font-mono-code font-bold cursor-pointer transition-opacity hover:opacity-80"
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
                    <span className="font-sans text-[10px] font-bold tracking-tight">
                      {reviewStatus.compactChipLabel}
                    </span>
                  </>
                )}
              </button>
            ) : (
              <span
                className="font-mono-code text-[12px] font-semibold shrink-0"
                style={{ color: "var(--accent)" }}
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
                className="inline-flex items-center shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-bold tracking-tight cursor-pointer transition-opacity hover:opacity-80"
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
          <span
            className="text-[13px] font-semibold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {primaryTitle}
          </span>
          {!autoReviewJob && s.projectId && (
            <FlowStageChip
              projectId={s.projectId}
              projectName={s.projectName}
              worktreePath={s.worktreePath}
              branch={getCanonicalWorktreeBranch(s)}
              sessionAddress={s.address}
              showFullLabel
              returnToZenInbox
            />
          )}
          {autoReviewJob && (
            <span
              className="font-mono-code text-[11.5px] shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              @{autoReviewJob.author_id}
            </span>
          )}
          {item.category === "auto_review" &&
            (showCategoryTag ||
              autoReviewJob?.is_rereview ||
              autoReviewJob?.fallback_used) && (
              <span
                className="shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-medium"
                style={{
                  background: autoReviewJob?.fallback_used
                    ? "var(--warn-soft)"
                    : "var(--accent-soft)",
                  color: autoReviewJob?.fallback_used
                    ? "var(--warn-fg)"
                    : "var(--accent)",
                }}
              >
                {autoReviewJob?.is_rereview
                  ? `R${autoReviewJob.review_round ?? 2}`
                  : "Auto-Rev"}
                {autoReviewJob?.fallback_used && autoTierMeta
                  ? ` · ${autoTierMeta.shortLabel}`
                  : ""}
              </span>
            )}
          {item.category === "my_pr" && showCategoryTag && (
            <span
              className="shrink-0 px-1.5 py-0.2 rounded-full text-[10px] font-medium"
              style={{
                background: "var(--ready-soft)",
                color: "var(--ready-fg)",
              }}
            >
              My PR
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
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
                className="p-1 rounded-full cursor-pointer hover:bg-black/10"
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
                className="p-1 rounded-full cursor-pointer hover:bg-black/10"
                style={{ color: "var(--text-secondary)" }}
              >
                <Pencil className="w-3 h-3" />
              </button>
            )}
          </div>
          {isPeeking && (
            <span
              className="font-mono-code text-[10px] font-semibold"
              style={{ color: "var(--accent)" }}
            >
              Viewing
            </span>
          )}
          <span
            className="font-mono-code text-[11.5px] font-medium tabular-nums"
            style={{ color: progressVis.color }}
          >
            {explicitProgress !== null
              ? `${progressVis.percent}%`
              : formatElapsed(liveElapsedMs)}
          </span>
        </div>
      </div>

      {/* Line 2: Project · Agent · Live Digest */}
      <div
        className="flex items-center justify-between gap-2 pl-[32px] mt-0.5 text-[11.5px]"
        style={{ color: "var(--text-muted)" }}
      >
        <span className="inline-flex items-center gap-1 min-w-0 flex-1 overflow-hidden">
          <span className="shrink-0">
            {s.projectName} · {s.agentLabel} ·
          </span>
          <LiveDigestLine
            digest={digest}
            stage={digestStage}
            fallbackText="Working..."
            className="min-w-0 flex-1"
          />
        </span>
        <Terminal
          className="w-3 h-3 shrink-0 opacity-35 group-hover:opacity-85 transition-opacity"
          style={{
            color: isPeeking ? "var(--accent)" : "var(--text-muted)",
          }}
        />
      </div>

      {/* Bottom 2px GPU-only Progress Hairline */}
      <div className="pointer-events-none absolute left-0 right-0 bottom-0 h-[2px] overflow-hidden">
        <div
          className="h-full w-full"
          style={{
            transform: `scaleX(${clampedScale})`,
            transformOrigin: "left center",
            backgroundColor: progressVis.color,
            opacity: 0.68,
            transition: "transform 600ms ease, background-color 600ms ease",
          }}
        />
      </div>
    </div>
  );
});

/**
 * Quiet Lounge single-axis hairline list of active Working sessions (and queued auto-reviews)
 * for Default Time to Chill.
 */
export const ZenChillClassicWorking = React.memo(function ZenChillClassicWorking({
  buckets,
  worktreeMeta,
  nowMs,
  peekingAddress,
  activeFilter,
  onChangeFilter,
  onPeekSession,
  onEditSession,
}: ZenChillClassicWorkingProps) {
  const [expanded, setExpanded] = useState(false);

  const countsByCategory = useMemo(
    () => ({
      my_pr: buckets.myPr.length,
      auto_review:
        buckets.autoReview.length + buckets.pendingAutoReviewJobs.length,
      other: buckets.other.length,
    }),
    [
      buckets.myPr.length,
      buckets.autoReview.length,
      buckets.pendingAutoReviewJobs.length,
      buckets.other.length,
    ]
  );

  const effectiveFilter: "all" | ChillWorkingCategory =
    activeFilter !== "all" && countsByCategory[activeFilter] === 0
      ? "all"
      : activeFilter;

  const workingPathsSig = useMemo(() => {
    const all = [...buckets.myPr, ...buckets.autoReview, ...buckets.other];
    all.sort(
      (a, b) =>
        (a.session.terminal.created_ms ?? 0) -
          (b.session.terminal.created_ms ?? 0) ||
        a.normWorktreePath.localeCompare(b.normWorktreePath)
    );
    return all.map((i) => i.normWorktreePath).join("\0");
  }, [buckets.myPr, buckets.autoReview, buckets.other]);

  const distinctPersonaByPath = useMemo(
    () =>
      assignDistinctWorkerPersonas(
        workingPathsSig ? workingPathsSig.split("\0") : []
      ),
    [workingPathsSig]
  );

  const filteredWorkingItems = useMemo<ClassifiedWorkingItem[]>(() => {
    if (effectiveFilter === "my_pr") return buckets.myPr;
    if (effectiveFilter === "auto_review") return buckets.autoReview;
    if (effectiveFilter === "other") return buckets.other;
    return [...buckets.myPr, ...buckets.autoReview, ...buckets.other];
  }, [effectiveFilter, buckets.myPr, buckets.autoReview, buckets.other]);

  const filteredPendingJobs = useMemo<AutoReviewJob[]>(() => {
    if (effectiveFilter === "all" || effectiveFilter === "auto_review") {
      return buckets.pendingAutoReviewJobs;
    }
    return [];
  }, [effectiveFilter, buckets.pendingAutoReviewJobs]);

  if (buckets.nonEmptyCategories.length === 0) return null;

  const totalCount =
    buckets.totalRunningCount + buckets.pendingAutoReviewJobs.length;
  const filteredTotal = filteredWorkingItems.length + filteredPendingJobs.length;
  const showAll = expanded || filteredTotal <= CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT;
  const visibleWorkingItems = showAll
    ? filteredWorkingItems
    : filteredWorkingItems.slice(0, CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT);
  const remainingSlots = showAll
    ? filteredPendingJobs.length
    : Math.max(0, CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT - visibleWorkingItems.length);
  const visiblePendingJobs = filteredPendingJobs.slice(0, remainingSlots);
  const hiddenCount =
    filteredTotal - (visibleWorkingItems.length + visiblePendingJobs.length);
  const showCategoryTag =
    effectiveFilter === "all" && buckets.nonEmptyCategories.length >= 2;

  return (
    <section className="w-full text-left">
      {/* Minimal Section Header + Inline Category Filter Tabs */}
      <div className="flex items-center justify-between gap-2 px-1 mb-1.5 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <div
            className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
            style={{ color: "var(--text-muted)" }}
          >
            <Cpu className="w-3 h-3 opacity-80" />
            <span>Working</span>
            <span
              className="font-mono-code text-[11px] tabular-nums"
              style={{ color: "var(--text-faint)" }}
            >
              {totalCount}
            </span>
          </div>

          {buckets.nonEmptyCategories.length >= 2 && (
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={() => onChangeFilter("all")}
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors"
                style={
                  effectiveFilter === "all"
                    ? {
                        background: "var(--pill-active-bg)",
                        color: "var(--pill-active-fg)",
                      }
                    : { color: "var(--text-faint)" }
                }
              >
                All
              </button>
              {buckets.nonEmptyCategories.map((cat) => {
                const selected = effectiveFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => onChangeFilter(selected ? "all" : cat)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer transition-colors"
                    style={
                      selected
                        ? {
                            background: "var(--pill-active-bg)",
                            color: "var(--pill-active-fg)",
                          }
                        : { color: "var(--text-faint)" }
                    }
                  >
                    <span>{FILTER_LABELS[cat]}</span>
                    <span className="font-mono-code text-[10px] opacity-80">
                      {countsByCategory[cat]}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <span
          className="text-[10.5px] font-mono-code"
          style={{ color: "var(--text-faint)" }}
        >
          Ctrl+N · Cycle
        </span>
      </div>

      {/* Hairline Grouped Working List */}
      <div
        className="rounded-2xl overflow-hidden"
        style={{
          background: "var(--card-idle-bg)",
          border: "1px solid var(--divider)",
        }}
      >
        {visibleWorkingItems.map((item, idx) => (
          <ZenChillClassicWorkingRow
            key={`${item.session.projectId ?? "ext"}::${item.session.worktreePath}::${item.session.address}`}
            item={item}
            cardMeta={worktreeMeta[item.normWorktreePath]}
            nowMs={nowMs}
            isPeeking={peekingAddress === item.session.address}
            showCategoryTag={showCategoryTag}
            personaOverride={distinctPersonaByPath.get(item.normWorktreePath)}
            hasTopDivider={idx > 0}
            onPeek={onPeekSession}
            onEdit={onEditSession}
          />
        ))}

        {visiblePendingJobs.map((job, idx) => (
          <div
            key={job.request_id}
            className="group flex items-center justify-between gap-3 px-4 py-2 text-[12px] zen-chill-row"
            style={{
              borderTop:
                visibleWorkingItems.length > 0 || idx > 0
                  ? "1px solid var(--divider)"
                  : undefined,
              color: "var(--text-secondary)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Clock
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--accent)", opacity: 0.8 }}
              />
              <span
                className="font-mono-code font-semibold shrink-0"
                style={{ color: "var(--accent)" }}
              >
                #{job.pr_number}
              </span>
              {job.pr_title && (
                <span
                  className="truncate"
                  style={{ color: "var(--text-primary)" }}
                >
                  {job.pr_title}
                </span>
              )}
              <span
                className="font-mono-code text-[11px] shrink-0"
                style={{ color: "var(--text-muted)" }}
              >
                @{job.author_id}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {job.pr_url && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(job.pr_url)}
                  title={`GitHub에서 PR #${job.pr_number} 열기`}
                  aria-label="Open queued PR on GitHub"
                  className="p-1 rounded-full cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/10"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
              <span
                className="text-[10.5px] font-mono-code px-2 py-0.5 rounded-full"
                style={{
                  background: "var(--run-soft)",
                  color: "var(--run-fg)",
                }}
              >
                {job.phase === "creating_wt" ? "Preparing WT" : "Queued"}
              </span>
            </div>
          </div>
        ))}

        {filteredTotal > CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="w-full py-2 text-center text-[11px] font-medium cursor-pointer zen-chill-row"
            style={{
              borderTop: "1px solid var(--divider)",
              color: "var(--text-muted)",
            }}
          >
            {showAll ? "Show less" : `Show ${hiddenCount} more`}
          </button>
        )}
      </div>
    </section>
  );
});
