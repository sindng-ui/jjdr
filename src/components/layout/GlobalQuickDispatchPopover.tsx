import React, { useEffect, useMemo, useState } from "react";
import { GitBranch, SendHorizontal, Sparkles, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  createWorktreeAndLaunch,
  launchSession,
  sendTerminalKeys,
  sendTerminalText,
} from "../../services/tauriBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { isPlainShellSession } from "../../utils/worktreeSessions";

const NEW_WORKTREE_VALUE = "__new__";

function formatWorktreeOptionLabel(
  path: string,
  branch: string,
  isMain: boolean
): string {
  const leaf =
    path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
  if (isMain) {
    return `root (${branch || leaf})`;
  }
  return branch || leaf;
}

/**
 * Global Zero-Blur Quick Dispatch modal/popover.
 * Supports pre-filled PR review comment fix targets from Reviews without ever
 * opening the right terminal drawer or switching views.
 */
export const GlobalQuickDispatchPopover = React.memo(
  function GlobalQuickDispatchPopover() {
    const target = useUiStore((s) => s.quickDispatchTarget);
    const closeQuickDispatch = useUiStore((s) => s.closeQuickDispatch);
    const showToast = useUiStore((s) => s.showToast);
    const recordTerminalSubmit = useUiStore((s) => s.recordTerminalSubmit);

    const projects = useAppStore((s) => s.projects);

    const [projectId, setProjectId] = useState<string>(
      () => target?.projectId || projects[0]?.id || ""
    );
    const [worktreeTarget, setWorktreeTarget] = useState<string>(
      () => target?.worktreePath || NEW_WORKTREE_VALUE
    );
    const [prompt, setPrompt] = useState<string>(
      () => target?.initialPrompt || ""
    );
    const [busy, setBusy] = useState(false);

    useEffect(() => {
      if (!target) return;
      setProjectId(target.projectId || projects[0]?.id || "");
      setWorktreeTarget(target.worktreePath || NEW_WORKTREE_VALUE);
      setPrompt(target.initialPrompt || "");
    }, [target, projects]);

    const effectiveProjectId = projects.some((p) => p.id === projectId)
      ? projectId
      : projects[0]?.id ?? "";

    const rawWorktrees = useAppStore((s) =>
      effectiveProjectId ? s.worktreesByProject[effectiveProjectId] : undefined
    );

    const worktrees = useMemo(
      () => (rawWorktrees ?? []).filter((w) => !w.is_bare),
      [rawWorktrees]
    );

    const effectiveWorktreeTarget = useMemo(() => {
      if (worktreeTarget === NEW_WORKTREE_VALUE) return NEW_WORKTREE_VALUE;
      const normTarget = normalizePath(worktreeTarget);
      const exact = worktrees.find(
        (w) => w.path === worktreeTarget || normalizePath(w.path) === normTarget
      );
      return exact ? exact.path : NEW_WORKTREE_VALUE;
    }, [worktreeTarget, worktrees]);

    // Check on-demand (via getState) whether the chosen existing worktree already has a live AI session
    const liveAiSessionInTarget = useMemo(() => {
      if (effectiveWorktreeTarget === NEW_WORKTREE_VALUE) return null;
      const normWt = normalizePath(effectiveWorktreeTarget);
      const sessions = useAppStore.getState().computed.allSessions;
      return (
        sessions.find(
          (s) =>
            s.terminal.state === "live" &&
            !isPlainShellSession(s) &&
            normalizePath(s.worktreePath) === normWt
        ) ?? null
      );
    }, [effectiveWorktreeTarget]);

    if (!target) return null;

    const handleDispatch = async () => {
      const clean = prompt.trim();
      const project = projects.find((p) => p.id === effectiveProjectId);
      if (!clean || !project || busy) return;

      setBusy(true);
      try {
        if (effectiveWorktreeTarget === NEW_WORKTREE_VALUE) {
          const slug = clean
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 24);
          const branchName = `feat/${slug || "task"}-${Date.now()
            .toString(36)
            .slice(-4)}`;

          await createWorktreeAndLaunch({
            project_id: project.id,
            branch_name: branchName,
            base_branch: project.default_branch,
            launch_argv: [project.default_agent || "claude"],
            initial_prompt: clean,
          });
          showToast(
            `${project.name} 새 Worktree AI 출동 시작 (백그라운드)`,
            "success",
            2200
          );
        } else if (liveAiSessionInTarget) {
          await sendTerminalText(liveAiSessionInTarget.address, clean, true);
          await new Promise<void>((resolve) => setTimeout(resolve, 90));
          await sendTerminalKeys(liveAiSessionInTarget.address, ["enter"]);
          recordTerminalSubmit(liveAiSessionInTarget.address);
          showToast(
            `${project.name} · 실행 중인 ${
              liveAiSessionInTarget.agentLabel || "AI"
            } 세션에 지시를 전달했습니다`,
            "success",
            2400
          );
        } else {
          const wt = worktrees.find((w) => w.path === effectiveWorktreeTarget);
          if (!wt) return;
          await launchSession({
            project_id: project.id,
            cwd: wt.path,
            branch: wt.branch || undefined,
            argv: [project.default_agent || "claude"],
            initial_prompt: clean,
            autonomous: true,
          });
          const label = formatWorktreeOptionLabel(
            wt.path,
            wt.branch,
            wt.is_main
          );
          showToast(
            `${project.name} · ${label} AI 출동 시작 (백그라운드)`,
            "success",
            2200
          );
        }
        closeQuickDispatch();
      } catch (err) {
        showToast(`출동 실패: ${String(err)}`, "error", 3200);
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        onClick={closeQuickDispatch}
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "var(--modal-overlay)" }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="jjdr-modal w-full max-w-lg rounded-[22px] p-4 space-y-3 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <h2
                className="text-sm font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {target.heading || "새 AI 작업 즉시 출동"}
              </h2>
            </div>
            <button
              type="button"
              onClick={closeQuickDispatch}
              className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {projects.length === 0 ? (
            <div
              className="text-xs py-6 text-center"
              style={{ color: "var(--text-muted)" }}
            >
              등록된 Git 프로젝트가 없습니다. 먼저 프로젝트를 추가해주세요.
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label
                    className="text-[11px] font-semibold block"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    프로젝트
                  </label>
                  <select
                    value={effectiveProjectId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setWorktreeTarget(NEW_WORKTREE_VALUE);
                    }}
                    className="w-full h-9 px-2.5 rounded-xl text-xs focus:outline-none"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    className="text-[11px] font-semibold flex items-center gap-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <GitBranch className="w-3 h-3" />
                    <span>대상 Worktree</span>
                  </label>
                  <select
                    value={effectiveWorktreeTarget}
                    onChange={(e) => setWorktreeTarget(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl text-xs focus:outline-none"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={NEW_WORKTREE_VALUE}>
                      ✨ 새 Worktree 생성
                    </option>
                    {worktrees.map((w) => (
                      <option key={w.path} value={w.path}>
                        {formatWorktreeOptionLabel(w.path, w.branch, w.is_main)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {liveAiSessionInTarget && (
                <div
                  className="text-[11px] font-semibold px-3 py-1.5 rounded-xl"
                  style={{
                    background: "var(--ready-soft)",
                    border: "1px solid var(--ready-border)",
                    color: "var(--ready-fg)",
                  }}
                >
                  실행 중인 {liveAiSessionInTarget.agentLabel || "AI"} 세션에
                  백그라운드로 바로 전달됩니다 (터미널을 열지 않습니다)
                </div>
              )}

              <div className="space-y-1">
                <label
                  className="text-[11px] font-semibold block"
                  style={{ color: "var(--text-secondary)" }}
                >
                  작업 지시 (프롬프트)
                </label>
                <textarea
                  autoFocus
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      (e.ctrlKey || e.metaKey) &&
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      void handleDispatch();
                    }
                  }}
                  placeholder="AI에게 시킬 작업을 입력하세요... (Ctrl+Enter로 즉시 출동)"
                  className="w-full p-3 rounded-xl text-xs focus:outline-none resize-none leading-relaxed"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--input-border)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-faint)" }}
                >
                  Ctrl+Enter 전송 · 현재 화면 유지 (터미널 오픈 없음)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeQuickDispatch}
                    className="jjdr-pill px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={busy || !prompt.trim()}
                    onClick={() => void handleDispatch()}
                    className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-45"
                  >
                    <SendHorizontal className="w-3.5 h-3.5" />
                    <span>
                      {busy
                        ? "전달 중..."
                        : liveAiSessionInTarget
                        ? "AI에게 전달"
                        : "즉시 출동"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }
);
