import React, { useCallback, useEffect } from "react";
import {
  Clock,
  ExternalLink,
  GitPullRequest,
  Terminal,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { useUiStore } from "../../store/useUiStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { toggleCompanionWindowMode } from "../../services/tauriCompanionBridge";
import { normalizePath } from "../../workers/dashboardLogic";

function formatElapsedKorean(elapsedMs: number): string {
  const totalMins = Math.max(60, Math.floor(elapsedMs / 60_000));
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hours}시간 ${mins}분 경과` : `${hours}시간 경과`;
}

/**
 * Always-on-top (`z-[105]`, Zero-Blur) alert modal notifying the reviewer when
 * an incoming auto-review job has not completed posting its GitHub comment within 1 hour.
 */
export const AutoReviewTimeoutAlertModal = React.memo(
  function AutoReviewTimeoutAlertModal() {
    const alerts = useUiStore((s) => s.autoReviewTimeoutAlerts);
    const isReviewOnly = useAppStore(
      (s) => s.settings.app_mode === "review_only"
    );
    const dismissAlert = useUiStore((s) => s.dismissAutoReviewTimeoutAlert);
    const clearAlerts = useUiStore((s) => s.clearAutoReviewTimeoutAlerts);
    const openZenReviews = useUiStore((s) => s.openZenReviews);
    const showToast = useUiStore((s) => s.showToast);

    const current = alerts[0] ?? null;

    useEffect(() => {
      if (!current) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          dismissAlert(current.id);
        }
      };
      window.addEventListener("keydown", onKeyDown, true);
      return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [current, dismissAlert]);

    const handleOpenTerminal = useCallback(() => {
      if (!current) return;
      if (useAppStore.getState().settings.app_mode === "review_only") {
        if (current.terminalAddress) {
          useReviewOnlyUiStore
            .getState()
            .openReviewTerminal(current.requestId, current.terminalAddress);
        }
        dismissAlert(current.id);
        return;
      }
      const ui = useUiStore.getState();
      ui.setViewMode("radar");
      if (current.worktreePath) {
        ui.setSelectedCardKey(
          `wt::${current.projectId}::${normalizePath(current.worktreePath)}`
        );
      }
      if (current.terminalAddress) {
        ui.setSelectedAddress(current.terminalAddress);
        ui.setAttachedAddress(current.terminalAddress);
        ui.setTerminalDrawerOpen(true);
        ui.requestTerminalFocus();
      }
      if (ui.companionMode) {
        void toggleCompanionWindowMode(false).catch(() => {});
      }
      dismissAlert(current.id);
    }, [current, dismissAlert]);

    const handleOpenPr = useCallback(() => {
      if (!current?.prUrl) return;
      void openExternalUrl(current.prUrl).catch((err) =>
        showToast(`PR 열기 실패: ${String(err)}`, "error")
      );
    }, [current, showToast]);

    const handleOpenReviews = useCallback(() => {
      if (!current) return;
      openZenReviews();
      if (useUiStore.getState().companionMode) {
        void toggleCompanionWindowMode(false).catch(() => {});
      }
      dismissAlert(current.id);
    }, [current, openZenReviews, dismissAlert]);

    if (!current) return null;

    const phaseLabel =
      current.phase === "ready_for_ack"
        ? "로컬 MD만 작성됨 (GitHub 코멘트 미등록)"
        : current.phase === "creating_wt"
        ? "리뷰 Worktree 준비 중 지연"
        : "자동 리뷰 진행 중 (코멘트 미완료)";

    return (
      <div
        className="fixed inset-0 z-[105] flex items-center justify-center p-4"
        style={{ background: "var(--modal-overlay)" }}
      >
        <div
          className="jjdr-modal w-full max-w-lg rounded-[22px] overflow-hidden"
          style={{ borderColor: "var(--warn-border)" }}
        >
          <div
            className="px-5 py-4 flex items-center justify-between gap-3"
            style={{ borderBottom: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                style={{
                  background: "var(--warn-soft)",
                  color: "var(--warn-fg)",
                }}
              >
                <Clock className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3
                    className="text-sm font-extrabold truncate"
                    style={{ color: "var(--warn-fg)" }}
                  >
                    자동 리뷰 1시간 초과 · 미완료
                  </h3>
                  {alerts.length > 1 && (
                    <span
                      className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full"
                      style={{
                        background: "var(--pill-bg)",
                        color: "var(--text-muted)",
                      }}
                    >
                      1 / {alerts.length}
                    </span>
                  )}
                </div>
                <p
                  className="text-[11px] font-mono-code truncate"
                  style={{ color: "var(--text-muted)" }}
                >
                  {formatElapsedKorean(current.elapsedMs)} · {phaseLabel}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => dismissAlert(current.id)}
              title="닫기 (Esc)"
              className="p-1.5 rounded-full cursor-pointer transition-opacity hover:opacity-80"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-5 flex flex-col gap-3.5">
            <div
              className="rounded-2xl p-3.5 flex flex-col gap-1.5"
              style={{
                background: "var(--surface-1)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <GitPullRequest
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: "var(--accent-fg)" }}
                />
                <span
                  className="text-xs font-mono-code font-bold shrink-0"
                  style={{ color: "var(--accent-fg)" }}
                >
                  PR #{current.prNumber}
                </span>
                <span
                  className="text-xs font-bold truncate"
                  style={{ color: "var(--text-primary)" }}
                  title={current.prTitle}
                >
                  {current.prTitle || `PR #${current.prNumber}`}
                </span>
              </div>
              <div
                className="text-[11px] font-mono-code truncate"
                style={{ color: "var(--text-muted)" }}
              >
                요청자 @{current.authorId} · {current.repoUrl}
              </div>
            </div>

            <p
              className="text-xs leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              요청받은 자동 리뷰가 <strong>1시간</strong> 동안 GitHub 코멘트
              등록까지 완료되지 않았습니다. AI CLI의 보안 경고/승인 대기 또는
              응답 지연으로 멈춰 있을 수 있으니 터미널을 확인해 주세요.
            </p>

            <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
              <div className="flex items-center gap-2">
                {current.prUrl && (
                  <button
                    type="button"
                    onClick={handleOpenPr}
                    className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>PR 열기</span>
                  </button>
                )}
                {!isReviewOnly && (
                  <button
                    type="button"
                    onClick={handleOpenReviews}
                    className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>Reviews 보기</span>
                  </button>
                )}
                {alerts.length > 1 && (
                  <button
                    type="button"
                    onClick={clearAlerts}
                    className="text-[11px] underline cursor-pointer px-1"
                    style={{ color: "var(--text-faint)" }}
                  >
                    모두 닫기
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {current.terminalAddress && (
                  <button
                    type="button"
                    onClick={handleOpenTerminal}
                    className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>터미널 보기</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => dismissAlert(current.id)}
                  className="jjdr-pill px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                  style={{ color: "var(--text-primary)" }}
                >
                  확인
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
);
