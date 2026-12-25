import React, { useEffect, useState } from "react";
import { AlertTriangle, Compass, Trash2, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  listProjectWorktrees,
  teardownWorktree,
} from "../../services/tauriBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { cleanupUiForRemovedWorktrees } from "../../utils/teardownUiCleanup";
import { extractWorktreeFolderSlug } from "../../utils/worktreeDisplay";

export const TeardownModal = React.memo(function TeardownModal() {
  const target = useUiStore((s) => s.teardownTarget);
  const setTarget = useUiStore((s) => s.setTeardownTarget);
  const showToast = useUiStore((s) => s.showToast);
  const hasFlow = useFlowStore((s) =>
    target ? Boolean(s.flowsByWorktree[normalizePath(target.worktreePath)]) : false
  );

  const [deleteBranch, setDeleteBranch] = useState(true);
  const [force, setForce] = useState(false);

  useEffect(() => {
    if (target) {
      setDeleteBranch(Boolean(target.branch) && target.isMerged);
      setForce(false);
    }
  }, [target]);

  if (!target) return null;

  const hasBranch = Boolean(target.branch?.trim());
  const branchDisplay =
    target.branch?.trim() ||
    extractWorktreeFolderSlug(target.worktreePath) ||
    "(detached)";

  const handleConfirm = () => {
    const snap = target;
    const normWt = normalizePath(snap.worktreePath);

    // 1. Atomically detach right terminal drawer & clear selection/splits for the deleted worktree
    const allTerminals = cleanupUiForRemovedWorktrees([
      {
        projectId: snap.projectId,
        worktreePath: snap.worktreePath,
        terminalAddresses: snap.terminalAddresses,
      },
    ]);

    // 2. Optimistically animate exit (260ms shrink-collapse) or remove immediately in low-power mode
    const lowPower = useAppStore.getState().settings.low_power_animations ?? false;
    setTarget(null);
    showToast(`'${branchDisplay}' 백그라운드에서 삭제 중...`, "info", 2800);
    if (lowPower) {
      useAppStore.getState().markWorktreeRemoving(snap.projectId, normWt);
    } else {
      useUiStore.getState().markWorktreesExiting([normWt]);
      setTimeout(() => {
        if (!useUiStore.getState().exitingWorktreePaths[normWt]) return;
        useAppStore.getState().markWorktreeRemoving(snap.projectId, normWt);
        useUiStore.getState().clearWorktreesExiting([normWt]);
      }, 260);
    }

    // 3. Dispatch background Rust teardown (result arrives via `jjdr:worktree-teardown-result`)
    void teardownWorktree({
      project_id: snap.projectId,
      worktree_path: snap.worktreePath,
      branch_name: snap.branch || undefined,
      force,
      delete_branch: hasBranch && deleteBranch,
      terminal_addresses: allTerminals,
    }).catch(async (err) => {
      const latest = await listProjectWorktrees(snap.projectId).catch(() => null);
      useAppStore
        .getState()
        .finishWorktreeRemoving(snap.projectId, normWt, latest);
      useUiStore
        .getState()
        .showToast(`Worktree 삭제 시작 실패 (${branchDisplay}): ${String(err)}`, "error", 6000);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-full max-w-md rounded-[22px] overflow-hidden"
        style={{ borderColor: "var(--action-border)" }}
      >
        <div
          className="px-5 py-4 flex items-center justify-between"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div
            className="flex items-center gap-2"
            style={{ color: "var(--action-fg)" }}
          >
            <Trash2 className="w-4 h-4" />
            <h3 className="text-sm font-bold">Clean Worktree Teardown</h3>
          </div>
          <button
            onClick={() => setTarget(null)}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div
            className="font-mono-code"
            style={{ color: "var(--text-primary)" }}
          >
            Branch:{" "}
            <span className="font-bold">
              {hasBranch
                ? target.branch
                : branchDisplay === "(detached)"
                ? "(detached)"
                : `${branchDisplay} (detached)`}
            </span>
          </div>
          <div
            className="text-[11px] font-mono-code break-all"
            style={{ color: "var(--text-muted)" }}
          >
            {target.worktreePath}
          </div>

          {hasFlow && (
            <div
              className="p-3 rounded-2xl flex items-start gap-2"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--accent)",
              }}
            >
              <Compass className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                <code className="font-mono-code">.jjdr-flow/</code> 문서가 삭제 전
                영구 아카이브에 자동 보관됩니다.
              </span>
            </div>
          )}

          {target.dirtyCount > 0 && (
            <div
              className="p-3 rounded-2xl flex items-start gap-2"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
                color: "var(--warn-fg)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                This worktree has {target.dirtyCount} uncommitted file(s). Enable
                Force Remove only if you want to discard them.
              </span>
            </div>
          )}

          {hasBranch && (
            <label
              className="flex items-center gap-2 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <input
                type="checkbox"
                checked={deleteBranch}
                onChange={(e) => setDeleteBranch(e.target.checked)}
              />
              Also delete local Git branch (
              {target.isMerged ? "already merged" : "unmerged"})
            </label>
          )}

          {target.dirtyCount > 0 && (
            <label
              className="flex items-center gap-2 cursor-pointer"
              style={{ color: "var(--action-fg)" }}
            >
              <input
                type="checkbox"
                checked={force}
                onChange={(e) => setForce(e.target.checked)}
              />
              Force remove worktree and discard uncommitted changes
            </label>
          )}
        </div>

        <div
          className="px-5 py-3.5 flex justify-end gap-2"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
          }}
        >
          <button
            onClick={() => setTarget(null)}
            className="px-4 py-1.5 rounded-full text-xs cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={target.dirtyCount > 0 && !force}
            className="px-4 py-1.5 rounded-full text-xs font-semibold disabled:opacity-40 text-white cursor-pointer"
            style={{ background: "var(--action-fg)" }}
          >
            Teardown Now
          </button>
        </div>
      </div>
    </div>
  );
});
