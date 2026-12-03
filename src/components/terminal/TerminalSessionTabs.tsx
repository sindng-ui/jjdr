import React from "react";
import {
  Bot,
  Columns2,
  FolderOpen,
  Plus,
  Rows2,
  Terminal,
  X,
} from "lucide-react";
import { StatusBadge } from "../shared/StatusBadge";
import {
  isPlainShellSession,
  MAX_SHELLS_PER_WORKTREE,
} from "../../utils/worktreeSessions";
import type { SplitDirection, WorkspaceTabSlot } from "../../utils/terminalSplit";

interface TerminalSessionTabsProps {
  slots: WorkspaceTabSlot[];
  activePrimaryAddress: string;
  activeSplitOpen: boolean;
  activeSplitDirection: SplitDirection;
  activeHasSplitShell: boolean;
  canSpawnInWorktree: boolean;
  spawningShell: boolean;
  shellCount: number;
  onSelectTab: (primaryAddress: string) => void;
  onCloseTab: (primaryAddress: string) => void;
  onToggleSplit: (direction: SplitDirection) => void;
  onOpenFolder?: () => void;
  onAddAi: () => void;
}

export const TerminalSessionTabs = React.memo(function TerminalSessionTabs({
  slots,
  activePrimaryAddress,
  activeSplitOpen,
  activeSplitDirection,
  activeHasSplitShell,
  canSpawnInWorktree,
  spawningShell,
  shellCount,
  onSelectTab,
  onCloseTab,
  onToggleSplit,
  onOpenFolder,
  onAddAi,
}: TerminalSessionTabsProps) {
  if (!canSpawnInWorktree && slots.length <= 1) return null;

  const labelCounts = new Map<string, number>();
  for (const slot of slots) {
    const key = (slot.primary.agentLabel || "shell").toLowerCase();
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }
  const labelSeen = new Map<string, number>();
  const shellLimitReached = shellCount >= MAX_SHELLS_PER_WORKTREE;

  return (
    <div
      className="px-3 py-1.5 flex items-center justify-between gap-2 shrink-0 select-none"
      style={{
        background: "rgba(255, 255, 255, 0.025)",
        borderBottom: "1px solid rgba(255, 255, 255, 0.06)",
      }}
    >
      {/* Left: Workspace Tabs (each tab holds 1 Primary + optional companion Split Shell) */}
      <div className="flex-1 flex items-center gap-1.5 overflow-x-auto min-w-0">
        {slots.map((slot) => {
          const tab = slot.primary;
          const isActive = tab.address === activePrimaryAddress;
          const isShell = isPlainShellSession(tab);
          const rawLabel = tab.agentLabel || (isShell ? "shell" : "AI");
          const lowerKey = rawLabel.toLowerCase();
          const hasDup = (labelCounts.get(lowerKey) ?? 0) > 1;
          const dupIndex = (labelSeen.get(lowerKey) ?? 0) + 1;
          labelSeen.set(lowerKey, dupIndex);

          return (
            <div
              key={tab.address}
              onClick={() => onSelectTab(tab.address)}
              title={`${rawLabel}${
                slot.splitShell ? " + Shell 분할" : ""
              } · Ctrl+Tab으로 탭 전환`}
              className={`group inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-xs cursor-pointer shrink-0 transition-colors ${
                isActive
                  ? "bg-white/16 text-white font-semibold"
                  : "bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white"
              }`}
              style={
                isActive
                  ? { boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.20)" }
                  : undefined
              }
            >
              <StatusBadge
                bucket={tab.bucket}
                status={tab.terminal.status}
                compact
              />
              {isShell ? (
                <Terminal className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              ) : (
                <Bot className="w-3.5 h-3.5 text-sky-300 shrink-0" />
              )}
              <span className="font-mono-code">
                {rawLabel}
                {hasDup ? ` #${dupIndex}` : ""}
              </span>
              {slot.splitShell && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-mono-code"
                  style={{
                    background: slot.splitOpen
                      ? "var(--accent-soft)"
                      : "rgba(255,255,255,0.08)",
                    color: slot.splitOpen
                      ? "var(--accent)"
                      : "rgba(203,213,225,0.72)",
                  }}
                  title={
                    slot.splitOpen
                      ? slot.splitDirection === "horizontal"
                        ? "우측 가로 Shell 분할 열림"
                        : "하단 세로 Shell 분할 열림"
                      : "분할 Shell 접힘 (백그라운드 유지)"
                  }
                >
                  {slot.splitDirection === "horizontal" ? (
                    <Columns2 className="w-2.5 h-2.5" />
                  ) : (
                    <Rows2 className="w-2.5 h-2.5" />
                  )}
                  <span>sh</span>
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.address);
                }}
                title={
                  slot.splitShell
                    ? "이 탭 종료 (상단 + 하단 Shell 함께 종료)"
                    : "이 터미널 세션 종료"
                }
                className={`p-0.5 rounded-full hover:bg-rose-500/30 hover:text-rose-200 transition-opacity cursor-pointer ${
                  isActive
                    ? "text-slate-300 opacity-75 hover:opacity-100"
                    : "text-slate-400 opacity-0 group-hover:opacity-100"
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        {slots.length > 1 && (
          <kbd className="hidden xl:inline-block ml-1 text-[10px] font-mono-code text-slate-500 shrink-0">
            Ctrl+Tab
          </kbd>
        )}
      </div>

      {/* Right: Per-Tab Vertical / Horizontal Split Toggles + Folder + Add AI Tab */}
      {canSpawnInWorktree && (
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center rounded-full p-0.5 bg-white/5 border border-white/10">
            <button
              type="button"
              disabled={spawningShell || (!activeHasSplitShell && shellLimitReached)}
              onClick={() => onToggleSplit("vertical")}
              title={
                activeSplitOpen && activeSplitDirection === "vertical"
                  ? "세로(하단) Shell 접기 (세션은 유지 · Ctrl+Shift+S)"
                  : activeSplitOpen
                  ? "가로 → 세로(하단) Shell로 전환 (세션 유지 · Ctrl+Shift+S)"
                  : "현재 탭 아래에 세로 Shell 펼치기 (Ctrl+Shift+S)"
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={
                activeSplitOpen && activeSplitDirection === "vertical"
                  ? {
                      background: "var(--accent-soft)",
                      color: "#ffffff",
                    }
                  : { color: "#cbd5e1" }
              }
            >
              <Rows2 className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">세로</span>
            </button>
            <button
              type="button"
              disabled={spawningShell || (!activeHasSplitShell && shellLimitReached)}
              onClick={() => onToggleSplit("horizontal")}
              title={
                activeSplitOpen && activeSplitDirection === "horizontal"
                  ? "가로(우측) Shell 접기 (세션은 유지 · Ctrl+Shift+H)"
                  : activeSplitOpen
                  ? "세로 → 가로(우측) Shell로 전환 (세션 유지 · Ctrl+Shift+H)"
                  : "현재 탭 오른쪽에 가로 Shell 펼치기 (Ctrl+Shift+H)"
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={
                activeSplitOpen && activeSplitDirection === "horizontal"
                  ? {
                      background: "var(--accent-soft)",
                      color: "#ffffff",
                    }
                  : { color: "#cbd5e1" }
              }
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">가로</span>
            </button>
          </div>

          {onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              title="이 Worktree 폴더를 파일 탐색기에서 열기"
              className="p-1.5 rounded-full bg-white/7 hover:bg-white/15 text-slate-200 hover:text-white transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={onAddAi}
            title="새 AI 탭 추가 (Ctrl+Shift+A)"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-500/25 hover:bg-indigo-500/40 text-indigo-100 hover:text-white transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>AI 탭</span>
          </button>
        </div>
      )}
    </div>
  );
});
