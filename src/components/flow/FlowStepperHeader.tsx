import React, { useEffect, useState } from "react";
import {
  Check,
  Compass,
  FolderOpen,
  LogOut,
  Share,
  SkipForward,
} from "lucide-react";
import type { FlowStageId, FlowState } from "../../types/flow";
import {
  FLOW_PRESET_META,
  FLOW_STAGE_META,
  FLOW_STAGE_ORDER,
  getFlowStageDocFile,
  getFlowStageRecord,
} from "../../utils/flowMachine";

interface FlowStepperHeaderProps {
  flow: FlowState;
  viewingStage: FlowStageId;
  canExportCurrentDoc: boolean;
  returnToZenInbox?: boolean;
  busy?: boolean;
  isAiRunning?: boolean;
  onSelectStage: (stage: FlowStageId) => void;
  onSkipToStage: (stage: FlowStageId) => void;
  onExportDoc: () => void;
  onBrowseFiles: () => void;
  onExitSplit: () => void;
}

export const FlowStepperHeader = React.memo(function FlowStepperHeader({
  flow,
  viewingStage,
  canExportCurrentDoc,
  returnToZenInbox = false,
  busy = false,
  isAiRunning = false,
  onSelectStage,
  onSkipToStage,
  onExportDoc,
  onBrowseFiles,
  onExitSplit,
}: FlowStepperHeaderProps) {
  const [pendingJumpStage, setPendingJumpStage] = useState<FlowStageId | null>(
    null
  );

  useEffect(() => {
    setPendingJumpStage(null);
  }, [flow.id, flow.current_stage]);

  useEffect(() => {
    if (!pendingJumpStage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPendingJumpStage(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pendingJumpStage]);

  const curIdx = FLOW_STAGE_ORDER.indexOf(flow.current_stage);
  const presetMeta =
    flow.preset && flow.preset !== "full"
      ? FLOW_PRESET_META[flow.preset]
      : undefined;

  const handleStepClick = (stage: FlowStageId) => {
    const rec = getFlowStageRecord(flow, stage);
    if (stage === flow.current_stage) {
      setPendingJumpStage(null);
      onSelectStage(stage);
      return;
    }
    if (rec.status === "done" || (rec.doc_updated_ms && getFlowStageDocFile(stage, flow))) {
      setPendingJumpStage(null);
      onSelectStage(stage);
      return;
    }
    setPendingJumpStage((prev) => (prev === stage ? null : stage));
  };

  return (
    <div
      className="shrink-0 px-3.5 py-2.5 flex flex-col gap-2 select-none"
      style={{
        background: "var(--card-bg)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      {/* Row 1: Flow Goal + Utility Controls */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <Compass
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="text-xs font-extrabold truncate"
                style={{ color: "var(--text-primary)" }}
                title={flow.goal || flow.branch}
              >
                {flow.goal.trim() || flow.branch}
              </span>
              {flow.goal.trim() && (
                <span
                  className="hidden sm:inline text-[10.5px] font-mono-code truncate shrink-0 max-w-[100px]"
                  style={{ color: "var(--text-faint)" }}
                  title={flow.branch}
                >
                  {flow.branch}
                </span>
              )}
              {presetMeta && (
                <span
                  className="font-mono-code text-[9.5px] font-bold tracking-wider uppercase px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    background: "var(--accent-soft)",
                    border: "1px solid var(--accent-border)",
                    color: "var(--accent)",
                  }}
                  title={presetMeta.description}
                >
                  {presetMeta.badge}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {canExportCurrentDoc && (
            <button
              type="button"
              onClick={onExportDoc}
              title="현재 Flow 문서를 프로젝트 docs/ 폴더로 내보내기"
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Share className="w-3 h-3" />
              <span className="hidden xl:inline">docs/ 내보내기</span>
            </button>
          )}
          <button
            type="button"
            onClick={onBrowseFiles}
            title="일반 좌문서 파일 탐색기로 전환"
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <FolderOpen className="w-3 h-3" />
            <span className="hidden xl:inline">파일</span>
          </button>
          <button
            type="button"
            onClick={onExitSplit}
            title={
              returnToZenInbox
                ? "Zen Inbox로 돌아가기 (Esc / Alt+W)"
                : "좌문서|우터미널 모드 나가기 (Alt+W / Esc)"
            }
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <LogOut className="w-3 h-3" />
            <span>{returnToZenInbox ? "Inbox" : "Alt+W"}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Interactive 6-Stage Stepper */}
      <div className="flex items-center gap-1 flex-wrap">
        {FLOW_STAGE_ORDER.map((stage, i) => {
          const meta = FLOW_STAGE_META[stage];
          const rec = getFlowStageRecord(flow, stage);
          const isViewing = viewingStage === stage;
          const isCurrent = flow.current_stage === stage;
          const isAwaiting = rec.status === "awaiting_approval";
          const isDone = rec.status === "done";
          const isSkipped = rec.status === "skipped";

          const pillStyle: React.CSSProperties = isAwaiting
            ? {
                background: "var(--action-soft)",
                border: `1px solid ${
                  isViewing ? "var(--action-fg)" : "var(--action-border)"
                }`,
                color: "var(--action-fg)",
              }
            : isCurrent
            ? {
                background: "var(--accent-soft)",
                border: `1px solid ${
                  isViewing ? "var(--accent)" : "var(--accent-border)"
                }`,
                color: "var(--accent)",
              }
            : isDone
            ? {
                background: isViewing ? "var(--ready-soft)" : "var(--pill-bg)",
                border: `1px solid ${
                  isViewing ? "var(--ready-fg)" : "var(--ready-border)"
                }`,
                color: "var(--ready-fg)",
              }
            : isSkipped
            ? {
                background: "transparent",
                border: `1px dashed ${
                  isViewing ? "var(--accent)" : "var(--divider)"
                }`,
                color: "var(--text-faint)",
              }
            : {
                background: "transparent",
                border: `1px solid ${
                  isViewing ? "var(--accent-border)" : "var(--divider)"
                }`,
                color: "var(--text-muted)",
              };

          return (
            <React.Fragment key={stage}>
              <button
                type="button"
                onClick={() => handleStepClick(stage)}
                style={pillStyle}
                title={`${meta.label} (${rec.status}) — ${meta.description}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold cursor-pointer transition-opacity hover:opacity-90"
              >
                {isDone ? (
                  <Check className="w-3 h-3 shrink-0" />
                ) : isSkipped ? (
                  <SkipForward className="w-2.5 h-2.5 shrink-0 opacity-75" />
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background: isAwaiting
                        ? "var(--action-fg)"
                        : isCurrent
                        ? "var(--accent)"
                        : "var(--text-faint)",
                    }}
                  />
                )}
                <span>
                  {stage === "pr" && flow.pr_number
                    ? `PR #${flow.pr_number}`
                    : stage === "code_review" && (flow.review_tracker?.current_round ?? 0) > 0
                    ? `${meta.shortLabel} R${flow.review_tracker?.current_round}`
                    : meta.shortLabel}
                </span>
              </button>
              {i < FLOW_STAGE_ORDER.length - 1 && (
                <span
                  className="text-[10px] opacity-40"
                  style={{ color: "var(--text-faint)" }}
                  aria-hidden="true"
                >
                  ›
                </span>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Inline instant jump/skip confirm strip */}
      {pendingJumpStage && (
        <div
          data-flow-feedback-open="true"
          className="px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px]"
          style={{
            background: "var(--warn-soft)",
            border: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
          }}
        >
          <span className="truncate font-semibold">
            {isAiRunning
              ? "우측 AI 작업이 완료된 뒤 단계를 이동할 수 있습니다."
              : FLOW_STAGE_ORDER.indexOf(pendingJumpStage) < curIdx
              ? `'${FLOW_STAGE_META[pendingJumpStage].label}' 단계로 되돌아가서 진행할까요?`
              : getFlowStageRecord(flow, pendingJumpStage).status === "skipped"
              ? `건너뛴 '${FLOW_STAGE_META[pendingJumpStage].label}' 단계를 다시 실행할까요?`
              : `중간 단계를 스킵하고 '${FLOW_STAGE_META[pendingJumpStage].label}' 단계로 바로 이동할까요?`}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={busy || isAiRunning}
              onClick={() => {
                const target = pendingJumpStage;
                setPendingJumpStage(null);
                onSkipToStage(target);
              }}
              className="jjdr-primary-btn px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
            >
              이동
            </button>
            <button
              type="button"
              onClick={() => setPendingJumpStage(null)}
              className="px-2 py-0.5 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              취소
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
