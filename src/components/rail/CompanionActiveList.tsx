import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileDiff, Terminal } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { requestPreviewRefresh } from "../../services/tauriBridge";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  assignDistinctWorkerPersonas,
  getWorkerPersona,
  type WorkerPersona,
} from "../../utils/workerPersona";
import { formatElapsed } from "../../utils/format";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { extractLiveActivityDetail } from "../../utils/liveDigest";
import { LiveDigestLine } from "../shared/LiveDigestLine";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { normalizePath } from "../../workers/dashboardLogic";
import { WorkerMonsterAvatar } from "../zen/WorkerMonsterAvatar";

interface CompanionActiveListProps {
  collapsedEmpty?: boolean;
  onOpenTerminal: (cardKey: string, address: string) => void;
  onOpenDiff: (session: EnrichedSession) => void;
}

interface CompanionActiveRowProps {
  session: EnrichedSession;
  personaOverride?: WorkerPersona;
  isExpanded: boolean;
  onToggleExpand: (address: string) => void;
  onOpenTerminal: (cardKey: string, address: string) => void;
  onOpenDiff: (session: EnrichedSession) => void;
}

const CompanionActiveRow = React.memo(function CompanionActiveRow({
  session: s,
  personaOverride,
  isExpanded,
  onToggleExpand,
  onOpenTerminal,
  onOpenDiff,
}: CompanionActiveRowProps) {
  const normPath = normalizePath(s.worktreePath);
  const customName = useAppStore(
    (st) => st.worktreeMeta[normPath]?.display_name?.trim() || ""
  );
  const cardKey = cardKeyForSession(s);
  const title = customName || s.branch || s.projectName;

  const fallbackPersona = useMemo(
    () => getWorkerPersona(normPath || s.address),
    [normPath, s.address]
  );
  const persona = personaOverride ?? fallbackPersona;

  const { digest, digestStage } = useMemo(() => {
    if (s.liveDigest !== undefined) {
      return {
        digest: s.liveDigest,
        digestStage: s.liveDigestStage ?? null,
      };
    }
    const detail = extractLiveActivityDetail(
      s.previewLines,
      s.terminal.status?.msg
    );
    return { digest: detail.digest, digestStage: detail.stage };
  }, [s.liveDigest, s.liveDigestStage, s.previewLines, s.terminal.status?.msg]);

  const progress = computeRunningProgressVisual(
    s.elapsedMs,
    s.terminal.status?.progress
  );
  const previewTail = useMemo(
    () => (isExpanded ? s.previewLines.slice(-8) : []),
    [isExpanded, s.previewLines]
  );
  const previewBoxRef = useRef<HTMLDivElement>(null);

  // Scroll to bottom once via rAF when accordion opens (avoids forced scrollHeight reflow on 280ms preview ticks)
  useEffect(() => {
    if (!isExpanded) return;
    const raf = requestAnimationFrame(() => {
      const el = previewBoxRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isExpanded]);

  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--card-border)",
      }}
    >
      <button
        type="button"
        onClick={() => onToggleExpand(s.address)}
        className="w-full px-2.5 py-2 text-left cursor-pointer hover:bg-white/[0.03] transition-colors space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <WorkerMonsterAvatar persona={persona} mood="working" size={22} />
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: s.projectColor }}
            />
            <span
              className="text-xs font-bold truncate"
              style={{ color: "var(--text-primary)" }}
              title={title}
            >
              {title}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              className="text-[10px] font-mono-code tabular-nums"
              style={{ color: progress.color }}
            >
              {formatElapsed(s.elapsedMs)}
            </span>
            {isExpanded ? (
              <ChevronDown
                className="w-3 h-3"
                style={{ color: "var(--text-muted)" }}
              />
            ) : (
              <ChevronRight
                className="w-3 h-3"
                style={{ color: "var(--text-muted)" }}
              />
            )}
          </div>
        </div>

        {/* Thin progress bar (GPU scaleX, zero layout reflow) */}
        <div
          className="h-1 rounded-full overflow-hidden"
          style={{ background: "var(--input-bg)" }}
        >
          <div
            className="h-full w-full rounded-full"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, progress.percent / 100))})`,
              transformOrigin: "left center",
              backgroundColor: progress.color,
            }}
          />
        </div>

        {/* Live 1-line digest */}
        <div
          className="text-[11px] font-mono-code min-w-0"
          style={{ color: "var(--text-muted)" }}
        >
          <LiveDigestLine
            digest={digest}
            stage={digestStage}
            fallbackText="Working..."
            className="w-full"
          />
        </div>
      </button>

      {isExpanded && (
        <div
          className="px-2.5 pb-2.5 pt-1.5 space-y-2"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div
            ref={previewBoxRef}
            className="rounded-xl p-2 font-mono-code text-[11px] leading-snug max-h-36 overflow-y-auto space-y-0.5"
            style={{
              background: "var(--term-bg)",
              color: "var(--text-secondary)",
            }}
          >
            {previewTail.length > 0 ? (
              previewTail.map((line, i) => (
                <div key={i} className="truncate">
                  {line || "\u00A0"}
                </div>
              ))
            ) : (
              <div className="opacity-60">출력 대기 중...</div>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenDiff(s)}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <FileDiff className="w-3 h-3" />
              <span>Diff</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenTerminal(cardKey, s.address)}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
              style={{
                color: "var(--accent)",
                borderColor: "var(--accent-border)",
              }}
            >
              <Terminal className="w-3 h-3" />
              <span>터미널 열기</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

/**
 * Middle slot of Companion Rail: shows currently working AI sessions with
 * live 1-line activity digests and inline accordion previews on click.
 */
export const CompanionActiveList = React.memo(function CompanionActiveList({
  collapsedEmpty = false,
  onOpenTerminal,
  onOpenDiff,
}: CompanionActiveListProps) {
  const running = useAppStore((s) => s.computed.byBucket.running);
  const [expandedAddr, setExpandedAddr] = useState<string | null>(null);

  // Auto-clear expanded accordion if its session finished or left the running bucket
  useEffect(() => {
    if (expandedAddr && !running.some((s) => s.address === expandedAddr)) {
      setExpandedAddr(null);
    }
  }, [expandedAddr, running]);

  useEffect(() => {
    if (!expandedAddr) return;
    void requestPreviewRefresh(expandedAddr).catch(() => {});
    const timer = setInterval(() => {
      if (document.hidden) return;
      const ui = useUiStore.getState();
      const bgPowerSave = useAppStore.getState().settings.bg_power_save_enabled ?? true;
      if (bgPowerSave && ui.mainInBackground && !ui.alwaysOnTop) return;
      void requestPreviewRefresh(expandedAddr).catch(() => {});
    }, 2500);
    return () => clearInterval(timer);
  }, [expandedAddr]);

  const handleToggleExpand = useCallback((address: string) => {
    setExpandedAddr((cur) => (cur === address ? null : address));
  }, []);

  const runningSeedsSig = useMemo(() => {
    const entries = running.map((s) => ({
      createdMs: s.terminal.created_ms ?? 0,
      seed: normalizePath(s.worktreePath) || s.address,
    }));
    entries.sort(
      (a, b) => a.createdMs - b.createdMs || a.seed.localeCompare(b.seed)
    );
    return entries.map((e) => e.seed).join("\0");
  }, [running]);

  const personaBySeed = useMemo(
    () =>
      assignDistinctWorkerPersonas(
        runningSeedsSig ? runningSeedsSig.split("\0") : []
      ),
    [runningSeedsSig]
  );

  if (running.length === 0 && collapsedEmpty) {
    return (
      <section
        className="shrink-0 rounded-[14px] px-3 py-1.5 flex items-center justify-between gap-2"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <span
          className="text-[11px] font-extrabold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Active (0)
        </span>
        <span className="text-[11px]" style={{ color: "var(--text-faint)" }}>
          실행 중인 AI 없음
        </span>
      </section>
    );
  }

  return (
    <section className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-1 pb-1.5 shrink-0">
        <span
          className="text-[11px] font-extrabold uppercase tracking-wider"
          style={{ color: "var(--text-muted)" }}
        >
          Active ({running.length})
        </span>
      </div>

      {running.length === 0 ? (
        <div
          className="rounded-2xl px-3 py-4 text-center text-xs"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
            color: "var(--text-muted)",
          }}
        >
          현재 실행 중인 AI가 없습니다.
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
          {running.map((s) => {
            const seed = normalizePath(s.worktreePath) || s.address;
            return (
              <CompanionActiveRow
                key={s.address}
                session={s}
                personaOverride={personaBySeed.get(seed)}
                isExpanded={expandedAddr === s.address}
                onToggleExpand={handleToggleExpand}
                onOpenTerminal={onOpenTerminal}
                onOpenDiff={onOpenDiff}
              />
            );
          })}
        </div>
      )}
    </section>
  );
});
