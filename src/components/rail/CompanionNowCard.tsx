import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileDiff,
  MessageSquareText,
  Send,
  ShieldAlert,
  SkipForward,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { getWorkerPersona } from "../../utils/workerPersona";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { normalizePath } from "../../workers/dashboardLogic";
import { openExternalUrl, requestPreviewRefresh } from "../../services/tauriBridge";
import { toggleCompanionWindowMode } from "../../services/tauriCompanionBridge";
import {
  buildReviewCommentFixPrompt,
  findWorktreeMatchForPr,
} from "../../utils/prWorktreeActions";
import { WorkerMonsterAvatar } from "../zen/WorkerMonsterAvatar";
import { QuickReplyBar } from "../shared/QuickReplyBar";
import { StatusBadge } from "../shared/StatusBadge";

interface CompanionNowCardProps {
  onOpenTerminal: (cardKey: string, address: string) => void;
  onOpenDiff: (session: EnrichedSession) => void;
}

/**
 * Top slot of Companion Rail: surfaces the single highest-priority actionable
 * session (or unread PR review comment alert) with Zero-Terminal Quick Reply.
 * Collapses to a 1-line All Clear pill when nothing needs attention.
 */
export const CompanionNowCard = React.memo(function CompanionNowCard({
  onOpenTerminal,
  onOpenDiff,
}: CompanionNowCardProps) {
  const needsYou = useAppStore((s) => s.computed.byBucket.needs_you);
  const ready = useAppStore((s) => s.computed.byBucket.ready);
  const runningCount = useAppStore((s) => s.computed.globalCounts.running);

  const reviewAlerts = useUiStore((s) => s.reviewCommentAlerts);
  const dismissReviewAlert = useUiStore((s) => s.dismissReviewCommentAlert);
  const openZenReviews = useUiStore((s) => s.openZenReviews);

  const [skipIdx, setSkipIdx] = useState(0);

  const actionableList = useMemo(() => {
    const merged = [...needsYou, ...ready].filter(
      (s) => s.terminal.state === "live"
    );
    const seen = new Set<string>();
    const unique: EnrichedSession[] = [];
    for (const s of merged) {
      const key = cardKeyForSession(s);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(s);
      }
    }
    return unique;
  }, [needsYou, ready]);

  const topReviewAlert = reviewAlerts[0] ?? null;
  const safeIndex =
    actionableList.length > 0 ? skipIdx % actionableList.length : 0;
  const topSession = actionableList[safeIndex] ?? null;
  const topCardKey = topSession ? cardKeyForSession(topSession) : "";
  const topAddress = topSession?.address ?? "";
  const topNormPath = topSession ? normalizePath(topSession.worktreePath) : "";
  const topCustomName = useAppStore((s) =>
    topNormPath ? s.worktreeMeta[topNormPath]?.display_name?.trim() || "" : ""
  );
  const previewBoxRef = useRef<HTMLDivElement>(null);

  const previewTail = useMemo(
    () =>
      topSession
        ? topSession.previewLines
            .map((l) => l.trimEnd())
            .filter((l) => l.trim().length > 0)
            .slice(-3)
            .join("\n")
        : "",
    [topSession]
  );

  useEffect(() => {
    if (!topAddress) return;
    void requestPreviewRefresh(topAddress).catch(() => {});
  }, [topAddress]);

  useEffect(() => {
    const el = previewBoxRef.current;
    if (el && previewTail) {
      el.scrollTop = el.scrollHeight;
    }
  }, [previewTail]);

  const handleOpenTopTerminal = useCallback(() => {
    if (!topAddress) return;
    onOpenTerminal(topCardKey, topAddress);
  }, [onOpenTerminal, topCardKey, topAddress]);

  const handleRequestCommentFix = useCallback(() => {
    if (!topReviewAlert) return;
    const { computed } = useAppStore.getState();
    const match = findWorktreeMatchForPr(
      topReviewAlert.repoUrl,
      topReviewAlert.headBranch,
      computed.matrixLanes,
      computed.allSessions
    );
    const ui = useUiStore.getState();
    if (!match) {
      ui.showToast(
        `브랜치 '${topReviewAlert.headBranch}'의 로컬 Worktree를 찾지 못했습니다.`,
        "info",
        3000
      );
      return;
    }
    const commentFixTemplate =
      useAppStore.getState().settings.team?.comment_fix_prompt_template;
    const repoName =
      topReviewAlert.repoUrl.split("/").pop() || topReviewAlert.repoUrl;
    const prompt = buildReviewCommentFixPrompt(
      topReviewAlert.prNumber,
      topReviewAlert.prUrl,
      topReviewAlert.reviewerId,
      {
        template: commentFixTemplate,
        prTitle: topReviewAlert.prTitle,
        headBranch: topReviewAlert.headBranch,
        repoName,
      }
    );
    const authoredList = useAppStore.getState().authoredReviews;
    const matchedPr =
      authoredList.find(
        (entry) =>
          entry.request.pr_number === topReviewAlert.prNumber &&
          (entry.request.repo_url === topReviewAlert.repoUrl ||
            entry.request.pr_url === topReviewAlert.prUrl ||
            entry.request.head_branch === topReviewAlert.headBranch)
      ) ??
      authoredList.find(
        (entry) =>
          entry.request.pr_url === topReviewAlert.prUrl ||
          entry.request.head_branch === topReviewAlert.headBranch
      );
    const matchedAssignment = matchedPr?.assignments.find(
      (a) =>
        a.reviewer_id.toLowerCase() === topReviewAlert.reviewerId.toLowerCase()
    );
    ui.openQuickDispatch({
      projectId: match.projectId ?? undefined,
      worktreePath: match.worktreePath,
      initialPrompt: prompt,
      heading: `PR #${topReviewAlert.prNumber} 리뷰 코멘트 반영 (@${topReviewAlert.reviewerId})`,
      reviewFixContext: {
        repoUrl: matchedPr?.request.repo_url || topReviewAlert.repoUrl,
        prNumber: topReviewAlert.prNumber,
        prUrl: topReviewAlert.prUrl,
        headBranch: topReviewAlert.headBranch,
        baseHeadSha: matchedPr?.request.head_sha ?? "",
        reviewerId: topReviewAlert.reviewerId,
        modelTier: matchedAssignment?.requested_tier ?? undefined,
      },
    });
    dismissReviewAlert(topReviewAlert.id);
  }, [topReviewAlert, dismissReviewAlert]);

  if (topReviewAlert) {
    const isApproved = topReviewAlert.status === "approved";
    const isChanges = topReviewAlert.status === "changes_requested";
    const alertAccent = isChanges
      ? "var(--action-fg)"
      : isApproved
      ? "var(--ready-fg)"
      : "var(--accent)";
    const alertBorder = isChanges
      ? "var(--action-border)"
      : isApproved
      ? "var(--ready-border)"
      : "var(--accent-border)";
    const alertHeaderLabel = isApproved
      ? `PR #${topReviewAlert.prNumber} 리뷰 승인`
      : isChanges
      ? `PR #${topReviewAlert.prNumber} 수정 요청`
      : `PR #${topReviewAlert.prNumber} 리뷰 코멘트`;

    return (
      <section
        className="rounded-[18px] p-3 space-y-2 shrink-0"
        style={{
          background: "var(--card-bg)",
          border: `1px solid ${alertBorder}`,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 min-w-0">
            {isApproved ? (
              <CheckCircle2
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: alertAccent }}
              />
            ) : isChanges ? (
              <ShieldAlert
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: alertAccent }}
              />
            ) : (
              <MessageSquareText
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: alertAccent }}
              />
            )}
            <span
              className="text-[11px] font-extrabold uppercase tracking-wide"
              style={{ color: alertAccent }}
            >
              {alertHeaderLabel}
            </span>
          </div>
          <span
            className="text-[10px] font-mono-code shrink-0"
            style={{ color: "var(--text-muted)" }}
          >
            @{topReviewAlert.reviewerId}
          </span>
        </div>

        <div
          className="text-xs font-bold truncate"
          style={{ color: "var(--text-primary)" }}
          title={topReviewAlert.prTitle}
        >
          {topReviewAlert.prTitle}
        </div>

        {topReviewAlert.detail && (
          <div
            className="text-[11px] line-clamp-2"
            style={{ color: "var(--text-secondary)" }}
          >
            {topReviewAlert.detail}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {isApproved ? (
            <>
              <button
                type="button"
                onClick={() => void openExternalUrl(topReviewAlert.prUrl)}
                className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                <span>PR 열기</span>
              </button>
              <button
                type="button"
                onClick={handleRequestCommentFix}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
                title="승인 코멘트 내용을 AI에게 전달"
              >
                <Send className="w-3 h-3" />
                <span>AI 코멘트 반영</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleRequestCommentFix}
                className="jjdr-primary-btn inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                title="미리 설정한 코멘트 반영 프롬프트로 AI에게 수정 지시 전달"
              >
                <Send className="w-3 h-3" />
                <span>AI 코멘트 반영</span>
              </button>
              <button
                type="button"
                onClick={() => void openExternalUrl(topReviewAlert.prUrl)}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                style={{
                  color: "var(--accent)",
                  borderColor: "var(--accent-border)",
                }}
              >
                <ExternalLink className="w-3 h-3" />
                <span>PR 열기</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              dismissReviewAlert(topReviewAlert.id);
              openZenReviews();
              void toggleCompanionWindowMode(false).catch(() => {});
            }}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>Reviews</span>
          </button>
          <button
            type="button"
            onClick={() => dismissReviewAlert(topReviewAlert.id)}
            className="ml-auto text-[11px] font-semibold px-2 py-1 rounded-full cursor-pointer hover:bg-black/10"
            style={{ color: "var(--text-muted)" }}
          >
            확인
          </button>
        </div>
      </section>
    );
  }

  if (!topSession) {
    return (
      <section
        className="rounded-[16px] px-3 py-2 flex items-center justify-between gap-2 shrink-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="inline-flex items-center gap-2 min-w-0">
          <Sparkles
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--ready-fg)" }}
          />
          <span
            className="text-xs font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            All Clear
          </span>
        </div>
        <span
          className="text-[11px] font-mono-code tabular-nums shrink-0"
          style={{ color: "var(--text-muted)" }}
        >
          {runningCount > 0 ? `${runningCount} Working` : "Time to chill"}
        </span>
      </section>
    );
  }

  const cardKey = cardKeyForSession(topSession);
  const normPath = topNormPath;
  const customName = topCustomName;
  const title = customName || topSession.branch || topSession.projectName;
  const persona = getWorkerPersona(normPath || topSession.address);
  const isAction = topSession.bucket === "needs_you";

  return (
    <section
      className="rounded-[18px] p-3 space-y-2 shrink-0"
      style={{
        background: "var(--card-bg)",
        border: `1px solid ${
          isAction ? "var(--action-border)" : "var(--ready-border)"
        }`,
      }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <WorkerMonsterAvatar
            persona={persona}
            mood={isAction ? "alert" : "ready"}
            size={28}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: topSession.projectColor }}
              />
              <span
                className="text-xs font-extrabold truncate"
                style={{ color: "var(--text-primary)" }}
                title={title}
              >
                {title}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[10px]">
              <StatusBadge bucket={topSession.bucket} />
              <span
                className="font-mono-code truncate"
                style={{ color: "var(--text-muted)" }}
              >
                {topSession.projectName} · {topSession.agentLabel}
              </span>
            </div>
          </div>
        </div>

        {actionableList.length > 1 && (
          <button
            type="button"
            onClick={() => setSkipIdx((n) => n + 1)}
            title="다음 대기 카드 보기"
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>
              {safeIndex + 1}/{actionableList.length}
            </span>
            <SkipForward className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* 3-line Preview Snippet */}
      {previewTail && (
        <div
          ref={previewBoxRef}
          className="rounded-xl px-2.5 py-2 text-[11px] leading-snug font-mono-code whitespace-pre-wrap break-words max-h-20 overflow-y-auto"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
            color: "var(--text-secondary)",
          }}
        >
          {previewTail}
        </div>
      )}

      {/* Zero-Terminal Quick Reply */}
      <QuickReplyBar
        session={topSession}
        compact
        onOpenTerminal={handleOpenTopTerminal}
      />

      {/* Footer Micro Actions */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5 text-[11px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onOpenDiff(topSession)}
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <FileDiff className="w-3 h-3" />
            <span>Diff</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenTerminal(cardKey, topSession.address)}
            className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Terminal className="w-3 h-3" />
            <span>터미널</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            useAppStore
              .getState()
              .acknowledgeTurn(topSession.address, topSession.terminal.turn);
          }}
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full font-bold cursor-pointer transition-opacity hover:opacity-90"
          style={{
            background: "var(--ready-soft)",
            color: "var(--ready-fg)",
            border: "1px solid var(--ready-border)",
          }}
          title="확인 완료 처리"
        >
          <CheckCircle2 className="w-3 h-3" />
          <span>확인 완료</span>
        </button>
      </div>
    </section>
  );
});
