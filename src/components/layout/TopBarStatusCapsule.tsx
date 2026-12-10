import React, { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { jumpToNextActionable } from "../../hooks/useGlobalShortcuts";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { extractLiveActivityDigest } from "../../utils/quickReply";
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
  const digest =
    session.liveDigest !== undefined
      ? session.liveDigest
      : extractLiveActivityDigest(
          session.previewLines,
          session.terminal.status?.msg
        );

  return (
    <button
      type="button"
      onClick={() => onSelect(session)}
      className="w-full text-left px-2.5 py-2 rounded-xl hover:bg-white/[0.05] transition-colors cursor-pointer space-y-0.5"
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
          className="text-[11px] font-mono-code truncate"
          style={{ color: "var(--text-muted)" }}
          title={digest}
        >
          ▸ {digest}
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
      // Respect strict Reviews no-terminal rule by switching to Radar first
      if (ui.viewMode === "reviews") {
        ui.setViewMode("radar");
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
      className="absolute left-0 top-10 z-50 w-80 rounded-[18px] p-3 space-y-2 shadow-xl"
      style={{
        background: "var(--modal-bg)",
        border: "1px solid var(--modal-border)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-xs font-extrabold"
          style={{ color: "var(--text-primary)" }}
        >
          Running Workers ({runningSessions.length})
        </span>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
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
  const viewMode = useUiStore((s) => s.viewMode);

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

  return (
    <div
      ref={containerRef}
      data-no-drag="true"
      className={`relative jjdr-pill flex items-center rounded-full p-0.5 text-xs tabular-nums ${
        allClearFlash ? "jjdr-all-clear-breath" : ""
      }`}
    >
      <button
        type="button"
        onClick={() => {
          setRunOpen(false);
          if (viewMode === "zen") {
            useUiStore.getState().requestZenSkip();
          } else {
            jumpToNextActionable(1, "needs_you");
          }
        }}
        title="승인/확인 필요한 세션으로 즉시 이동 (Action)"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-white/[0.06] transition-colors cursor-pointer"
        style={{
          color: counts.needsYou > 0 ? "var(--action-fg)" : "var(--text-faint)",
          fontWeight: counts.needsYou > 0 ? 600 : 400,
        }}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            counts.needsYou > 0 ? "jjdr-dot-pulse" : ""
          }`}
          style={{
            background:
              counts.needsYou > 0 ? "var(--action-fg)" : "var(--text-faint)",
          }}
        />
        <span>{counts.needsYou}</span>
        <span className="hidden sm:inline text-[11px] opacity-85">Action</span>
      </button>

      <span style={{ color: "var(--text-faint)", opacity: 0.35 }}>·</span>

      <button
        type="button"
        onClick={() => {
          setRunOpen(false);
          jumpToNextActionable(1, "ready");
        }}
        title="완료된 세션으로 즉시 이동 (Ready)"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:bg-white/[0.06] transition-colors cursor-pointer"
        style={{
          color: counts.ready > 0 ? "var(--ready-fg)" : "var(--text-faint)",
          fontWeight: counts.ready > 0 ? 600 : 400,
        }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full"
          style={{
            background:
              counts.ready > 0 ? "var(--ready-fg)" : "var(--text-faint)",
          }}
        />
        <span>{counts.ready}</span>
        <span className="hidden sm:inline text-[11px] opacity-85">Ready</span>
      </button>

      <span style={{ color: "var(--text-faint)", opacity: 0.35 }}>·</span>

      <button
        type="button"
        onClick={() => setRunOpen((v) => !v)}
        title="실행 중 AI 워커 1줄 라이브 요약 보기 (Run)"
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full hover:bg-white/[0.06] transition-colors cursor-pointer"
        style={{
          color: counts.running > 0 ? "var(--run-fg)" : "var(--text-faint)",
          fontWeight: counts.running > 0 ? 500 : 400,
        }}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            counts.running > 0 ? "jjdr-dot-pulse" : ""
          }`}
          style={{
            background:
              counts.running > 0 ? "var(--run-fg)" : "var(--text-faint)",
          }}
        />
        <span>{counts.running}</span>
        <span className="hidden sm:inline text-[11px] opacity-85">Run</span>
        <ChevronDown className="w-3 h-3 opacity-70" />
      </button>

      {runOpen && <RunningWorkersPopover onClose={handleCloseRun} />}
    </div>
  );
});
