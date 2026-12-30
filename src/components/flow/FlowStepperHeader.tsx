import React, { useEffect, useState } from "react";
import {
  Check,
  Compass,
  FolderOpen,
  LogOut,
  Settings2,
  Share,
  SkipForward,
} from "lucide-react";
import type { FlowStageId, FlowState } from "../../types/flow";
import {
  FLOW_PRESET_META,
  getFlowStageDocFile,
  getFlowStageRecord,
} from "../../utils/flowMachine";
import {
  formatFlowStepperStageLabel,
  getEffectiveFlowPipeline,
  getFlowStageDescriptor,
} from "../../utils/flowRegistry";
import { FlowAutopilotToggle } from "./FlowAutopilotToggle";

interface FlowStepperHeaderProps {
  flow: FlowState;
  worktreeName?: string;
  viewingStage: FlowStageId;
  canExportCurrentDoc: boolean;
  returnToZenInbox?: boolean;
  busy?: boolean;
  isAiRunning?: boolean;
  onSelectStage: (stage: FlowStageId) => void;
  onSkipToStage: (
    stage: FlowStageId,
    markIntermediate?: "skipped" | "done"
  ) => void;
  onExportDoc: () => void;
  onBrowseFiles: () => void;
  onExitSplit: () => void;
  onOpenPipelineConfig?: () => void;
  onToggleAutopilot?: (enabled: boolean) => void;
}

export const FlowStepperHeader = React.memo(function FlowStepperHeader({
  flow,
  worktreeName,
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
  onOpenPipelineConfig,
  onToggleAutopilot,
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

  const pipeline = getEffectiveFlowPipeline(flow);
  const curIdx = pipeline.indexOf(flow.current_stage);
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

  const primaryName = worktreeName?.trim() || flow.branch;
  const compactGoal = flow.goal.replace(/\s+/g, " ").trim();
  const goalSnippet =
    compactGoal && compactGoal !== primaryName ? compactGoal : null;

  return (
    <div
      className="shrink-0 px-3.5 py-2.5 flex flex-col gap-2 select-none"
      style={{
        background: "var(--card-bg)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      {/* Row 1: Worktree Name + Goal Snippet + Utility Controls */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Compass
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
              <span
                className={`text-xs font-extrabold truncate ${
                  goalSnippet ? "shrink-0 max-w-[65%]" : "min-w-0"
                }`}
                style={{ color: "var(--text-primary)" }}
                title={
                  goalSnippet ? `${primaryName} · ${goalSnippet}` : primaryName
                }
              >
                {primaryName}
              </span>
              {goalSnippet && (
                <span
                  className="min-w-0 truncate text-[11px] font-medium"
                  style={{ color: "var(--text-muted)" }}
                  title={goalSnippet}
                >
                  {goalSnippet}
                </span>
              )}
            </div>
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

        <div className="flex items-center gap-1.5 shrink-0">
          {onToggleAutopilot && (
            <FlowAutopilotToggle
              variant="pill"
              enabled={Boolean(flow.autopilot?.enabled)}
              status={flow.autopilot?.status ?? "off"}
              projectId={flow.project_id}
              prUrl={flow.pr_url}
              disabled={busy}
              onToggle={onToggleAutopilot}
            />
          )}
          {onOpenPipelineConfig && (
            <button
              type="button"
              onClick={onOpenPipelineConfig}
              title="프로젝트별 Flow 단계 및 스킬 체인 설정"
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Settings2 className="w-3 h-3" />
              <span className="hidden xl:inline">단계·스킬</span>
            </button>
          )}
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
            title="일반 좌문서 파일 탐색기로 전환 (Alt+W)"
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
                ? "Zen Inbox로 돌아가기 (Esc / Alt+Shift+W)"
                : "Flow 분할 모드 나가기 (Esc / Alt+Shift+W)"
            }
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <LogOut className="w-3 h-3" />
            <span>{returnToZenInbox ? "Inbox" : "Esc"}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Interactive Dynamic Stage Stepper */}
      <div className="flex items-center gap-1 flex-wrap">
        {pipeline.map((stage, i) => {
          const meta = getFlowStageDescriptor(stage, flow);
          const rec = getFlowStageRecord(flow, stage);
          const isViewing = viewingStage === stage;
          const isCurrent = flow.current_stage === stage;
          const isAwaiting =
            rec.status === "awaiting_approval" && !(isCurrent && isAiRunning);
          const isDone = rec.status === "done";
          const isSkipped = rec.status === "skipped";
          const statusLabelKo =
            rec.status === "awaiting_approval"
              ? isCurrent && isAiRunning
                ? "진행 중"
                : "결재 대기"
              : rec.status === "active"
              ? "진행 중"
              : rec.status === "done"
              ? "완료"
              : rec.status === "skipped"
              ? "건너뜀"
              : "대기";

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
                title={`${meta.label} (${statusLabelKo}) — ${meta.description}`}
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
                <span>{formatFlowStepperStageLabel(flow, stage)}</span>
              </button>
              {i < pipeline.length - 1 && (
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
      {pendingJumpStage && (() => {
        const pendingIdx = pipeline.indexOf(pendingJumpStage);
        const pendingRec = getFlowStageRecord(flow, pendingJumpStage);
        const pendingLabel = getFlowStageDescriptor(pendingJumpStage, flow).label;
        const isForwardSyncJump =
          pendingIdx > curIdx && pendingRec.status !== "skipped";
        return (
          <div
            data-flow-feedback-open="true"
            className="px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 text-[11px] flex-wrap"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }}
          >
            <span className="truncate font-semibold">
              {isAiRunning
                ? "우측 AI 작업이 완료된 뒤 단계를 이동할 수 있습니다."
                : pendingIdx < curIdx
                ? `'${pendingLabel}' 단계로 되돌아가서 진행할까요?`
                : pendingRec.status === "skipped"
                ? `건너뛴 '${pendingLabel}' 단계를 다시 실행할까요?`
                : `'${pendingLabel}' 단계로 이동합니다. 이전 단계 상태를 어떻게 맞출까요?`}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {isForwardSyncJump ? (
                <>
                  <button
                    type="button"
                    disabled={busy || isAiRunning}
                    onClick={() => {
                      const target = pendingJumpStage;
                      setPendingJumpStage(null);
                      onSkipToStage(target, "done");
                    }}
                    className="jjdr-primary-btn px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
                    title="우측 터미널에서 이미 진행한 이전 단계를 완료(Done)로 맞추고 이동합니다"
                  >
                    완료로 맞추고 이동
                  </button>
                  <button
                    type="button"
                    disabled={busy || isAiRunning}
                    onClick={() => {
                      const target = pendingJumpStage;
                      setPendingJumpStage(null);
                      onSkipToStage(target, "skipped");
                    }}
                    className="jjdr-pill px-2.5 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                    style={{ color: "var(--text-primary)" }}
                    title="중간 단계를 스킵(Skipped) 처리하고 이동합니다"
                  >
                    스킵으로 이동
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy || isAiRunning}
                  onClick={() => {
                    const target = pendingJumpStage;
                    setPendingJumpStage(null);
                    onSkipToStage(target, "skipped");
                  }}
                  className="jjdr-primary-btn px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
                >
                  이동
                </button>
              )}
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
        );
      })()}
    </div>
  );
});
