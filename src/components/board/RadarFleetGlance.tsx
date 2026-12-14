import React from "react";
import { Sparkles, Terminal } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { formatElapsed, shortPath } from "../../utils/format";

export interface MergedWorktreeCandidate {
  projectId: string;
  projectName: string;
  projectColor: string;
  worktreePath: string;
  branch: string;
  dirtyCount: number;
  terminalAddresses: string[];
}

interface RadarExternalGlanceProps {
  session: EnrichedSession;
  onOpenTerminal: (cardKey: string, address: string) => void;
}

export const RadarExternalGlance = React.memo(function RadarExternalGlance({
  session,
  onOpenTerminal,
}: RadarExternalGlanceProps) {
  const lines = session.previewLines.slice(-8);
  const cardKey = `ext::${session.address}`;

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto px-7 py-6 flex flex-col gap-6 select-none">
      <div className="max-w-3xl w-full mx-auto space-y-6">
        <div className="space-y-2">
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-secondary)",
            }}
          >
            <Terminal className="w-3.5 h-3.5" />
            독립 Shell
          </span>
          <h2
            className="text-2xl font-extrabold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            {session.terminal.name || session.address}
          </h2>
          <p
            className="text-sm font-mono-code"
            style={{ color: "var(--text-muted)" }}
          >
            {shortPath(session.worktreePath)} · {formatElapsed(session.elapsedMs)}
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => onOpenTerminal(cardKey, session.address)}
            className="jjdr-primary-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-bold cursor-pointer shadow-sm"
          >
            <Terminal className="w-4 h-4" />
            <span>터미널 열기</span>
          </button>
        </div>

        {lines.length > 0 && (
          <div
            onClick={() => onOpenTerminal(cardKey, session.address)}
            className="rounded-[18px] p-4 font-mono-code text-[13px] leading-relaxed overflow-x-auto cursor-pointer"
            style={{
              background: "var(--term-bg)",
              border: "1px solid var(--term-border)",
              color: "#cbd5e1",
            }}
          >
            {lines.map((line, i) => (
              <div key={i} className="truncate">
                {line || "\u00A0"}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

interface RadarFleetOverviewProps {
  mergedWorktrees: MergedWorktreeCandidate[];
}

export const RadarFleetOverview = React.memo(function RadarFleetOverview({
  mergedWorktrees,
}: RadarFleetOverviewProps) {
  const globalCounts = useAppStore((s) => s.computed.globalCounts);
  const setTeardownTarget = useUiStore((s) => s.setTeardownTarget);

  return (
    <div className="flex-1 min-w-0 h-full overflow-y-auto px-7 py-8 flex items-center justify-center select-none">
      <div className="max-w-xl w-full space-y-6">
        <div className="space-y-2">
          <div
            className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Radar Glance
          </div>
          <h2
            className="text-2xl font-extrabold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            왼쪽에서 Worktree를 선택하세요
          </h2>
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            방향키(↑/↓)로 훑으면 터미널을 열지 않고도 핵심 상태를 바로 볼 수 있습니다.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div
            className="rounded-[18px] p-4"
            style={{
              background: "var(--action-bg)",
              border: "1px solid var(--action-border)",
            }}
          >
            <div
              className="text-xs font-bold"
              style={{ color: "var(--action-fg)" }}
            >
              Action
            </div>
            <div
              className="mt-1 text-3xl font-extrabold font-mono-code tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {globalCounts.needsYou}
            </div>
          </div>
          <div
            className="rounded-[18px] p-4"
            style={{
              background: "var(--ready-bg)",
              border: "1px solid var(--ready-border)",
            }}
          >
            <div
              className="text-xs font-bold"
              style={{ color: "var(--ready-fg)" }}
            >
              Ready
            </div>
            <div
              className="mt-1 text-3xl font-extrabold font-mono-code tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {globalCounts.ready}
            </div>
          </div>
          <div
            className="rounded-[18px] p-4"
            style={{
              background: "var(--run-bg)",
              border: "1px solid var(--run-border)",
            }}
          >
            <div
              className="text-xs font-bold"
              style={{ color: "var(--run-fg)" }}
            >
              Running
            </div>
            <div
              className="mt-1 text-3xl font-extrabold font-mono-code tabular-nums"
              style={{ color: "var(--text-primary)" }}
            >
              {globalCounts.running}
            </div>
          </div>
        </div>

        {mergedWorktrees.length > 0 && (
          <div
            className="rounded-[18px] p-4 space-y-2.5"
            style={{
              background: "var(--card-bg)",
              border: "1px solid var(--card-border)",
            }}
          >
            <div
              className="text-xs font-bold"
              style={{ color: "var(--ready-fg)" }}
            >
              정리 가능한 머지 완료 Worktree ({mergedWorktrees.length})
            </div>
            <div className="space-y-1.5">
              {mergedWorktrees.slice(0, 5).map((item) => (
                <div
                  key={item.worktreePath}
                  className="flex items-center justify-between gap-2 text-sm"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: item.projectColor }}
                    />
                    <span
                      className="font-semibold truncate"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {item.projectName}
                    </span>
                    <span
                      className="font-mono-code font-bold truncate"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.branch}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setTeardownTarget({
                        projectId: item.projectId,
                        worktreePath: item.worktreePath,
                        branch: item.branch,
                        isMerged: true,
                        dirtyCount: item.dirtyCount,
                        terminalAddresses: item.terminalAddresses,
                      })
                    }
                    className="jjdr-pill px-3 py-1 rounded-full text-xs font-semibold cursor-pointer shrink-0"
                    style={{ color: "var(--action-fg)" }}
                  >
                    정리
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
