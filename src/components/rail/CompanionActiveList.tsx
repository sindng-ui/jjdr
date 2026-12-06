import React, { useState } from "react";
import { ChevronDown, ChevronRight, FileDiff, Terminal } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { getWorkerPersona } from "../../utils/workerPersona";
import { formatElapsed } from "../../utils/format";
import { computeRunningProgressVisual } from "../../utils/zenQueue";
import { extractLiveActivityDigest } from "../../utils/quickReply";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { normalizePath } from "../../workers/dashboardLogic";
import { WorkerMonsterAvatar } from "../zen/WorkerMonsterAvatar";

interface CompanionActiveListProps {
  onOpenTerminal: (cardKey: string, address: string) => void;
  onOpenDiff: (session: EnrichedSession) => void;
}

/**
 * Middle slot of Companion Rail: shows currently working AI sessions with
 * live 1-line activity digests and inline accordion previews on click.
 */
export const CompanionActiveList = React.memo(function CompanionActiveList({
  onOpenTerminal,
  onOpenDiff,
}: CompanionActiveListProps) {
  const running = useAppStore((s) => s.computed.byBucket.running);
  const worktreeMeta = useAppStore((s) => s.worktreeMeta);
  const [expandedAddr, setExpandedAddr] = useState<string | null>(null);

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
            const cardKey = cardKeyForSession(s);
            const normPath = normalizePath(s.worktreePath);
            const customName = worktreeMeta[normPath]?.display_name?.trim();
            const title = customName || s.branch || s.projectName;
            const persona = getWorkerPersona(normPath || s.address);
            const digest =
              extractLiveActivityDigest(
                s.previewLines,
                s.terminal.status?.msg
              ) || "Working...";
            const progress = computeRunningProgressVisual(
              s.elapsedMs,
              s.terminal.status?.progress
            );
            const isExpanded = expandedAddr === s.address;
            const previewTail = isExpanded ? s.previewLines.slice(-8) : [];

            return (
              <div
                key={s.address}
                className="rounded-2xl overflow-hidden"
                style={{
                  background: "var(--card-bg)",
                  border: "1px solid var(--card-border)",
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedAddr((cur) =>
                      cur === s.address ? null : s.address
                    )
                  }
                  className="w-full px-2.5 py-2 text-left cursor-pointer hover:bg-white/[0.03] transition-colors space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <WorkerMonsterAvatar
                        persona={persona}
                        mood="working"
                        size={22}
                      />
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

                  {/* Thin progress bar */}
                  <div
                    className="h-1 rounded-full overflow-hidden"
                    style={{ background: "var(--input-bg)" }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${progress.percent}%`,
                        backgroundColor: progress.color,
                      }}
                    />
                  </div>

                  {/* Live 1-line digest */}
                  <div
                    className="text-[11px] font-mono-code truncate"
                    style={{ color: "var(--text-muted)" }}
                    title={digest}
                  >
                    {digest}
                  </div>
                </button>

                {isExpanded && (
                  <div
                    className="px-2.5 pb-2.5 pt-1.5 space-y-2"
                    style={{ borderTop: "1px solid var(--divider)" }}
                  >
                    <div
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
          })}
        </div>
      )}
    </section>
  );
});
