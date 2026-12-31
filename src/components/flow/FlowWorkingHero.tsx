import React from "react";
import { BookOpen, Play, RefreshCw, SkipForward } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatElapsed } from "../../utils/format";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  FLOW_STAGE_NOTE_DRAFTING_PR,
  type FlowStageId,
  type FlowState,
} from "../../types/flow";
import { getFlowStageDocFile, getFlowStageRecord } from "../../utils/flowMachine";
import {
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
} from "../../utils/flowRegistry";
import {
  selectSessionLiveDigestFromState,
  selectSessionLiveDigestStageFromState,
} from "../../utils/zenBucketSelectors";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import {
  resolveWorkingHeroCopy,
  type FlowPrWorkingMode,
} from "./stageViewRegistry";

export type { FlowPrWorkingMode };

const LIVE_DIGEST_BOX_STYLE: React.CSSProperties = {
  background: "var(--stage-solid)",
  border: "1px solid var(--divider)",
};

const LIVE_DIGEST_DOT_STYLE: React.CSSProperties = {
  background: "var(--run-fg)",
};

/**
 * Isolated O(1) leaf subscribing only to primitive live-digest strings.
 * Renders nothing (`null`) when no real digest exists yet so it never
 * duplicates the hero headline, and prevents 280ms preview ticks from
 * re-rendering `FlowWorkingHero`.
 */
const FlowWorkingLiveDigestBar = React.memo(function FlowWorkingLiveDigestBar({
  address,
}: {
  address: string;
}) {
  const liveDigest = useAppStore((s) =>
    selectSessionLiveDigestFromState(s.computed, "running", address)
  );
  const liveStage = useAppStore((s) =>
    selectSessionLiveDigestStageFromState(s.computed, "running", address)
  );

  if (!liveDigest) return null;

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 rounded-xl font-mono-code text-[11px]"
      style={LIVE_DIGEST_BOX_STYLE}
    >
      <span
        className="jjdr-dot-pulse inline-block w-1.5 h-1.5 rounded-full shrink-0"
        style={LIVE_DIGEST_DOT_STYLE}
        aria-hidden="true"
      />
      <LiveDigestLine
        digest={liveDigest}
        stage={liveStage ?? null}
        className="min-w-0 flex-1 text-[11px]"
        textClassName="text-[var(--text-secondary)]"
      />
    </div>
  );
});

interface FlowWorkingHeroProps {
  flow: FlowState;
  worktreePath?: string;
  stage: FlowStageId;
  prWorkingMode?: FlowPrWorkingMode;
  attachedAddress: string | null;
  hasApprovedPlanRef: boolean;
  isAiRunning?: boolean;
  skipLabel?: string | null;
  busy?: boolean;
  onManualDocCheck: () => void;
  onPeekPlan?: () => void;
  onRetryPrompt?: () => void;
  onForceSkip?: () => void;
}

/**
 * Distilled, luxury-minimal architectural card shown across ALL Flow stages
 * while the right-pane AI CLI is actively working.
 * Zero-Blur, zero redundant pipeline tracks or terminal telemetry mirrors,
 * O(1) narrow terminal selector, and GPU-composited `.jjdr-flow-beam` sweep.
 */
export const FlowWorkingHero = React.memo(function FlowWorkingHero({
  flow,
  worktreePath,
  stage,
  prWorkingMode,
  attachedAddress,
  hasApprovedPlanRef,
  isAiRunning = true,
  skipLabel,
  busy = false,
  onManualDocCheck,
  onPeekPlan,
  onRetryPrompt,
  onForceSkip,
}: FlowWorkingHeroProps) {
  const normWt = worktreePath ? normalizePath(worktreePath) : "";
  // Narrow O(1) primitive selectors for elapsed & agent label scoped strictly to this worktree
  const termStatusMs = useAppStore((s) => {
    if (!attachedAddress) return 0;
    const t = s.terminals[attachedAddress];
    if (!t) return 0;
    if (normWt) {
      const labelWt = t.labels?.["jjdr.worktree"]
        ? normalizePath(t.labels["jjdr.worktree"])
        : "";
      const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
      if (labelWt !== normWt && cwdWt !== normWt) return 0;
    }
    return t.status_ms ?? 0;
  });
  const agentName = useAppStore((s) => {
    if (!attachedAddress) return "AI";
    const t = s.terminals[attachedAddress];
    if (!t) return "AI";
    if (normWt) {
      const labelWt = t.labels?.["jjdr.worktree"]
        ? normalizePath(t.labels["jjdr.worktree"])
        : "";
      const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
      if (labelWt !== normWt && cwdWt !== normWt) return "AI";
    }
    return t.labels?.["jjdr.agent"] || t.argv?.[0] || "AI";
  });
  const digestAddress = useAppStore((s) => {
    if (!attachedAddress) return null;
    const t = s.terminals[attachedAddress];
    if (!t || t.state !== "live") return null;
    if (normWt) {
      const labelWt = t.labels?.["jjdr.worktree"]
        ? normalizePath(t.labels["jjdr.worktree"])
        : "";
      const cwdWt = t.cwd ? normalizePath(t.cwd) : "";
      if (labelWt !== normWt && cwdWt !== normWt) return null;
    }
    return attachedAddress;
  });

  const nowTick = useRelativeTimeTick(true, 10_000);
  const nowMs = nowTick > 0 ? nowTick : Date.now();

  const stageRec = getFlowStageRecord(flow, stage);
  const startedMs =
    Math.max(termStatusMs, stageRec.started_ms ?? 0) || flow.updated_ms || nowMs;
  const elapsedMs = Math.max(0, nowMs - startedMs);

  const desc = getFlowStageDescriptor(stage, flow);
  const showBuildProgressStats =
    stage === "build" || desc.kind === "action_gate";
  const buildProgressSig = useAppStore((s) => {
    if (!showBuildProgressStats || !normWt) return "";
    const wts = s.worktreesByProject[flow.project_id];
    if (!wts) return "";
    for (const wt of wts) {
      if (normalizePath(wt.path) === normWt) {
        const d = wt.dirty_count ?? 0;
        const a = wt.added_lines ?? 0;
        const del = wt.deleted_lines ?? 0;
        return d > 0 || a > 0 || del > 0 ? `${d}:${a}:${del}` : "";
      }
    }
    return "";
  });
  const [dirtyStr = "0", addedStr = "0", deletedStr = "0"] = buildProgressSig
    ? buildProgressSig.split(":")
    : [];
  const buildProgressStats = {
    dirtyCount: Number(dirtyStr) || 0,
    addedLines: Number(addedStr) || 0,
    deletedLines: Number(deletedStr) || 0,
  };
  const hasBuildProgressDelta = Boolean(buildProgressSig);
  const copy = resolveWorkingHeroCopy(flow, stage, prWorkingMode);
  const pipeline = getEffectiveFlowPipeline(flow);
  const stepIdx = pipeline.indexOf(stage) + 1;
  const docFile = getFlowStageDocFile(stage, flow);
  const showDocCheckBtn =
    Boolean(docFile) &&
    !desc.capabilities.usesDedicatedWorkspace &&
    !(
      desc.docRole === "optional_draft" &&
      stageRec.note !== FLOW_STAGE_NOTE_DRAFTING_PR
    );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-8 flex items-center justify-center">
      <div
        className="relative w-full max-w-[480px] rounded-[22px] overflow-hidden flex flex-col"
        style={{
          background:
            "radial-gradient(65% 55% at 0% 0%, var(--run-soft) 0%, transparent 72%), var(--card-bg)",
          border: "1px solid var(--card-border)",
          boxShadow: "var(--card-shadow)",
        }}
      >
        {/* Crisp 2px architectural top accent hairline */}
        <div
          className="h-[2px] w-full shrink-0"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, var(--run-fg) 48%, transparent 100%)",
          }}
        />

        <div className="p-7 flex flex-col gap-6">
          {/* Top Telemetry Row */}
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span
                className="jjdr-dot-pulse inline-block w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: "var(--run-fg)" }}
              />
              <span
                className="font-mono-code text-[10.5px] font-bold tracking-[0.14em] uppercase truncate"
                style={{ color: "var(--run-fg)" }}
              >
                {copy.code}
              </span>
              {stepIdx > 0 && (
                <span
                  className="font-mono-code text-[10px] tabular-nums opacity-70 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  {stepIdx}/{pipeline.length}
                </span>
              )}
            </div>

            <div
              className="inline-flex items-center gap-1.5 font-mono-code text-[11px] tabular-nums shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <span
                className="truncate max-w-[120px]"
                style={{ color: "var(--text-secondary)" }}
                title={agentName}
              >
                {agentName}
              </span>
              <span aria-hidden="true">·</span>
              <span>{formatElapsed(elapsedMs)}</span>
            </div>
          </div>

          {/* Editorial Title Block */}
          <div className="flex flex-col gap-1.5 text-left">
            <h2
              className="text-[20px] font-extrabold tracking-tight leading-snug"
              style={{ color: "var(--text-primary)" }}
            >
              {copy.headline}
            </h2>
            <p
              className="text-[12.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {copy.subtitle}
            </p>
          </div>

          {/* Single Razor-Thin 2px Sweeping Precision Hairline */}
          <div
            className="relative h-[2px] w-full rounded-full overflow-hidden"
            style={{ background: "var(--divider)" }}
          >
            <div
              className="jjdr-flow-beam absolute inset-y-0 left-0 w-1/3 rounded-full"
              style={{
                background:
                  "linear-gradient(90deg, transparent 0%, var(--run-fg) 50%, transparent 100%)",
              }}
            />
          </div>

          {/* Calm 1-Line Atomic Live Activity Digest (O(1) leaf, 0-duplicate, Zero-Blur) */}
          {isAiRunning && digestAddress && prWorkingMode !== "detecting" && (
            <FlowWorkingLiveDigestBar address={digestAddress} />
          )}

          {/* Editorial Goal Quote Block */}
          {flow.goal.trim() && (
            <div
              className="pl-3.5 py-0.5 flex flex-col gap-0.5 text-left"
              style={{ borderLeft: "2px solid var(--accent-border)" }}
            >
              <span
                className="font-mono-code text-[9.5px] font-bold tracking-[0.14em] uppercase"
                style={{ color: "var(--text-faint)" }}
              >
                GOAL
              </span>
              <span
                className="text-xs leading-relaxed line-clamp-2 break-words"
                style={{ color: "var(--text-primary)" }}
              >
                {flow.goal}
              </span>
            </div>
          )}

          {/* Idea #2: Zero-IPC live worktree change counter during Build / ActionGate */}
          {hasBuildProgressDelta && (
            <div
              className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl font-mono-code text-[11px] tabular-nums"
              style={{
                background: "var(--stage-solid)",
                border: "1px solid var(--divider)",
                color: "var(--text-secondary)",
              }}
            >
              <span>현재 변경 {buildProgressStats.dirtyCount}개 파일</span>
              {(buildProgressStats.addedLines > 0 ||
                buildProgressStats.deletedLines > 0) && (
                <span className="inline-flex items-center gap-1 font-semibold">
                  <span style={{ color: "var(--ready-fg)" }}>
                    +{buildProgressStats.addedLines}
                  </span>
                  <span style={{ color: "var(--text-faint)" }}>/</span>
                  <span style={{ color: "var(--warn-fg)" }}>
                    -{buildProgressStats.deletedLines}
                  </span>
                </span>
              )}
            </div>
          )}

          {/* Quiet Utility Footer */}
          <div
            className="pt-4 flex items-center justify-between gap-2 flex-wrap"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              {showDocCheckBtn && docFile && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onManualDocCheck}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--text-secondary)" }}
                  title={`${docFile} 생성 여부 즉시 확인`}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>문서 확인</span>
                </button>
              )}
              {desc.capabilities.canPeekApprovedPlan && hasApprovedPlanRef && onPeekPlan && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onPeekPlan}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--accent)" }}
                >
                  <BookOpen className="w-3 h-3" />
                  <span>계획서 보기</span>
                </button>
              )}
              {!isAiRunning && prWorkingMode !== "detecting" && onRetryPrompt && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onRetryPrompt}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--action-fg)" }}
                  title="AI가 응답을 시작하지 않은 경우 지시를 다시 전송합니다"
                >
                  <Play className="w-3 h-3" />
                  <span>지시 다시 보내기</span>
                </button>
              )}
            </div>

            {prWorkingMode !== "detecting" && skipLabel && onForceSkip && (
              <button
                type="button"
                disabled={busy}
                onClick={onForceSkip}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium cursor-pointer hover:underline disabled:opacity-40"
                style={{ color: "var(--text-faint)" }}
                title="AI 완료를 기다리지 않고 지금 강제로 다음 단계로 건너뜁니다"
              >
                <SkipForward className="w-3 h-3" />
                <span>강제 스킵 · {skipLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
