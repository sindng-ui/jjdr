import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, X } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { jumpToNextActionable } from "../../hooks/useGlobalShortcuts";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import { formatElapsed } from "../../utils/format";
import { normalizePath } from "../../workers/dashboardLogic";

const RunningWorkerPopoverRow = React.memo(function RunningWorkerPopoverRow({
  session,
  onSelect,
}: {
  session: EnrichedSession;
  onSelect: (session: EnrichedSession) => void;
}) {
  const normWt = normalizePath(session.worktreePath);
  const displayName = useAppStore(
    (s) => s.worktreeMeta[normWt]?.display_name?.trim() || ""
  );
  const autoJob = useAppStore((s) => s.autoReviewJobsByWorktree[normWt]);
  const primaryTitle = displayName || session.branch || session.projectName;
  const showBranchSub =
    Boolean(displayName) &&
    Boolean(session.branch) &&
    displayName !== session.branch;
  const fallbackActivity =
    session.liveDigest !== undefined
      ? null
      : extractLiveActivityDetail(
          session.previewLines,
          session.terminal.status?.msg
        );
  const digest =
    session.liveDigest !== undefined
      ? session.liveDigest
      : fallbackActivity?.digest ?? null;
  const digestStage =
    session.liveDigest !== undefined
      ? session.liveDigestStage ?? null
      : fallbackActivity?.stage ?? null;

  return (
    <button
      type="button"
      onClick={() => onSelect(session)}
      className="w-full text-left px-2.5 py-2 rounded-xl transition-opacity hover:opacity-95 cursor-pointer space-y-0.5"
      style={{
        background: "var(--input-bg)",
        border: "1px solid var(--divider)",
      }}
      title={`${session.projectName} · ${primaryTitle}${showBranchSub ? ` (${session.branch})` : ""}`}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: session.projectColor }}
          />
          <span
            className="font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {primaryTitle}
          </span>
        </div>
        <span
          className="text-[10.5px] font-mono-code shrink-0 tabular-nums"
          style={{ color: "var(--run-fg)" }}
        >
          {session.agentLabel} · {formatElapsed(session.elapsedMs)}
        </span>
      </div>
      <div className="flex items-center gap-1.5 text-[10.5px] min-w-0">
        <span
          className="truncate"
          style={{ color: "var(--text-secondary)" }}
        >
          {session.projectName}
          {showBranchSub ? ` · ${session.branch}` : ""}
        </span>
        {autoJob && (
          <span
            className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-code font-bold shrink-0"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            Auto-Review #{autoJob.pr_number}
          </span>
        )}
      </div>
      {digest && (
        <div
          className="text-[11px] font-mono-code min-w-0"
          style={{ color: "var(--text-muted)" }}
        >
          <LiveDigestLine
            digest={digest}
            stage={digestStage}
            prefix="▸"
            className="w-full"
          />
        </div>
      )}
    </button>
  );
});

/**
 * Mounted ONLY while the Run popover is open so closed state holds zero
 * subscriptions to `computed.globalRunning`.
 */
const RunningWorkersPopover = React.memo(function RunningWorkersPopover({
  onClose,
}: {
  onClose: () => void;
}) {
  const runningSessions = useAppStore((s) => s.computed.globalRunning);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const handleSelectSession = useCallback(
    (session: EnrichedSession) => {
      onClose();
      const ui = useUiStore.getState();
      // Respect strict Reviews no-terminal rule and exit Alt+W split so user lands on target worker
      if (ui.viewMode === "reviews") {
        ui.setViewMode("radar");
      } else if (ui.docTerminalSplitMode) {
        ui.setViewMode(ui.viewMode);
      }
      if (ui.activeGroup !== "All" && session.projectGroup !== ui.activeGroup) {
        ui.setActiveGroup("All");
      }
      if (
        ui.selectedProjectId &&
        session.projectId &&
        ui.selectedProjectId !== session.projectId
      ) {
        ui.setSelectedProjectId(null);
      }
      if (ui.searchQuery.trim()) {
        ui.setSearchQuery("");
      }
      const ck = cardKeyForSession(session);
      ui.setSelectedCardKey(ck);
      ui.setSelectedAddress(session.address);
      if (session.terminal.state === "live") {
        ui.setAttachedAddress(session.address);
        ui.requestTerminalFocus();
      } else {
        showToast("실행 중인 터미널 연결을 찾을 수 없습니다", "info", 1800);
      }
    },
    [onClose, showToast]
  );

  return (
    <div
      className="absolute left-0 top-full mt-1.5 z-50 w-80 rounded-[18px] p-3 space-y-2 shadow-xl"
      style={{
        background: "var(--modal-bg)",
        border: "1px solid var(--modal-border)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-xs font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          Running Workers ({runningSessions.length})
        </span>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-full jjdr-ghost-btn cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {runningSessions.length === 0 ? (
        <div
          className="text-xs py-4 text-center"
          style={{ color: "var(--text-muted)" }}
        >
          현재 실행 중인 AI 워커가 없습니다.
        </div>
      ) : (
        <div className="space-y-1.5 max-h-72 overflow-y-auto">
          {runningSessions.slice(0, 12).map((session) => (
            <RunningWorkerPopoverRow
              key={session.address}
              session={session}
              onSelect={handleSelectSession}
            />
          ))}
        </div>
      )}
    </div>
  );
});

/**
 * Split interactive status capsule in TopStatusBar:
 * - Action click -> jumps directly to needs_you card
 * - Ready click -> jumps directly to ready card
 * - Run click -> opens lightweight live digest popover
 */
export const TopBarStatusCapsule = React.memo(function TopBarStatusCapsule() {
  const counts = useAppStore((s) => s.computed.globalCounts);

  const [runOpen, setRunOpen] = useState(false);
  const [allClearFlash, setAllClearFlash] = useState(false);
  const handleCloseRun = useCallback(() => setRunOpen(false), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const prevActionableRef = useRef(counts.needsYou + counts.ready);
  const allClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const actionable = counts.needsYou + counts.ready;
    if (prevActionableRef.current > 0 && actionable === 0) {
      setAllClearFlash(true);
      if (allClearTimerRef.current !== null) {
        clearTimeout(allClearTimerRef.current);
      }
      allClearTimerRef.current = setTimeout(() => {
        allClearTimerRef.current = null;
        setAllClearFlash(false);
      }, 1500);
    }
    prevActionableRef.current = actionable;
  }, [counts.needsYou, counts.ready]);

  useEffect(() => {
    return () => {
      if (allClearTimerRef.current !== null) {
        clearTimeout(allClearTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!runOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setRunOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [runOpen]);

  const isAllCalm =
    counts.needsYou === 0 && counts.ready === 0 && counts.running === 0;
  const hasActionable = counts.needsYou > 0 || counts.ready > 0;

  const segments: React.ReactNode[] = [];

  if (counts.needsYou > 0) {
    segments.push(
      <button
        key="action"
        type="button"
        onClick={() => {
          setRunOpen(false);
          const ui = useUiStore.getState();
          if (ui.docTerminalSplitMode && ui.viewMode === "zen") {
            ui.returnToZenInbox();
          } else if (ui.viewMode === "zen") {
            ui.requestZenSkip();
          } else {
            jumpToNextActionable(1, "needs_you");
          }
        }}
        title="승인/확인 필요한 세션으로 즉시 이동 (Action)"
        className="jjdr-ghost-btn inline-flex items-center gap-1.5 px-2 py-1 rounded-full cursor-pointer font-semibold"
        style={{ color: "var(--action-fg)" }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
          style={{ background: "var(--action-fg)" }}
        />
        <span>{counts.needsYou}</span>
        <span className="hidden sm:inline text-[11px] font-medium">Action</span>
      </button>
    );
  }

  if (counts.ready > 0) {
    segments.push(
      <button
        key="ready"
        type="button"
        onClick={() => {
          setRunOpen(false);
          jumpToNextActionable(1, "ready");
        }}
        title="완료된 세션으로 즉시 이동 (Ready)"
        className="jjdr-ghost-btn inline-flex items-center gap-1.5 px-2 py-1 rounded-full cursor-pointer font-semibold"
        style={{ color: "var(--ready-fg)" }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full"
          style={{ background: "var(--ready-fg)" }}
        />
        <span>{counts.ready}</span>
        <span className="hidden sm:inline text-[11px] font-medium">Ready</span>
      </button>
    );
  }

  if (counts.running > 0) {
    segments.push(
      <button
        key="run"
        type="button"
        onClick={() => setRunOpen((v) => !v)}
        title="실행 중 AI 워커 1줄 라이브 요약 보기 (Run)"
        className="jjdr-ghost-btn inline-flex items-center gap-1 px-2 py-1 rounded-full cursor-pointer font-medium"
        style={{ color: "var(--run-fg)" }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse"
          style={{ background: "var(--run-fg)" }}
        />
        <span>{counts.running}</span>
        <span className="hidden sm:inline text-[11px]">Run</span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>
    );
  }

  return (
    <div
      ref={containerRef}
      data-no-drag="true"
      className={`relative flex items-center rounded-full p-0.5 text-xs tabular-nums ${
        allClearFlash ? "jjdr-all-clear-breath" : ""
      }`}
      style={{
        background: "var(--card-idle-bg)",
        border: "1px solid var(--divider)",
      }}
    >
      {isAllCalm ? (
        <button
          type="button"
          onClick={() => setRunOpen((v) => !v)}
          title="모든 세션 대기 중 · 클릭하여 실행 중 워커 확인"
          className="jjdr-ghost-btn inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full cursor-pointer text-[11.5px]"
          style={{ color: "var(--text-muted)" }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: "var(--ready-fg)", opacity: 0.85 }}
          />
          <span>All clear</span>
          <ChevronDown className="w-3 h-3 opacity-65" />
        </button>
      ) : (
        segments.map((node, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && (
              <span
                className="text-[10px]"
                style={{ color: "var(--text-faint)", opacity: 0.35 }}
              >
                ·
              </span>
            )}
            {node}
          </React.Fragment>
        ))
      )}

      {hasActionable && (
        <>
          <span
            className="w-px h-3 mx-0.5 shrink-0"
            style={{ background: "var(--divider)" }}
          />
          <button
            type="button"
            onClick={() => {
              setRunOpen(false);
              const ui = useUiStore.getState();
              if (ui.docTerminalSplitMode && ui.viewMode === "zen") {
                ui.returnToZenInbox();
              } else if (ui.viewMode === "zen") {
                ui.requestZenSkip();
              } else {
                jumpToNextActionable();
              }
            }}
            title="다음 확인 필요한 세션으로 점프 (Ctrl+N)"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <span>Next</span>
            <ArrowRight className="w-3 h-3" />
          </button>
        </>
      )}

      {runOpen && <RunningWorkersPopover onClose={handleCloseRun} />}
    </div>
  );
});
