import React, { useEffect, useState } from "react";
import { CheckCircle2, FastForward, Pause, Play, PowerOff, Users, Zap } from "lucide-react";
import { useFlowStore } from "../../store/useFlowStore";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  formatAutopilotPauseBanner,
  triggerAutopilotImmediateAdvance,
} from "../../utils/flowAutopilot";
import type { FlowState } from "../../types/flow";

interface FlowAutopilotBannerProps {
  flow: FlowState;
  worktreePath: string;
  busy: boolean;
  onPause: () => void;
  onResume: () => void;
  onDisable: () => void;
  onOpenCodeReview?: () => void;
}

/**
 * Slim single-strip Flow Autopilot status / 5-second countdown / pause-reason banner
 * rendered right below `FlowStepperHeader`. Returns `null` (0 DOM, 0 timers) when OFF.
 * Zero-Blur, O(1) countdown selector, `React.memo`.
 */
export const FlowAutopilotBanner = React.memo(function FlowAutopilotBanner({
  flow,
  worktreePath,
  busy,
  onPause,
  onResume,
  onDisable,
  onOpenCodeReview,
}: FlowAutopilotBannerProps) {
  const normWt = normalizePath(worktreePath);
  const countdown = useFlowStore((s) => s.autopilotCountdownByWt[normWt]);
  const [remainingSec, setRemainingSec] = useState(() =>
    countdown ? Math.max(1, Math.ceil((countdown.deadlineMs - Date.now()) / 1000)) : 1
  );

  useEffect(() => {
    if (!countdown) return;
    const computeSec = () =>
      Math.max(1, Math.ceil((countdown.deadlineMs - Date.now()) / 1000));
    setRemainingSec(computeSec());
    const id = setInterval(() => {
      setRemainingSec(computeSec());
    }, 250);
    return () => clearInterval(id);
  }, [countdown]);

  const ap = flow.autopilot;
  if (!ap?.enabled) return null;

  if (ap.status === "completed") {
    const reviewActuallyRequested =
      ap.review_requested_pr != null ||
      (flow.review_tracker?.request_count ?? 0) > 0;
    return (
      <div
        className="shrink-0 px-3.5 py-2 flex items-center justify-between gap-2 text-[11px]"
        style={{
          background: "var(--ready-soft)",
          borderBottom: "1px solid var(--ready-border)",
          color: "var(--ready-fg)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span className="font-bold truncate">
            {flow.pr_number != null && reviewActuallyRequested
              ? `자동 진행 완료 · PR #${flow.pr_number} 리뷰 요청까지 마쳤습니다`
              : flow.pr_number != null
              ? `자동 진행 완료 · PR #${flow.pr_number} (리뷰 요청 미실행)`
              : "자동 진행 완료"}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onDisable}
          className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer hover:underline shrink-0 disabled:opacity-40"
          style={{ color: "var(--text-secondary)" }}
        >
          닫기
        </button>
      </div>
    );
  }

  if (ap.status === "paused") {
    const info = formatAutopilotPauseBanner(ap.pause_reason, ap.pause_detail);
    return (
      <div
        className="shrink-0 px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap text-[11px]"
        style={{
          background: "var(--action-soft)",
          borderBottom: "1px solid var(--action-border)",
          color: "var(--action-fg)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Pause className="w-3.5 h-3.5 shrink-0" />
          <span className="font-extrabold shrink-0">{info.title}</span>
          <span
            className="truncate font-medium"
            style={{ color: "var(--text-primary)" }}
            title={info.detail}
          >
            {info.detail}
            {ap.auto_resumable ? " · 터미널에서 답변하면 자동 재개됩니다" : ""}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {info.showReviewerPickerAction &&
            flow.pr_number != null &&
            onOpenCodeReview && (
              <button
                type="button"
                disabled={busy}
                onClick={onOpenCodeReview}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-primary)" }}
              >
                <Users className="w-3 h-3 shrink-0" />
                <span>리뷰어 지정</span>
              </button>
            )}
          <button
            type="button"
            disabled={busy}
            onClick={onResume}
            className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
          >
            <Play className="w-3 h-3 shrink-0" />
            <span>이어서 진행</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onDisable}
            title="자동 진행 끄기"
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-secondary)" }}
          >
            <PowerOff className="w-3 h-3 shrink-0" />
            <span>끄기</span>
          </button>
        </div>
      </div>
    );
  }

  // `running`: either 5-second cancelable countdown or steady running strip
  if (countdown) {
    return (
      <div
        className="shrink-0 px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap text-[11px]"
        style={{
          background: "var(--run-soft)",
          borderBottom: "1px solid var(--run-border)",
          color: "var(--run-fg)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <Zap className="w-3.5 h-3.5 shrink-0" />
          <span className="font-extrabold tabular-nums">
            {remainingSec}초 후 &apos;{countdown.targetLabel}&apos; 단계로 자동 진행합니다
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => triggerAutopilotImmediateAdvance(normWt)}
            className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
          >
            <FastForward className="w-3 h-3 shrink-0" />
            <span>지금 진행</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onPause}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-bold cursor-pointer disabled:opacity-40"
            style={{ color: "var(--action-fg)", borderColor: "var(--action-border)" }}
          >
            <Pause className="w-3 h-3 shrink-0" />
            <span>멈추기</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="shrink-0 px-3.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
      style={{
        background: "var(--run-soft)",
        borderBottom: "1px solid var(--run-border)",
        color: "var(--run-fg)",
      }}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Zap className="w-3 h-3 shrink-0" />
        <span className="font-bold truncate">
          자동 진행 활성 · 사람 결정이 필요하면 자동으로 멈춥니다
        </span>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={onPause}
        className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer shrink-0 disabled:opacity-40"
        style={{ color: "var(--text-secondary)" }}
      >
        <Pause className="w-3 h-3 shrink-0" />
        <span>일시정지</span>
      </button>
    </div>
  );
});
