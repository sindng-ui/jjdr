import React, { useEffect, useRef, useState } from "react";
import { Compass, Play, X } from "lucide-react";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { flowInitWorktree } from "../../services/tauriFlowBridge";
import { FLOW_PRESET_META, FLOW_PRESET_ORDER } from "../../utils/flowMachine";
import {
  dispatchFlowPromptToSession,
  openFlowWorkspace,
  withFlowPaneDispatchGuard,
} from "../../utils/flowWorkspace";
import { markFlowAutopilotDispatchBarrier } from "../../utils/flowAutopilot";
import {
  acknowledgeWorktreeFlowSessions,
  markFlowDispatched,
} from "../../utils/zenFlowRouting";
import { normalizePath } from "../../workers/dashboardLogic";
import type { FlowPresetId } from "../../types/flow";
import { FlowAutopilotToggle } from "./FlowAutopilotToggle";

/**
 * Lightweight 1-click promotion modal to turn any existing Quick worktree
 * into a Flow worktree (initializes `.jjdr-flow/`, dispatches Plan prompt,
 * and lands right inside the `Alt+W` Flow split workspace).
 */
export const FlowPromoteModal = React.memo(function FlowPromoteModal() {
  const target = useFlowStore((s) => s.promoteFlowTarget);
  const setTarget = useFlowStore((s) => s.setPromoteFlowTarget);
  const showToast = useUiStore((s) => s.showToast);

  const [goal, setGoal] = useState("");
  const [preset, setPreset] = useState<FlowPresetId>("full");
  const [autopilot, setAutopilot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (target) {
      setGoal("");
      setPreset("full");
      setAutopilot(false);
      busyRef.current = false;
      setBusy(false);
      setError(null);
    }
  }, [target]);

  if (!target) return null;

  const dismissIfIdle = () => {
    if (!busyRef.current) setTarget(null);
  };

  const submitPromotion = async () => {
    const trimmed = goal.trim();
    if (!trimmed || busyRef.current) return;
    busyRef.current = true;
    if (mountedRef.current) {
      setBusy(true);
      setError(null);
    }
    const returnToZenInbox = useUiStore.getState().viewMode === "zen";
    try {
      const addr = await withFlowPaneDispatchGuard(async () => {
        const res = await flowInitWorktree({
          project_id: target.projectId,
          worktree_path: target.worktreePath,
          branch: target.branch,
          goal: trimmed,
          preset,
          autopilot,
        });
        if (autopilot) {
          markFlowAutopilotDispatchBarrier(normalizePath(target.worktreePath));
        }
        useFlowStore.getState().upsertFlow(target.worktreePath, res.state);
        return dispatchFlowPromptToSession({
          projectId: target.projectId,
          worktreePath: target.worktreePath,
          branch: target.branch,
          currentAddress: target.address,
          promptInstruction: res.prompt_instruction,
          sessionMode: "same_session",
        });
      });
      markFlowDispatched(target.worktreePath);
      acknowledgeWorktreeFlowSessions(target.worktreePath, {
        address: addr ?? target.address,
        includeNonPermNeedsYou: true,
      });
      busyRef.current = false;
      setTarget(null);
      showToast(`'${target.branch}' Flow 계획 수립을 시작했습니다.`, "success");
      if (
        useFlowStore.getState().flowsByWorktree[normalizePath(target.worktreePath)]
      ) {
        openFlowWorkspace({
          projectId: target.projectId,
          projectName: target.projectName,
          worktreePath: target.worktreePath,
          branch: target.branch,
          address: addr ?? target.address,
          stage: "plan",
          returnToZenInbox,
        });
      }
    } catch (err) {
      busyRef.current = false;
      if (mountedRef.current) {
        setError(String(err));
        setBusy(false);
      } else {
        useUiStore.getState().showToast(String(err), "error", 5000);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitPromotion();
  };

  return (
    <div
      data-flow-promote-busy={busy ? "true" : undefined}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
      onClick={dismissIfIdle}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="jjdr-modal w-full max-w-lg rounded-[22px] overflow-hidden"
      >
        <div
          className="px-5 py-4 flex items-center justify-between"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Compass
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <h3
              className="text-sm font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              Flow 모드로 전환 · {target.branch}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={dismissIfIdle}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-40 shrink-0"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4 shrink-0" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <p style={{ color: "var(--text-secondary)" }}>
            기존 Worktree를{" "}
            <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
              계획 → 구현 → 자체리뷰 → PR → 머지
            </span>{" "}
            Flow로 전환합니다. 문서는{" "}
            <code className="font-mono-code">.jjdr-flow/</code>에 Git과 격리되어
            저장됩니다.
          </p>

          {error && (
            <div
              className="p-3 rounded-2xl"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              {error}
            </div>
          )}

          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              Flow 프리셋
            </label>
            <div
              className="grid grid-cols-3 gap-1 p-1 rounded-xl"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              {FLOW_PRESET_ORDER.map((pid) => {
                const meta = FLOW_PRESET_META[pid];
                const active = preset === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    disabled={busy}
                    onClick={() => setPreset(pid)}
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-40"
                    style={{
                      background: active ? "var(--accent-soft)" : "transparent",
                      border: `1px solid ${
                        active ? "var(--accent-border)" : "transparent"
                      }`,
                      color: active
                        ? "var(--text-primary)"
                        : "var(--text-muted)",
                    }}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
            <p
              className="mt-1 text-[11px] leading-snug"
              style={{ color: "var(--text-faint)" }}
            >
              {FLOW_PRESET_META[preset].description}
            </p>
          </div>

          <FlowAutopilotToggle
            variant="card"
            enabled={autopilot}
            projectId={target.projectId}
            disabled={busy}
            onToggle={setAutopilot}
          />

          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              개발 목표 (Goal) *
            </label>
            <textarea
              rows={3}
              autoFocus
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) {
                  return;
                }
                if (
                  (e.ctrlKey || e.metaKey) &&
                  !e.altKey &&
                  !e.shiftKey &&
                  e.key === "Enter"
                ) {
                  e.preventDefault();
                  void submitPromotion();
                } else if (e.key === "Escape" && !busyRef.current) {
                  e.stopPropagation();
                  dismissIfIdle();
                }
              }}
              placeholder="예: OAuth 토큰 자동 갱신 로직 추가 및 만료 시 재로그인 복구 처리 (Ctrl+Enter 시작)"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-2xl resize-none"
            />
          </div>
        </div>

        <div
          className="px-5 py-3.5 flex justify-end gap-2"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
          }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={dismissIfIdle}
            className="px-4 py-1.5 rounded-full text-xs cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-muted)" }}
          >
            취소
          </button>
          <button
            type="submit"
            disabled={!goal.trim() || busy}
            className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>{busy ? "시작 중…" : "Flow 시작 & 계획서 작성"}</span>
          </button>
        </div>
      </form>
    </div>
  );
});
