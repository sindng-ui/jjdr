import React, { useState } from "react";
import { ChevronDown, ChevronRight, Power, AlertTriangle } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import { killAllTerminals } from "../../../services/tauriMaintenanceBridge";

/**
 * Tucked-away (collapsed by default) maintenance section in Settings -> System & Updates
 * for terminating all running AI CLI & shell sessions across all worktrees in one click,
 * without deleting any git worktrees or files.
 */
export const SessionMaintenanceSection = React.memo(
  function SessionMaintenanceSection() {
    // Primitive count subscription only (complies with performanceContracts.test.ts)
    const liveCount = useAppStore((s) => s.computed.allSessions.length);
    const closeTerminalDrawer = useUiStore((s) => s.closeTerminalDrawer);
    const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
    const clearAllTabSplits = useUiStore((s) => s.clearAllTabSplits);
    const showToast = useUiStore((s) => s.showToast);

    const [expanded, setExpanded] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);

    const handleKillAll = async () => {
      if (busy) return;
      setBusy(true);
      try {
        const count = await killAllTerminals();
        closeTerminalDrawer();
        setSelectedAddress(null);
        clearAllTabSplits();
        setConfirming(false);
        showToast(
          count > 0
            ? `${count}개의 AI·Shell 세션을 모두 종료했습니다 (Worktree·파일 유지)`
            : "종료할 활성 세션이 없습니다",
          "success",
          3200
        );
      } catch (err) {
        showToast(`세션 일괄 종료 실패: ${String(err)}`, "error", 5000);
      } finally {
        setBusy(false);
      }
    };

    return (
      <section
        id="settings-session-maintenance"
        className="rounded-2xl p-3.5"
        style={{
          background: "var(--surface-1)",
          border: "1px solid var(--divider)",
        }}
      >
        <button
          type="button"
          onClick={() => {
            setExpanded((prev) => !prev);
            setConfirming(false);
          }}
          className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            {expanded ? (
              <ChevronDown
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--text-faint)" }}
              />
            ) : (
              <ChevronRight
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--text-faint)" }}
              />
            )}
            <span
              className="text-xs font-semibold"
              style={{ color: "var(--text-muted)" }}
            >
              고급 · 전체 세션 일괄 정리 (Worktree 유지)
            </span>
          </div>
          <span
            className="text-[10px] font-mono-code px-2 py-0.5 rounded-full"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-faint)",
            }}
          >
            활성 {liveCount}개
          </span>
        </button>

        {expanded && (
          <div
            className="mt-3 pt-3 flex flex-col gap-3"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <p
              className="text-xs leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              모든 Worktree에서 실행 중인 AI CLI와 PowerShell/Shell 세션을 한 번에
              종료합니다. Git Worktree 폴더, 브랜치, 수정 중인 파일은 삭제되지
              않습니다.
            </p>

            {!confirming ? (
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  disabled={busy || liveCount === 0}
                  onClick={() => setConfirming(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-40"
                  style={{
                    background: "var(--action-soft)",
                    border: "1px solid var(--action-border)",
                    color: "var(--action-fg)",
                  }}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>모든 AI·Shell 세션 종료 ({liveCount}개)</span>
                </button>
              </div>
            ) : (
              <div
                className="rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap"
                style={{
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                }}
              >
                <div
                  className="flex items-center gap-2 text-xs font-semibold"
                  style={{ color: "var(--action-fg)" }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    진행 중인 작업·자동 리뷰 세션까지 모두 종료됩니다. 계속할까요?
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                    className="jjdr-pill px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleKillAll()}
                    className="px-3.5 py-1 rounded-full text-xs font-bold cursor-pointer disabled:opacity-50"
                    style={{
                      background: "var(--action-fg)",
                      color: "#fff",
                    }}
                  >
                    {busy ? "종료 중..." : `정말 종료 (${liveCount}개)`}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    );
  }
);
