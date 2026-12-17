import React, { useCallback, useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import {
  ExternalLink,
  FolderOpen,
  MessageSquarePlus,
  OctagonX,
  RefreshCw,
  SendHorizontal,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { useXtermSession } from "../../hooks/useXtermSession";
import {
  approveTerminal,
  interruptTerminal,
  openExternalUrl,
  openInExplorer,
  popoutExternalTerminal,
  sendTerminalText,
} from "../../services/tauriBridge";
import { dispatchQuickReply } from "../../utils/quickReply";

interface ReviewTerminalInspectorProps {
  hiddenGrace?: boolean;
}

/**
 * Lazy-loaded embedded XTerm inspector for troubleshooting & interacting with
 * running or preserved (`gh_missing`) Auto-Review AI terminals in Review-Only Mode.
 * Reuses `useXtermSession` (2-stage attach, IME bridge, WebGL/DOM recovery) and
 * provides a 1-click troubleshooting bar + 1-line quick reply input.
 */
export const ReviewTerminalInspector = React.memo(
  function ReviewTerminalInspector({
    hiddenGrace = false,
  }: ReviewTerminalInspectorProps) {
    const target = useReviewOnlyUiStore((s) => s.reviewTerminalTarget);
    const closeReviewTerminal = useReviewOnlyUiStore(
      (s) => s.closeReviewTerminal
    );
    const showToast = useUiStore((s) => s.showToast);

    const addr = target?.address ?? null;
    const liveSubAddr = hiddenGrace ? null : addr;
    const liveSubReqId = hiddenGrace ? null : target?.requestId ?? null;
    const job = useAppStore((s) =>
      liveSubReqId
        ? s.autoReviewJobs.find((j) => j.request_id === liveSubReqId) ?? null
        : null
    );
    const term = useAppStore((s) =>
      liveSubAddr ? s.terminals[liveSubAddr] : undefined
    );

    const containerRef = useRef<HTMLDivElement | null>(null);
    const [replyDraft, setReplyDraft] = useState("");
    const [sending, setSending] = useState(false);

    useEffect(() => {
      setReplyDraft("");
    }, [addr]);

    const { statusText, rendererMode, fitNow, focusNow, forceRefresh } =
      useXtermSession(containerRef, addr, {
        slot: "primary",
        autoFocusOnAttach: true,
        hiddenGrace,
      });

    useEffect(() => {
      if (!hiddenGrace && addr) {
        const id = setTimeout(() => {
          fitNow();
          focusNow();
        }, 120);
        return () => clearTimeout(id);
      }
    }, [hiddenGrace, addr, fitNow, focusNow]);

    const isLive = term?.state === "live";
    const isBlocked =
      isLive &&
      term?.status?.state === "blocked" &&
      ["permission", "approval", "confirm"].includes(
        (term?.status?.kind ?? "").toLowerCase()
      );

    const handleApprove = useCallback(async () => {
      if (!addr) return;
      try {
        await approveTerminal(addr);
        showToast("권한 승인 전송됨", "success", 1400);
      } catch (err) {
        showToast(`승인 실패: ${String(err)}`, "error");
      }
    }, [addr, showToast]);

    const handleInterrupt = useCallback(async () => {
      if (!addr) return;
      try {
        await interruptTerminal(addr);
        showToast("Ctrl+C 인터럽트 전송됨", "info", 1400);
      } catch (err) {
        showToast(`중단 실패: ${String(err)}`, "error");
      }
    }, [addr, showToast]);

    const handleNudgePostComment = useCallback(async () => {
      if (!addr || !job) return;
      const msg = `지금까지 분석한 리뷰 내용을 PR #${job.pr_number} (${job.pr_url})에 GitHub 코멘트로 즉시 등록하고, 마크다운 리포트를 저장해 주세요.`;
      try {
        await sendTerminalText(addr, msg, true);
        showToast("GitHub 코멘트 등록 재촉 메시지 전송됨", "success", 1800);
      } catch (err) {
        showToast(`전송 실패: ${String(err)}`, "error");
      }
    }, [addr, job, showToast]);

    const handlePopout = useCallback(async () => {
      if (!addr) return;
      try {
        await popoutExternalTerminal(addr);
      } catch (err) {
        showToast(`외부 터미널 열기 실패: ${String(err)}`, "error");
      }
    }, [addr, showToast]);

    const handleOpenFolder = useCallback(async () => {
      const p = job?.worktree_path || term?.cwd;
      if (!p) return;
      try {
        await openInExplorer(p);
      } catch (err) {
        showToast(`폴더 열기 실패: ${String(err)}`, "error");
      }
    }, [job?.worktree_path, term?.cwd, showToast]);

    const handleSendQuickReply = useCallback(
      async (e: React.FormEvent) => {
        e.preventDefault();
        const text = replyDraft.trim();
        if (!addr || !text || sending) return;
        setSending(true);
        try {
          await dispatchQuickReply(addr, text);
          setReplyDraft("");
        } catch (err) {
          showToast(`전송 실패: ${String(err)}`, "error");
        } finally {
          setSending(false);
        }
      },
      [addr, replyDraft, sending, showToast]
    );

    return (
      <aside
        className="flex-1 min-w-[440px] h-full min-h-0 flex flex-col p-2.5 pl-1"
      >
        <div
          className="flex-1 min-h-0 rounded-[18px] overflow-hidden flex flex-col"
          style={{
            background: "var(--term-bg)",
            border: "1px solid var(--term-border)",
          }}
        >
          {/* Header + Troubleshooting Action Bar */}
          <div
            className="px-3 py-2 flex items-center justify-between gap-2 shrink-0 flex-wrap"
            style={{
              background: "var(--card-bg)",
              borderBottom: "1px solid var(--divider)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Terminal
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="font-mono-code text-xs font-bold shrink-0"
                style={{ color: "var(--text-primary)" }}
              >
                {job ? `PR #${job.pr_number}` : addr ?? "Terminal"}
              </span>
              {job && (
                <span
                  className="text-[11px] truncate max-w-[160px]"
                  style={{ color: "var(--text-muted)" }}
                  title={job.pr_title}
                >
                  @{job.author_id} · {job.pr_title}
                </span>
              )}
              <span
                className="text-[10px] font-mono-code px-1.5 py-0.2 rounded-full shrink-0"
                style={{
                  background: isLive ? "var(--ready-soft)" : "var(--pill-bg)",
                  color: isLive ? "var(--ready-fg)" : "var(--text-muted)",
                }}
              >
                {isLive ? term?.status?.state ?? "live" : statusText || "detached"}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {isBlocked && (
                <button
                  type="button"
                  onClick={() => void handleApprove()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-bold cursor-pointer"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  <ShieldCheck className="w-3 h-3" />
                  <span>승인</span>
                </button>
              )}

              {isLive && job && (
                <button
                  type="button"
                  onClick={() => void handleNudgePostComment()}
                  title="AI에게 지금까지 분석한 내용으로 GitHub PR 코멘트를 즉시 등록하도록 요청"
                  className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
                  style={{ color: "var(--accent)" }}
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  <span>코멘트 재촉</span>
                </button>
              )}

              {isLive && (
                <button
                  type="button"
                  onClick={() => void handleInterrupt()}
                  title="Ctrl+C 중단 전송"
                  className="jjdr-pill p-1 rounded-full cursor-pointer"
                  style={{ color: "var(--action-fg)" }}
                >
                  <OctagonX className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={forceRefresh}
                title={`화면 복구 (현재 렌더러: ${rendererMode})`}
                className="jjdr-pill p-1 rounded-full cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>

              {addr && (
                <button
                  type="button"
                  onClick={() => void handlePopout()}
                  title="외부 콘솔 창으로 열기 (hc attach)"
                  className="jjdr-pill p-1 rounded-full cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}

              {(job?.worktree_path || term?.cwd) && (
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  title="워크트리 폴더 탐색기에서 열기"
                  className="jjdr-pill p-1 rounded-full cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
              )}

              {job?.pr_url && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(job.pr_url)}
                  title="GitHub PR 열기"
                  className="jjdr-pill px-2 py-1 rounded-full text-[10px] font-semibold cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  PR ↗
                </button>
              )}

              <button
                type="button"
                onClick={closeReviewTerminal}
                title="터미널 닫고 작은 창으로 복귀 (Esc)"
                className="p-1 rounded-full hover:bg-black/15 cursor-pointer ml-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Embedded XTerm Host */}
          <div className="flex-1 min-h-0 relative px-2 py-1.5 overflow-hidden">
            <div ref={containerRef} className="w-full h-full" />
          </div>

          {/* 1-Line Quick Reply / Nudge Bar */}
          {isLive && (
            <form
              onSubmit={(e) => void handleSendQuickReply(e)}
              className="px-2.5 py-2 flex items-center gap-1.5 shrink-0"
              style={{
                background: "var(--card-bg)",
                borderTop: "1px solid var(--divider)",
              }}
            >
              <input
                type="text"
                value={replyDraft}
                onChange={(e) => setReplyDraft(e.target.value)}
                placeholder="AI 터미널에 바로 메시지 전송 (Enter)..."
                className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-full text-[11.5px]"
              />
              <button
                type="submit"
                disabled={sending || !replyDraft.trim()}
                className="jjdr-primary-btn h-7 px-3 rounded-full inline-flex items-center gap-1 text-[11px] font-bold cursor-pointer disabled:opacity-40"
              >
                <SendHorizontal className="w-3 h-3" />
                <span>전송</span>
              </button>
            </form>
          )}
        </div>
      </aside>
    );
  }
);
