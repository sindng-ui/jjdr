import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, ShieldAlert } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { approveTerminal } from "../../services/tauriBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { selectWorktreePermissionTarget } from "../../utils/flowLiveness";
import {
  acknowledgeWorktreeFlowSessions,
  clearFlowDispatched,
  markFlowDispatched,
} from "../../utils/zenFlowRouting";
import {
  completeZenFlowAndReturnToInbox,
  withFlowPaneDispatchGuard,
} from "../../utils/flowWorkspace";

interface FlowPermissionBannerProps {
  worktreePath: string;
  attachedAddress: string | null;
}

/**
 * Ultra-slim O(1) permission approval strip rendered at the top of `FlowLeftPaneShell`
 * ONLY when a live AI session in this Flow worktree is blocked waiting for permission.
 * Returns `null` (0 DOM, 0 re-renders) when idle. Zero-Blur, `React.memo`.
 */
export const FlowPermissionBanner = React.memo(function FlowPermissionBanner({
  worktreePath,
  attachedAddress,
}: FlowPermissionBannerProps) {
  const normWt = normalizePath(worktreePath);
  const permToken = useAppStore((s) =>
    selectWorktreePermissionTarget(s.terminals, attachedAddress, normWt)
  );
  const [approving, setApproving] = useState(false);
  const approvingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const sepIdx = permToken.indexOf("\0");
  const targetAddress = sepIdx >= 0 ? permToken.slice(0, sepIdx) : "";
  const statusMsg = sepIdx >= 0 ? permToken.slice(sepIdx + 1).trim() : "";

  const handleApprove = useCallback(async () => {
    if (!targetAddress || approvingRef.current) return;
    approvingRef.current = true;
    if (mountedRef.current) setApproving(true);
    try {
      await withFlowPaneDispatchGuard(async () => {
        await approveTerminal(targetAddress);
        markFlowDispatched(worktreePath);
        const returned = completeZenFlowAndReturnToInbox({
          worktreePath,
          address: targetAddress,
          toastMessage: "권한을 승인했습니다 · Zen Inbox로 복귀",
          playSfx: true,
        });
        if (!returned) {
          acknowledgeWorktreeFlowSessions(worktreePath, {
            address: targetAddress,
          });
          useUiStore.getState().showToast("권한을 승인했습니다.", "success", 2000);
        }
      });
    } catch (err) {
      clearFlowDispatched(worktreePath);
      useUiStore
        .getState()
        .showToast(`권한 승인 실패: ${String(err)}`, "error", 3600);
    } finally {
      approvingRef.current = false;
      if (mountedRef.current) setApproving(false);
    }
  }, [targetAddress, worktreePath]);

  if (!targetAddress) return null;

  return (
    <div
      data-flow-permission-banner="true"
      className="px-3.5 py-2 flex items-center justify-between gap-2.5 shrink-0"
      style={{
        background: "var(--action-soft)",
        borderBottom: "1px solid var(--action-border)",
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <ShieldAlert
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: "var(--action-fg)" }}
        />
        <span
          className="text-[11px] font-extrabold shrink-0"
          style={{ color: "var(--action-fg)" }}
        >
          권한 승인 필요
        </span>
        {statusMsg && (
          <span
            className="text-[11px] font-mono-code truncate"
            style={{ color: "var(--text-primary)" }}
            title={statusMsg}
          >
            {statusMsg}
          </span>
        )}
      </div>

      <button
        type="button"
        disabled={approving}
        onClick={() => void handleApprove()}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-45"
        style={{
          background: "var(--action-fg)",
          color: "#ffffff",
        }}
      >
        <Check className="w-3 h-3 shrink-0" />
        <span>{approving ? "승인 중…" : "승인"}</span>
      </button>
    </div>
  );
});
