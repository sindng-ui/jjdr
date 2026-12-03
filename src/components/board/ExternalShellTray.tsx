import React from "react";
import { Plus, Terminal, Trash2 } from "lucide-react";
import type { EnrichedSession } from "../../types/domain";
import { useUiStore } from "../../store/useUiStore";
import { shortPath } from "../../utils/format";
import { killTerminal, launchSession } from "../../services/tauriBridge";

interface ExternalShellTrayProps {
  unassigned: EnrichedSession[];
}

const ExternalShellRow = React.memo(function ExternalShellRow({
  session,
}: {
  session: EnrichedSession;
}) {
  const extKey = `ext::${session.address}`;
  const isSelected = useUiStore((s) => s.selectedCardKey === extKey);
  const isAttached = useUiStore((s) => s.attachedAddress === session.address);
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const detachToEmptyDrawer = useUiStore((s) => s.detachToEmptyDrawer);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);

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
        setSelectedCardKey(extKey);
        setSelectedAddress(session.address);
        const ui = useUiStore.getState();
        if (
          (ui.terminalDrawerOpen || ui.attachedAddress) &&
          session.terminal.state === "live"
        ) {
          setAttachedAddress(session.address);
        }
      }}
      onDoubleClick={() => {
        setSelectedCardKey(extKey);
        setSelectedAddress(session.address);
        if (session.terminal.state === "live") {
          setAttachedAddress(session.address);
          requestTerminalFocus();
        }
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
          : "1px solid transparent",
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
        {(isNeedsYou || isReady) && (
          <span
            className="px-2 py-0.5 rounded-full text-[11px] font-extrabold"
            style={
              isNeedsYou
                ? { background: "var(--action-fg)", color: "#ffffff" }
                : { background: "var(--ready-fg)", color: "#091712" }
            }
          >
            {isNeedsYou ? "확인" : "완료"}
          </span>
        )}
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
            if (isAttached) detachToEmptyDrawer();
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
  const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const showToast = useUiStore((s) => s.showToast);

  const handleLaunchStandaloneShell = async () => {
    try {
      const addr = await launchSession({
        cwd: "",
        argv: [],
      });
      if (addr) {
        setSelectedCardKey(`ext::${addr}`);
        setSelectedAddress(addr);
        setAttachedAddress(addr);
        requestTerminalFocus();
      }
    } catch (err) {
      showToast(`Shell 실행 실패: ${String(err)}`, "error");
    }
  };

  if (unassigned.length === 0) return null;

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

        <button
          type="button"
          onClick={() => void handleLaunchStandaloneShell()}
          className="jjdr-pill w-7 h-7 rounded-full inline-flex items-center justify-center cursor-pointer"
          style={{ color: "var(--text-primary)" }}
          title="새 독립 PowerShell 열기"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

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
    </section>
  );
});
