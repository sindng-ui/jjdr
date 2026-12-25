import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  FlaskConical,
  MessageSquare,
  Pencil,
  Send,
  SkipForward,
} from "lucide-react";
import type { FlowStageId } from "../../types/flow";
import type { FlowGateActionModel } from "../../utils/flowMachine";
import { useUiStore } from "../../store/useUiStore";
import { hasBlockingModalOpen } from "../../utils/modalGuard";
import {
  DEFAULT_SESSION_CHOICE,
  FlowSessionPicker,
  type FlowSessionChoice,
} from "./FlowSessionPicker";

export { DEFAULT_SESSION_CHOICE, type FlowSessionChoice };

const TOP_BANNER_HEADLINE: Record<FlowStageId, string> = {
  plan: "📋 계획서가 준비되었습니다 — 검토 후 승인하세요",
  build: "📘 승인된 계획서 참고 중 — 구현 완료 후 다음 단계를 선택하세요",
  self_review: "🔍 자체 리뷰 리포트가 준비되었습니다 — 결과를 확인하세요",
  pr: "🚀 PR 초안이 준비되었습니다 — 확인 후 발행하세요",
  code_review: "💬 코드 리뷰 상세 로그(04-pr-log.md)를 열람 중입니다",
  cleanup: "✨ PR 회고 요약(05-summary.md)을 열람 중입니다",
};

interface FlowGateActionBarProps {
  model: FlowGateActionModel;
  worktreePath?: string;
  busy: boolean;
  isAiRunning?: boolean;
  waitingForStageDoc?: boolean;
  isViewingCurrentStage: boolean;
  canEditViewingDoc?: boolean;
  onRunPrimary: (choice: FlowSessionChoice, isDraftPr: boolean) => void;
  onRunSecondaryDirectPr: () => void;
  onRunSecondaryPrDraft?: () => void;
  onRunSkip: () => void;
  onSubmitFeedback: (feedback: string) => void;
  onStartEditDoc: () => void;
  onRunLocalVerify: () => void;
  onReturnToCurrentStage: () => void;
  onReturnToWorking?: () => void;
}

/**
 * Prominent Top Decision Banner rendered above a rendered Markdown Flow document.
 * Locks/hides next-stage actions while the right-pane AI CLI is actively running.
 */
export const FlowGateActionBar = React.memo(function FlowGateActionBar({
  model,
  worktreePath,
  busy,
  isAiRunning = false,
  waitingForStageDoc = false,
  isViewingCurrentStage,
  canEditViewingDoc,
  onRunPrimary,
  onRunSecondaryDirectPr,
  onRunSecondaryPrDraft,
  onRunSkip,
  onSubmitFeedback,
  onStartEditDoc,
  onRunLocalVerify,
  onReturnToCurrentStage,
  onReturnToWorking,
}: FlowGateActionBarProps) {
  const [sessionChoice, setSessionChoice] = useState<FlowSessionChoice>(
    DEFAULT_SESSION_CHOICE
  );
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [draftPr, setDraftPr] = useState(false);
  const feedbackFormRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    setSessionChoice(DEFAULT_SESSION_CHOICE);
    setFeedbackOpen(false);
    setFeedbackText("");
    setDraftPr(false);
  }, [model.stage, worktreePath]);

  // Dismiss open feedback bar on Escape or outside pointerdown
  useEffect(() => {
    if (!feedbackOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setFeedbackOpen(false);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        feedbackFormRef.current &&
        !feedbackFormRef.current.contains(target)
      ) {
        const el = target as HTMLElement;
        if (!el.closest?.("[data-flow-feedback-toggle='true']")) {
          setFeedbackOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [feedbackOpen]);

  // Ctrl+Enter approves/advances when focus is outside inputs and XTerm
  useEffect(() => {
    if (
      !isViewingCurrentStage ||
      !model.primary ||
      waitingForStageDoc ||
      isAiRunning
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.repeat || e.defaultPrevented) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== "Enter") {
        return;
      }
      if (hasBlockingModalOpen(useUiStore.getState())) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === "TEXTAREA" ||
          active.tagName === "INPUT" ||
          active.tagName === "SELECT" ||
          active.isContentEditable ||
          active.closest(".xterm"))
      ) {
        return;
      }
      e.preventDefault();
      if (!busy) onRunPrimary(sessionChoice, draftPr);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isViewingCurrentStage,
    model.primary,
    waitingForStageDoc,
    isAiRunning,
    busy,
    onRunPrimary,
    sessionChoice,
    draftPr,
  ]);

  const handleSendFeedback = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = feedbackText.trim();
    if (!trimmed || busy) return;
    onSubmitFeedback(trimmed);
    setFeedbackText("");
    setFeedbackOpen(false);
  };

  // Locked calm strip when user peeks a doc while AI is actively working
  if (isAiRunning && isViewingCurrentStage) {
    return (
      <div
        className="shrink-0 mx-3.5 mt-3 mb-1 px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-xs"
        style={{
          background: "var(--run-soft)",
          border: "1px solid var(--run-border)",
          color: "var(--run-fg)",
        }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="jjdr-dot-pulse inline-block w-2 h-2 rounded-full shrink-0"
            style={{ background: "var(--run-fg)" }}
          />
          <span className="font-bold truncate">
            우측 AI 작업 진행 중… 완료되면 다음 선택지가 열립니다
          </span>
        </div>
        {onReturnToWorking && (
          <button
            type="button"
            onClick={onReturnToWorking}
            className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
            style={{ color: "var(--text-primary)" }}
          >
            <ArrowLeft className="w-3 h-3" />
            <span>진행 화면으로</span>
          </button>
        )}
      </div>
    );
  }

  if (!isViewingCurrentStage) {
    const canEditPastDoc = canEditViewingDoc ?? model.canEditDoc;
    return (
      <div
        className="shrink-0 mx-3.5 mt-3 mb-1 px-4 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-xs"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <span
          className="font-semibold truncate min-w-0"
          style={{ color: "var(--text-muted)" }}
        >
          이전 단계 문서를 열람 중입니다.
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          {canEditPastDoc && (
            <button
              type="button"
              disabled={busy}
              onClick={onStartEditDoc}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
            >
              <Pencil className="w-3 h-3 shrink-0" />
              <span>편집</span>
            </button>
          )}
          <button
            type="button"
            onClick={onReturnToCurrentStage}
            className="jjdr-primary-btn px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
          >
            현재 단계로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="shrink-0 relative mx-3.5 mt-3 mb-1 px-4 py-3.5 rounded-2xl flex flex-col gap-2.5"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--accent-border)",
      }}
    >
      {/* Prominent contextual decision headline */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span
          className="text-[13px] font-extrabold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {TOP_BANNER_HEADLINE[model.stage]}
        </span>
        <div className="flex items-center gap-1.5">
          {model.stage === "build" && model.isCiOnly && (
            <span
              className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
            >
              CI 검증 프로젝트
            </span>
          )}
          {onReturnToWorking && (
            <button
              type="button"
              onClick={onReturnToWorking}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArrowLeft className="w-3 h-3" />
              <span>
                {model.stage === "code_review"
                  ? "코드리뷰 화면으로"
                  : model.stage === "cleanup"
                  ? "정리 화면으로"
                  : "선택 화면으로"}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Main action row */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {model.primary && (
            <button
              type="button"
              disabled={busy || waitingForStageDoc}
              onClick={() => onRunPrimary(sessionChoice, draftPr)}
              title={
                waitingForStageDoc
                  ? "우측 AI가 단계 문서를 작성 완료하면 활성화됩니다"
                  : "Ctrl+Enter"
              }
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-extrabold cursor-pointer disabled:opacity-40"
            >
              <Check className="w-4 h-4" />
              <span>
                {busy
                  ? "전달 중…"
                  : waitingForStageDoc
                  ? "문서 작성 대기 중…"
                  : model.primary.label}
              </span>
              {!busy && !waitingForStageDoc && (
                <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono-code bg-black/20">
                  Ctrl+Enter
                </span>
              )}
            </button>
          )}

          {model.primary?.supportsSessionPicker && (
            <FlowSessionPicker
              value={sessionChoice}
              onChange={setSessionChoice}
              disabled={busy}
              direction="down"
              align="left"
            />
          )}

          {model.primary?.supportsDraftToggle && (
            <label
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] cursor-pointer"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--pill-border)",
                color: "var(--text-secondary)",
              }}
            >
              <input
                type="checkbox"
                checked={draftPr}
                onChange={(e) => setDraftPr(e.target.checked)}
              />
              <span>Draft</span>
            </label>
          )}

          {model.secondaryDirectPr && (
            <button
              type="button"
              disabled={busy}
              onClick={onRunSecondaryDirectPr}
              className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-primary)" }}
            >
              <span>{model.secondaryDirectPr.label}</span>
            </button>
          )}

          {model.secondaryPrDraft && onRunSecondaryPrDraft && (
            <button
              type="button"
              disabled={busy}
              onClick={onRunSecondaryPrDraft}
              className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-secondary)" }}
              title="03-pr-draft.md 초안을 먼저 작성해 검토한 뒤 PR을 생성합니다"
            >
              <span>{model.secondaryPrDraft.label}</span>
            </button>
          )}

          {model.canRevise && (
            <button
              type="button"
              data-flow-feedback-toggle="true"
              disabled={busy}
              onClick={() => setFeedbackOpen((v) => !v)}
              className={`jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                feedbackOpen ? "jjdr-pill-active" : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              <MessageSquare className="w-3 h-3 shrink-0" />
              <span>수정 요청</span>
            </button>
          )}

          {model.canEditDoc && (
            <button
              type="button"
              disabled={busy}
              onClick={onStartEditDoc}
              className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Pencil className="w-3 h-3" />
              <span>직접 편집</span>
            </button>
          )}

          {model.showLocalVerify && (
            <button
              type="button"
              disabled={busy}
              onClick={onRunLocalVerify}
              className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--ready-fg)" }}
              title="프로젝트에 설정된 Verify Command 실행"
            >
              <FlaskConical className="w-3 h-3" />
              <span>로컬 검증</span>
            </button>
          )}
        </div>

        {/* Right: On-the-spot 1-click Skip */}
        {model.skip && (
          <button
            type="button"
            disabled={busy}
            onClick={onRunSkip}
            className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40 shrink-0"
            style={{ color: "var(--text-muted)" }}
            title="지금 이 단계를 건너뛰고 바로 다음으로 이동"
          >
            <SkipForward className="w-3 h-3" />
            <span>{model.skip.label}</span>
          </button>
        )}
      </div>

      {/* Inline 1-line revision feedback bar */}
      {feedbackOpen && (
        <form
          ref={feedbackFormRef}
          onSubmit={handleSendFeedback}
          data-flow-feedback-open="true"
          className="flex items-center gap-1.5 pt-1"
        >
          <input
            type="text"
            autoFocus
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) {
                if (e.key === "Enter") e.preventDefault();
                return;
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                setFeedbackOpen(false);
              }
            }}
            placeholder="수정 요청 내용을 1줄로 입력 후 Enter…"
            className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-full text-xs"
          />
          <button
            type="submit"
            disabled={!feedbackText.trim() || busy}
            className="jjdr-primary-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-bold disabled:opacity-40 cursor-pointer shrink-0"
          >
            <Send className="w-3 h-3 shrink-0" />
            <span>전송</span>
          </button>
        </form>
      )}
    </div>
  );
});
