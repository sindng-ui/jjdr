import React, { useEffect, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import {
  WORKTREE_CREATE_PHASE_LABEL,
  type PendingWorktreeCreation,
} from "../../store/pendingWorktreeCreateStore";

interface RadarCreatingWorktreeRowProps {
  item: PendingWorktreeCreation;
  onDismiss: (id: string) => void;
}

function formatCreatingElapsed(startedAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem < 10 ? "0" : ""}${rem}s`;
}

function getLongCreatingHint(
  phase: PendingWorktreeCreation["phase"]
): string {
  switch (phase) {
    case "bootstrap":
      return "환경 초기화(setup command) 실행 중…";
    case "launching_ai":
      return "AI 세션 초기화 대기 중…";
    default:
      return "대형 레포 체크아웃 중 (HDD/백신 스캔 시 1~3분 소요 가능)";
  }
}

/**
 * Optimistic 1-line Radar row displayed immediately while a new worktree is
 * being created in the background. Zero-Blur, O(1) background pause, and
 * smooth shrink-out collapse on creation failure.
 */
export const RadarCreatingWorktreeRow = React.memo(
  function RadarCreatingWorktreeRow({
    item,
    onDismiss,
  }: RadarCreatingWorktreeRowProps) {
    const isTimerActive = useUiStore(
      (s) =>
        !s.mainInBackground &&
        !s.companionMode &&
        !s.docTerminalSplitMode &&
        s.viewMode === "radar"
    );
    const [nowMs, setNowMs] = useState(() => Date.now());
    const isCreating = item.status === "creating";
    const isFailed = item.status === "failed";

    useEffect(() => {
      if (!isCreating || !isTimerActive) return;
      setNowMs(Date.now());
      const timer = setInterval(() => {
        setNowMs(Date.now());
      }, 1000);
      return () => clearInterval(timer);
    }, [isCreating, isTimerActive]);

    const phaseLabel = WORKTREE_CREATE_PHASE_LABEL[item.phase];
    const elapsedSec = Math.max(0, Math.floor((nowMs - item.startedAt) / 1000));
    const elapsedText = formatCreatingElapsed(item.startedAt, nowMs);
    const longHint =
      isCreating && elapsedSec >= 30 ? getLongCreatingHint(item.phase) : null;
    const tooltip = isFailed
      ? `Worktree 생성 실패 (${item.branchName})${
          item.errorMessage ? `\n${item.errorMessage}` : ""
        }`
      : `${item.branchName} · ${phaseLabel} (${elapsedText})${
          item.baseBranch ? ` · Base: ${item.baseBranch}` : ""
        }`;

    const rowStyle: React.CSSProperties = isFailed
      ? {
          background: "var(--action-bg)",
          border: "1.5px solid var(--action-border)",
          borderLeft: "3px solid var(--action-fg)",
        }
      : {
          background:
            "color-mix(in srgb, var(--accent-soft) 48%, var(--card-bg))",
          border: "1.5px dashed var(--accent-border)",
        };

    return (
      <div
        className="jjdr-wt-exit-wrap min-w-0"
        data-exiting={item.exiting ? "true" : undefined}
      >
        <div className="jjdr-wt-exit-inner min-w-0">
          <div
            role="status"
            aria-live="polite"
            title={tooltip}
            style={rowStyle}
            className={`relative rounded-[12px] px-3 py-2 select-none transition-colors min-w-0 ${
              item.exiting ? "jjdr-wt-exit" : "jjdr-wt-new-enter"
            }`}
          >
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                {isFailed ? (
                  <AlertCircle
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--action-fg)" }}
                    aria-hidden="true"
                  />
                ) : (
                  <span
                    className="jjdr-run-spinner shrink-0"
                    aria-hidden="true"
                  />
                )}

                {item.prNumber !== null && item.prNumber !== undefined && (
                  <span
                    className="inline-flex items-center shrink-0 px-1.5 py-0.2 rounded-full text-[11px] font-mono-code font-extrabold"
                    style={{
                      background: "var(--accent-soft)",
                      border: "1px solid var(--accent-border)",
                      color: "var(--accent)",
                    }}
                  >
                    #{item.prNumber}
                  </span>
                )}

                <span
                  className="flex-[0_1_auto] min-w-0 text-[14px] font-bold tracking-tight truncate"
                  style={{
                    color: isFailed
                      ? "var(--action-fg)"
                      : "var(--text-primary)",
                  }}
                >
                  {item.branchName}
                </span>

                {isCreating && item.agentLabel && (
                  <span
                    className="hidden sm:inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-semibold shrink-0"
                    style={{
                      background: "var(--pill-bg)",
                      border: "1px solid var(--pill-border)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {item.agentLabel}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isFailed ? (
                  <>
                    <span
                      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0"
                      style={{
                        background: "var(--action-soft)",
                        border: "1px solid var(--action-border)",
                        color: "var(--action-fg)",
                      }}
                    >
                      생성 실패
                    </span>
                    <button
                      type="button"
                      onClick={() => onDismiss(item.id)}
                      title="닫기"
                      aria-label="실패 항목 닫기"
                      className="p-1 rounded-full hover:bg-black/15 cursor-pointer transition-colors"
                      style={{ color: "var(--action-fg)" }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <>
                    <span
                      className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0"
                      style={{
                        background: "var(--accent-soft)",
                        border: "1px solid var(--accent-border)",
                        color: "var(--accent)",
                      }}
                    >
                      {phaseLabel}
                    </span>
                    <span
                      className="text-[11px] font-mono-code font-semibold tabular-nums shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {elapsedText}
                    </span>
                  </>
                )}
              </div>
            </div>

            {longHint && (
              <div
                className="mt-1 pl-6 text-[11px] truncate"
                style={{ color: "var(--text-muted)" }}
              >
                {longHint}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
