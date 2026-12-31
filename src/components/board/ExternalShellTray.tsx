import React from "react";
import { useShallow } from "zustand/react/shallow";
import { Check, Plus, Star, Terminal, Trash2 } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { shortPath } from "../../utils/format";
import { killTerminal } from "../../services/tauriBridge";
import { acknowledgeReadySession } from "../../utils/sessionAck";
import {
  buildRadarSelectionPatch,
  findFallbackLiveRadarTarget,
} from "../../utils/radarTerminalPolicy";

interface ExternalShellTrayProps {
  unassigned: EnrichedSession[];
}

const ExternalShellRow = React.memo(function ExternalShellRow({
  session,
}: {
  session: EnrichedSession;
}) {
  const extKey = `ext::${session.address}`;
  const { isSelected, isAttached } = useUiStore(
    useShallow((s) => ({
      isSelected: s.selectedCardKey === extKey,
      isAttached: s.attachedAddress === session.address,
    }))
  );

  const isNeedsYou = session.bucket === "needs_you";
  const isReady = session.bucket === "ready";
  const dotColor = isNeedsYou
    ? "var(--action-fg)"
    : isReady
    ? "var(--ready-fg)"
    : session.bucket === "running"
    ? "var(--run-fg)"
    : "var(--text-faint)";

  return (
    <div
      data-jjdr-card={extKey}
      data-jjdr-session-addr={session.address}
      onClick={() => {
        const ui = useUiStore.getState();
        const rawTerm = useAppStore.getState().terminals[session.address];
        const isLive =
          session.terminal.state === "live" && rawTerm?.state === "live";
        ui.selectCardAndAttach(
          buildRadarSelectionPatch({
            cardKey: extKey,
            liveAddress: isLive ? session.address : null,
            preferTerminal: true,
          })
        );
      }}
      onDoubleClick={() => {
        const live = session.terminal.state === "live";
        useUiStore.getState().selectCardAndAttach({
          cardKey: extKey,
          address: session.address,
          attach: live,
          focusTerminal: live,
        });
      }}
      className="group rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-pointer select-none min-w-0 transition-colors"
      style={{
        background: isNeedsYou
          ? "var(--action-bg)"
          : isReady
          ? "var(--ready-bg)"
          : isSelected
          ? "var(--card-hover-bg)"
          : "var(--card-idle-bg)",
        border: isNeedsYou
          ? "1.5px solid var(--action-border)"
          : isReady
          ? "1.5px solid var(--ready-border)"
          : isSelected
          ? "1.5px solid var(--accent-border)"
          : "1.5px solid transparent",
        ...(isNeedsYou
          ? { borderLeft: "3px solid var(--action-fg)" }
          : isReady
          ? { borderLeft: "3px solid var(--ready-fg)" }
          : {}),
      }}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <span
          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
            isNeedsYou || isReady || session.bucket === "running"
              ? "jjdr-dot-pulse"
              : ""
          }`}
          style={{ backgroundColor: dotColor }}
        />
        <div className="min-w-0">
          <div
            className="text-[14px] font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {session.terminal.name || session.address}
          </div>
          <div
            className="text-[11.5px] font-mono-code truncate"
            style={{ color: "var(--text-muted)" }}
          >
            {shortPath(session.worktreePath)}
          </div>
        </div>
      </div>

      <div
        onClick={(e) => e.stopPropagation()}
        className="flex items-center gap-1.5 shrink-0"
      >
        {isReady ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              acknowledgeReadySession(session, {
                showFeedbackToast: true,
                toastLabel: session.terminal.name || session.address,
              });
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            title="완료 확인 (Zen 도장 찍기와 동일하게 처리)"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold cursor-pointer transition-opacity hover:opacity-90"
            style={{ background: "var(--ready-fg)", color: "#091712" }}
          >
            <Check className="w-3 h-3" />
            <span>완료</span>
          </button>
        ) : isNeedsYou ? (
          <span
            className="px-2 py-0.5 rounded-full text-[11px] font-extrabold"
            style={{ background: "var(--action-fg)", color: "#ffffff" }}
          >
            확인
          </span>
        ) : null}
        {isAttached && (
          <Terminal
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--accent)" }}
          />
        )}
        <button
          type="button"
          onClick={() => {
            void killTerminal(session.address, true);
            if (isAttached) {
              const ui = useUiStore.getState();
              if (ui.viewMode === "radar" && !ui.docTerminalSplitMode) {
                const app = useAppStore.getState();
                const fallback = findFallbackLiveRadarTarget({
                  matrixLanes: app.computed.matrixLanes,
                  unassignedSessions: app.computed.unassignedSessions,
                  terminals: app.terminals,
                  lastSessionByCardKey: ui.lastSessionByCardKey,
                  excludeAddresses: new Set([session.address]),
                });
                if (fallback) {
                  ui.selectCardAndAttach({
                    cardKey: fallback.cardKey,
                    address: fallback.address,
                    attach: true,
                    remember: true,
                  });
                } else {
                  ui.closeTerminalDrawer();
                }
              } else {
                ui.detachToEmptyDrawer();
              }
            }
          }}
          title="터미널 종료"
          className="opacity-0 group-hover:opacity-100 p-1 rounded-full hover:bg-black/15 cursor-pointer transition-opacity"
          style={{ color: "var(--action-fg)" }}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

export const ExternalShellTray = React.memo(function ExternalShellTray({
  unassigned,
}: ExternalShellTrayProps) {
  const openStandaloneShellModal = useUiStore(
    (s) => s.openStandaloneShellModal
  );
  const favoritesCount = useAppStore(
    (s) => s.settings.shell_favorites?.length ?? 0
  );

  return (
    <section
      className="jjdr-tray rounded-[20px] p-3 select-none min-w-0"
      style={{ border: "1px solid var(--tray-border)" }}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-7 h-7 rounded-[10px] flex items-center justify-center shrink-0"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-secondary)",
            }}
          >
            <Terminal className="w-3.5 h-3.5" />
          </span>
          <span
            className="text-[14.5px] font-bold tracking-tight truncate"
            style={{ color: "var(--text-secondary)" }}
          >
            독립 Shell
          </span>
          <span
            className="text-xs font-mono-code tabular-nums"
            style={{ color: "var(--text-faint)" }}
          >
            {unassigned.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => openStandaloneShellModal("manage")}
            className="jjdr-pill inline-flex items-center gap-1 h-7 px-2 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
            title="독립 Shell 즐겨찾기 경로 관리"
          >
            <Star className="w-3 h-3" style={{ color: "var(--accent)" }} />
            <span className="tabular-nums">{favoritesCount}</span>
          </button>

          <button
            type="button"
            onClick={() => openStandaloneShellModal("pick")}
            className="jjdr-pill w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer"
            style={{ color: "var(--text-primary)" }}
            title={
              favoritesCount > 0
                ? "즐겨찾기에서 새 독립 PowerShell 열기"
                : "독립 Shell 즐겨찾기 등록 및 열기"
            }
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {unassigned.length > 0 && (
        <div className="mt-2 ml-[21px] flex flex-col gap-1.5">
          {unassigned.map((s, idx) => {
            const isLast = idx === unassigned.length - 1;
            return (
              <div key={s.address} className="relative pl-3.5">
                {isLast ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 top-0 h-1/2 w-2.5 border-l border-b rounded-bl-[5px]"
                    style={{ borderColor: "var(--divider)" }}
                  />
                ) : (
                  <>
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 top-0 -bottom-1.5 w-0 border-l"
                      style={{ borderColor: "var(--divider)" }}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-0 top-1/2 w-2.5 h-px"
                      style={{ background: "var(--divider)" }}
                    />
                  </>
                )}
                <ExternalShellRow session={s} />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});
