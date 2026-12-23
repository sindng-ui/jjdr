import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Trash2, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { cancelAutoReviewJob } from "../../services/tauriBridge";
import { teardownWorktreesBatch } from "../../services/tauriMaintenanceBridge";
import { cleanupUiForRemovedWorktrees } from "../../utils/teardownUiCleanup";
import { normalizePath } from "../../workers/dashboardLogic";
import type { TeardownModalTarget } from "../../store/uiStoreTypes";

type BranchDeleteMode = "merged_only" | "all" | "none";

/**
 * Multi-worktree batch teardown modal for Radar bulk cleanup mode (Zero-Blur).
 */
export const BatchTeardownModal = React.memo(function BatchTeardownModal() {
  const initialTargets = useUiStore((s) => s.batchTeardownTargets);
  const closeModal = useUiStore((s) => s.closeBatchTeardownModal);
  const clearBulkSelection = useUiStore((s) => s.clearRadarBulkSelection);
  const showToast = useUiStore((s) => s.showToast);

  const [items, setItems] = useState<TeardownModalTarget[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [branchMode, setBranchMode] = useState<BranchDeleteMode>("merged_only");
  const [forceDirty, setForceDirty] = useState(false);

  useEffect(() => {
    if (initialTargets) {
      itemsRef.current = initialTargets;
      setItems(initialTargets);
      setBranchMode("merged_only");
      setForceDirty(false);
    }
  }, [initialTargets]);

  const dirtyCount = useMemo(
    () => items.filter((it) => it.dirtyCount > 0).length,
    [items]
  );

  if (!initialTargets) return null;

  const handleRemoveItem = (worktreePath: string) => {
    const next = itemsRef.current.filter((it) => it.worktreePath !== worktreePath);
    itemsRef.current = next;
    setItems(next);
    if (next.length === 0) closeModal();
  };

  const handleExcludeDirty = () => {
    const next = itemsRef.current.filter((it) => it.dirtyCount === 0);
    itemsRef.current = next;
    setItems(next);
    if (next.length === 0) closeModal();
  };

  const handleConfirm = () => {
    if (items.length === 0) {
      closeModal();
      return;
    }
    if (dirtyCount > 0 && !forceDirty) {
      showToast(
        "변경사항이 있는 Worktree를 포함하려면 강제 삭제 옵션을 체크하거나 제외해 주세요",
        "error",
        3600
      );
      return;
    }

    const snap = items;
    const app = useAppStore.getState();

    // 1. Clean up UI drawer/selection/splits atomically
    cleanupUiForRemovedWorktrees(
      snap.map((it) => ({
        projectId: it.projectId,
        worktreePath: it.worktreePath,
        terminalAddresses: it.terminalAddresses,
      }))
    );

    // 2. Cancel any matching auto-review jobs so orchestrator state stays consistent
    for (const it of snap) {
      const normWt = normalizePath(it.worktreePath);
      const job = app.autoReviewJobsByWorktree[normWt];
      if (job) {
        void cancelAutoReviewJob(job.request_id).catch(() => {});
      }
    }

    // 3. Optimistically animate exit (260ms shrink-collapse) or hide immediately in low-power mode
    const batchItems = snap.map((it) => ({
      projectId: it.projectId,
      normWorktreePath: normalizePath(it.worktreePath),
    }));
    const normPaths = batchItems.map((b) => b.normWorktreePath);
    const lowPower = app.settings.low_power_animations ?? false;

    closeModal();
    clearBulkSelection();
    showToast(
      `${snap.length}개 Worktree를 백그라운드에서 일괄 삭제 중...`,
      "info",
      3000
    );

    if (lowPower) {
      app.markWorktreesRemovingBatch(batchItems);
    } else {
      useUiStore.getState().markWorktreesExiting(normPaths);
      setTimeout(() => {
        const exiting = useUiStore.getState().exitingWorktreePaths;
        const stillExiting = batchItems.filter(
          (b) => exiting[b.normWorktreePath]
        );
        if (stillExiting.length === 0) return;
        useAppStore.getState().markWorktreesRemovingBatch(stillExiting);
        useUiStore
          .getState()
          .clearWorktreesExiting(stillExiting.map((b) => b.normWorktreePath));
      }, 260);
    }

    // 4. Dispatch batch Rust teardown (same-repo sequential, cross-repo parallel)
    const payload = snap.map((it) => ({
      project_id: it.projectId,
      worktree_path: it.worktreePath,
      branch_name: it.branch,
      force: forceDirty || it.dirtyCount > 0,
      delete_branch:
        branchMode === "all" || (branchMode === "merged_only" && it.isMerged),
      terminal_addresses: it.terminalAddresses,
    }));

    void teardownWorktreesBatch(payload).catch((err) => {
      useAppStore
        .getState()
        .finishWorktreesRemovingBatch(
          snap.map((it) => normalizePath(it.worktreePath)),
          {}
        );
      useUiStore
        .getState()
        .showToast(`일괄 Worktree 삭제 시작 실패: ${String(err)}`, "error", 6000);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-full max-w-lg rounded-[22px] overflow-hidden flex flex-col max-h-[82vh]"
        style={{ borderColor: "var(--action-border)" }}
      >
        <div
          className="px-5 py-4 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2" style={{ color: "var(--action-fg)" }}>
            <Trash2 className="w-4 h-4" />
            <h3 className="text-sm font-bold">
              Worktree 일괄 삭제 ({items.length}개)
            </h3>
          </div>
          <button
            type="button"
            onClick={closeModal}
            className="p-1 rounded-full cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-3.5 overflow-y-auto min-h-0">
          <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto pr-1">
            {items.map((it) => (
              <div
                key={it.worktreePath}
                className="rounded-xl px-3 py-2 flex items-center justify-between gap-2"
                style={{
                  background: "var(--surface-1)",
                  border: "1px solid var(--divider)",
                }}
              >
                <div className="min-w-0 flex items-center gap-2 flex-wrap">
                  <span
                    className="text-xs font-bold truncate max-w-[200px]"
                    style={{ color: "var(--text-primary)" }}
                    title={it.worktreePath}
                  >
                    {it.branch}
                  </span>
                  {it.isMerged && (
                    <span
                      className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full font-bold"
                      style={{
                        background: "var(--ready-soft)",
                        color: "var(--ready-fg)",
                      }}
                    >
                      MERGED
                    </span>
                  )}
                  {it.dirtyCount > 0 && (
                    <span
                      className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full font-bold"
                      style={{
                        background: "var(--action-soft)",
                        color: "var(--action-fg)",
                      }}
                    >
                      Dirty {it.dirtyCount}
                    </span>
                  )}
                  {it.terminalAddresses.length > 0 && (
                    <span
                      className="text-[10px] font-mono-code px-1.5 py-0.5 rounded-full"
                      style={{
                        background: "var(--pill-bg)",
                        color: "var(--text-muted)",
                      }}
                    >
                      세션 {it.terminalAddresses.length}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleRemoveItem(it.worktreePath)}
                  title="삭제 목록에서 제외"
                  className="p-1 rounded-full cursor-pointer shrink-0 hover:opacity-80"
                  style={{ color: "var(--text-faint)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {dirtyCount > 0 && (
            <div
              className="rounded-xl p-3 flex flex-col gap-2"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div
                  className="flex items-center gap-1.5 text-xs font-bold"
                  style={{ color: "var(--action-fg)" }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>미커밋 변경사항이 있는 Worktree가 {dirtyCount}개 있습니다</span>
                </div>
                <button
                  type="button"
                  onClick={handleExcludeDirty}
                  className="jjdr-pill px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                  style={{ color: "var(--text-primary)" }}
                >
                  변경사항 있는 항목 제외
                </button>
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceDirty}
                  onChange={(e) => setForceDirty(e.target.checked)}
                />
                <span style={{ color: "var(--text-primary)" }}>
                  변경사항을 무시하고 강제 삭제 (Force)
                </span>
              </label>
            </div>
          )}

          <div
            className="rounded-xl p-3 flex flex-col gap-2"
            style={{
              background: "var(--surface-1)",
              border: "1px solid var(--divider)",
            }}
          >
            <div
              className="text-[11px] font-bold"
              style={{ color: "var(--text-muted)" }}
            >
              로컬 Git 브랜치 정리 옵션
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {(
                [
                  ["merged_only", "머지된 브랜치만 삭제 (권장)"],
                  ["all", "선택한 브랜치 모두 삭제"],
                  ["none", "브랜치 유지"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setBranchMode(mode)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={
                    branchMode === mode
                      ? {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent-border)",
                          color: "var(--accent-fg)",
                        }
                      : {
                          background: "var(--pill-bg)",
                          border: "1px solid var(--pill-border)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeModal}
              className="jjdr-pill px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              취소
            </button>
            <button
              type="button"
              disabled={items.length === 0 || (dirtyCount > 0 && !forceDirty)}
              onClick={handleConfirm}
              className="px-4 py-2 rounded-full text-xs font-bold cursor-pointer disabled:opacity-40"
              style={{
                background: "var(--action-fg)",
                color: "#fff",
              }}
            >
              {items.length}개 일괄 삭제
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
