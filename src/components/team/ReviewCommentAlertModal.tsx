import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  MessageSquareText,
  Send,
  ShieldAlert,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore, type ReviewCommentAlert } from "../../store/useUiStore";
import {
  openExternalUrl,
  sendTerminalKeys,
  sendTerminalText,
} from "../../services/tauriBridge";
import {
  buildReviewCommentFixPrompt,
  findWorktreeMatchForPr,
} from "../../utils/prWorktreeActions";

function findMatchingWorktreeTarget(alert: ReviewCommentAlert) {
  const { computed } = useAppStore.getState();
  return findWorktreeMatchForPr(
    alert.repoUrl,
    alert.headBranch,
    computed.matrixLanes,
    computed.allSessions
  );
}

/**
 * Always-on-top (`z-[100]`) modal announcing newly posted PR review comments from teammates,
 * regardless of the user's current view (Radar / Queue / Zen / Terminal / Modals).
 */
export const ReviewCommentAlertModal = React.memo(
  function ReviewCommentAlertModal() {
    const alerts = useUiStore((s) => s.reviewCommentAlerts);
    const companionMode = useUiStore((s) => s.companionMode);
    const dismissAlert = useUiStore((s) => s.dismissReviewCommentAlert);
    const clearAlerts = useUiStore((s) => s.clearReviewCommentAlerts);
    const openZenReviews = useUiStore((s) => s.openZenReviews);
    const showToast = useUiStore((s) => s.showToast);

    const [sendingFix, setSendingFix] = useState(false);

    const current = alerts[0] ?? null;

    useEffect(() => {
      if (!current || companionMode) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          dismissAlert(current.id);
        }
      };
      window.addEventListener("keydown", onKeyDown, true);
      return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [current, companionMode, dismissAlert]);

    const handleOpenPr = useCallback(() => {
      if (!current?.prUrl) return;
      void openExternalUrl(current.prUrl).catch((err) =>
        showToast(`PR 열기 실패: ${String(err)}`, "error")
      );
    }, [current, showToast]);

    const handleSendToAi = useCallback(async () => {
      if (!current || sendingFix) return;
      const target = findMatchingWorktreeTarget(current);
      if (!target) {
        showToast(
          `브랜치 '${current.headBranch}'에 해당하는 로컬 Worktree를 찾지 못했습니다. PR을 열어 확인해 주세요.`,
          "info",
          3600
        );
        return;
      }

      const ui = useUiStore.getState();
      const commentFixTemplate =
        useAppStore.getState().settings.team?.comment_fix_prompt_template;
      const repoName =
        current.repoUrl.split("/").pop() || current.repoUrl;
      const prompt = buildReviewCommentFixPrompt(
        current.prNumber,
        current.prUrl,
        current.reviewerId,
        {
          template: commentFixTemplate,
          prTitle: current.prTitle,
          headBranch: current.headBranch,
          repoName,
        }
      );

      // In Reviews view, never open the right terminal drawer — route through Quick Dispatch pre-fill
      if (ui.viewMode === "reviews") {
        const authoredList =
          useAppStore.getState().authoredReviewsByPr[current.prNumber] ?? [];
        const matchedPr =
          authoredList.find(
            (entry) =>
              entry.request.pr_url === current.prUrl ||
              entry.request.head_branch === current.headBranch
          ) ?? authoredList[0];
        const matchedAssignment = matchedPr?.assignments.find(
          (a) =>
            a.reviewer_id.toLowerCase() === current.reviewerId.toLowerCase()
        );
        ui.openQuickDispatch({
          projectId: target.projectId ?? undefined,
          worktreePath: target.worktreePath,
          initialPrompt: prompt,
          heading: `PR #${current.prNumber} 리뷰 코멘트 반영 (@${current.reviewerId})`,
          reviewFixContext: {
            repoUrl: matchedPr?.request.repo_url || current.repoUrl,
            prNumber: current.prNumber,
            prUrl: current.prUrl,
            headBranch: current.headBranch,
            baseHeadSha: matchedPr?.request.head_sha ?? "",
            reviewerId: current.reviewerId,
            modelTier: matchedAssignment?.requested_tier ?? undefined,
          },
        });
        dismissAlert(current.id);
        return;
      }

      if (target.session) {
        setSendingFix(true);
        try {
          await sendTerminalText(target.session.address, prompt, true);
          await new Promise<void>((resolve) => setTimeout(resolve, 90));
          await sendTerminalKeys(target.session.address, ["enter"]);
          const curUi = useUiStore.getState();
          curUi.recordTerminalSubmit(target.session.address);
          if (curUi.viewMode === "reviews") {
            curUi.setViewMode("radar");
          }
          curUi.setSelectedCardKey(target.cardKey);
          curUi.setSelectedAddress(target.session.address);
          curUi.setAttachedAddress(target.session.address);
          curUi.setTerminalDrawerOpen(true);
          curUi.requestTerminalFocus();
          showToast(
            `@${current.reviewerId} 리뷰 반영 지시를 ${target.session.agentLabel || "AI"}에 전달했습니다`,
            "success",
            2600
          );
          dismissAlert(current.id);
        } catch (err) {
          showToast(`AI 전달 실패: ${String(err)}`, "error", 3500);
        } finally {
          setSendingFix(false);
        }
      } else {
        ui.setViewMode("radar");
        ui.setSelectedCardKey(target.cardKey);
        ui.setTerminalDrawerOpen(true);
        showToast(
          `브랜치 '${current.headBranch}'에 실행 중인 AI가 없어 해당 카드로 이동했습니다`,
          "info",
          3000
        );
        dismissAlert(current.id);
      }
    }, [current, sendingFix, dismissAlert, showToast]);

    if (!current || companionMode) return null;

    const isApproved = current.status === "approved";
    const isChanges = current.status === "changes_requested";
    const accent = isChanges
      ? "var(--action-fg)"
      : isApproved
      ? "var(--ready-fg)"
      : "var(--accent)";
    const accentSoft = isChanges
      ? "var(--action-soft)"
      : isApproved
      ? "var(--ready-soft)"
      : "var(--accent-soft)";
    const statusText = isApproved
      ? "리뷰 승인 (Approved)"
      : isChanges
      ? "수정 요청 (Changes Requested)"
      : "리뷰 코멘트 등록됨";

    const timeLabel =
      current.updatedMs > 0
        ? new Date(current.updatedMs).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "";

    return (
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center p-4"
        style={{ background: "rgba(0, 0, 0, 0.62)" }}
      >
        <div
          role="dialog"
          aria-modal="true"
          className="w-full max-w-[520px] rounded-[22px] shadow-2xl overflow-hidden flex flex-col"
          style={{
            background: "var(--modal-bg)",
            border: `2px solid ${accent}`,
            color: "var(--text-primary)",
          }}
        >
          {/* Header */}
          <div
            className="px-5 py-4 flex items-start justify-between gap-3"
            style={{
              background: accentSoft,
              borderBottom: "1px solid var(--divider)",
            }}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <span
                className="mt-0.5 w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0"
                style={{ background: accent, color: "#0b0f1c" }}
              >
                {isApproved ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : isChanges ? (
                  <ShieldAlert className="w-4 h-4" />
                ) : (
                  <MessageSquareText className="w-4 h-4" />
                )}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="text-xs font-extrabold tracking-tight"
                    style={{ color: accent }}
                  >
                    {statusText}
                  </span>
                  {alerts.length > 1 && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums"
                      style={{
                        background: "var(--modal-bg)",
                        color: "var(--text-secondary)",
                        border: "1px solid var(--divider)",
                      }}
                    >
                      1 / {alerts.length}
                    </span>
                  )}
                </div>
                <h3 className="text-[15px] font-extrabold tracking-tight mt-0.5 truncate">
                  {isApproved
                    ? `@${current.reviewerId}님이 PR #${current.prNumber} 리뷰를 승인했습니다`
                    : isChanges
                    ? `@${current.reviewerId}님이 PR #${current.prNumber}에 수정을 요청했습니다`
                    : `@${current.reviewerId}님이 PR #${current.prNumber}에 리뷰 코멘트를 남겼습니다`}
                </h3>
              </div>
            </div>

            <button
              type="button"
              onClick={() => dismissAlert(current.id)}
              title="닫기 (Esc)"
              className="p-1.5 rounded-full hover:bg-black/20 transition-colors cursor-pointer shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="px-5 py-4 space-y-3">
            <div
              className="rounded-2xl p-3.5 space-y-1.5"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--input-border)",
              }}
            >
              <div className="flex items-center gap-2 text-xs font-bold">
                <GitPullRequest
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: accent }}
                />
                <span className="truncate">
                  #{current.prNumber} {current.prTitle || current.headBranch}
                </span>
              </div>
              <div
                className="flex items-center gap-2 text-[11px] font-mono-code"
                style={{ color: "var(--text-muted)" }}
              >
                <span className="truncate">{current.headBranch}</span>
                {timeLabel && <span>· {timeLabel}</span>}
              </div>
              {current.detail && (
                <p
                  className="text-xs pt-1 leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {current.detail}
                </p>
              )}
            </div>

            <p className="text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {isApproved
                ? "리뷰가 승인되었습니다. GitHub PR에서 최종 상태를 확인하고 머지를 진행할 수 있습니다."
                : isChanges
                ? "GitHub PR에서 수정 요청 내용을 확인하거나, 해당 브랜치의 AI CLI에 바로 수정 지시를 전달할 수 있습니다."
                : "GitHub PR에서 리뷰 코멘트를 확인하거나, 해당 브랜치의 AI CLI에 바로 수정 지시를 전달할 수 있습니다."}
            </p>
          </div>

          {/* Actions */}
          <div
            className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleOpenPr}
                className={
                  isApproved
                    ? "inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-opacity hover:opacity-90"
                    : "jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                }
                style={
                  isApproved
                    ? { background: accent, color: "#0b0f1c" }
                    : { color: "var(--text-primary)" }
                }
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>PR 열기</span>
              </button>
              <button
                type="button"
                disabled={sendingFix}
                onClick={() => void handleSendToAi()}
                className={
                  isApproved
                    ? "jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                    : "inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-50"
                }
                style={
                  isApproved
                    ? { color: "var(--text-primary)" }
                    : { background: accent, color: "#0b0f1c" }
                }
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {sendingFix
                    ? "전달 중..."
                    : isApproved
                    ? "AI에게 코멘트 전달"
                    : "AI에게 수정 지시 전달"}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  openZenReviews();
                  dismissAlert(current.id);
                }}
                className="px-3 py-1.5 rounded-full text-xs font-semibold hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                Reviews 보기
              </button>
              {alerts.length > 1 && (
                <button
                  type="button"
                  onClick={clearAlerts}
                  className="px-2.5 py-1.5 rounded-full text-[11px] font-medium hover:bg-white/10 transition-colors cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  모두 닫기
                </button>
              )}
              <button
                type="button"
                onClick={() => dismissAlert(current.id)}
                className="jjdr-pill px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                {alerts.length > 1 ? "다음" : "확인"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);
