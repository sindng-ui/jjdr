import React, { useMemo, useState } from "react";
import { GitBranch, Plus, SendHorizontal, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { usePendingWorktreeCreateStore } from "../../store/pendingWorktreeCreateStore";
import {
  createWorktreeAndLaunch,
  launchSession,
  listProjectWorktrees,
} from "../../services/tauriBridge";

const NEW_WORKTREE_VALUE = "__new__";

function formatWorktreeOptionLabel(
  path: string,
  branch: string,
  isMain: boolean
): string {
  const leaf = path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
  if (isMain) {
    return `root (${branch || leaf})`;
  }
  return branch || leaf;
}

/**
 * Compact footer bar in Companion Rail allowing teammates to dispatch a new
 * AI worker in 1 line without expanding the window.
 */
export const CompanionQuickDispatchBar = React.memo(
  function CompanionQuickDispatchBar() {
    const projects = useAppStore((s) => s.projects);
    const showToast = useUiStore((s) => s.showToast);

    const [open, setOpen] = useState(false);
    const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? "");
    const [worktreeTarget, setWorktreeTarget] =
      useState<string>(NEW_WORKTREE_VALUE);
    const [prompt, setPrompt] = useState("");
    const [busy, setBusy] = useState(false);

    const effectiveProjectId =
      projects.some((p) => p.id === projectId)
        ? projectId
        : projects[0]?.id ?? "";

    const rawWorktrees = useAppStore((s) =>
      effectiveProjectId ? s.worktreesByProject[effectiveProjectId] : undefined
    );

    const worktrees = useMemo(
      () => (rawWorktrees ?? []).filter((w) => !w.is_bare),
      [rawWorktrees]
    );

    const effectiveWorktreeTarget =
      worktreeTarget === NEW_WORKTREE_VALUE ||
      worktrees.some((w) => w.path === worktreeTarget)
        ? worktreeTarget
        : NEW_WORKTREE_VALUE;

    const handleDispatch = async () => {
      const clean = prompt.trim();
      const project = projects.find((p) => p.id === effectiveProjectId);
      if (!clean || !project || busy) return;

      setBusy(true);
      try {
        const defaultCmd = project.default_agent || "agy";
        const launchArgv = defaultCmd.split(/\s+/).filter(Boolean);
        if (effectiveWorktreeTarget === NEW_WORKTREE_VALUE) {
          const slug = clean
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 24);
          const branchName = `feat/${slug || "task"}-${Date.now()
            .toString(36)
            .slice(-4)}`;
          const requestId = usePendingWorktreeCreateStore.getState().startCreation({
            projectId: project.id,
            branchName,
            baseBranch: project.default_branch,
            agentLabel: launchArgv[0],
          });
          try {
            await createWorktreeAndLaunch({
              project_id: project.id,
              branch_name: branchName,
              base_branch: project.default_branch,
              launch_argv: launchArgv,
              initial_prompt: clean,
              request_id: requestId,
            });
            usePendingWorktreeCreateStore
              .getState()
              .updatePhase(requestId, "syncing");
            const updatedWts = await listProjectWorktrees(project.id).catch(
              () => null
            );
            if (updatedWts) {
              useAppStore.getState().setProjectWorktrees(project.id, updatedWts);
            }
            usePendingWorktreeCreateStore.getState().removeCreation(requestId);
            showToast(`${project.name} 새 워크트리 AI 출동 시작`, "success", 1600);
          } catch (createErr) {
            usePendingWorktreeCreateStore
              .getState()
              .failCreation(requestId, String(createErr));
            throw createErr;
          }
        } else {
          const wt = worktrees.find((w) => w.path === effectiveWorktreeTarget);
          if (!wt) return;
          await launchSession({
            project_id: project.id,
            cwd: wt.path,
            branch: wt.branch || undefined,
            argv: launchArgv,
            initial_prompt: clean,
            autonomous: true,
          });
          const label = formatWorktreeOptionLabel(
            wt.path,
            wt.branch,
            wt.is_main
          );
          showToast(`${project.name} · ${label} AI 출동 시작`, "success", 1600);
        }
        setPrompt("");
        setOpen(false);
      } catch (err) {
        showToast(`출동 실패: ${String(err)}`, "error");
      } finally {
        setBusy(false);
      }
    };

    if (projects.length === 0) return null;

    if (!open) {
      return (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full py-2 px-3 rounded-2xl text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 shrink-0"
          style={{
            background: "var(--accent-soft)",
            border: "1px solid var(--accent-border)",
            color: "var(--accent)",
          }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>AI에게 새 일 시키기</span>
        </button>
      );
    }

    return (
      <div
        className="rounded-2xl p-2.5 space-y-2 shrink-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--accent-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <select
            value={effectiveProjectId}
            disabled={busy}
            onChange={(e) => {
              setProjectId(e.target.value);
              setWorktreeTarget(NEW_WORKTREE_VALUE);
            }}
            className="text-xs font-bold rounded-lg px-2 py-1 outline-none flex-1 min-w-0"
            style={{
              background: "var(--input-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--divider)",
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <GitBranch
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <select
            value={effectiveWorktreeTarget}
            disabled={busy}
            aria-label="작업할 워크트리 선택"
            onChange={(e) => setWorktreeTarget(e.target.value)}
            className="text-[11px] font-medium rounded-lg px-2 py-1 outline-none flex-1 min-w-0"
            style={{
              background: "var(--input-bg)",
              color: "var(--text-primary)",
              border: "1px solid var(--divider)",
            }}
          >
            <option value={NEW_WORKTREE_VALUE}>
              + 새 워크트리 생성 (feat/...)
            </option>
            {worktrees.map((wt) => (
              <option key={wt.path} value={wt.path}>
                {formatWorktreeOptionLabel(wt.path, wt.branch, wt.is_main)}
              </option>
            ))}
          </select>
        </div>

        <div
          className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          <input
            type="text"
            autoFocus
            value={prompt}
            disabled={busy}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleDispatch();
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            placeholder="시킬 작업 1줄 입력 (Enter)..."
            className="flex-1 min-w-0 bg-transparent text-xs outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          <button
            type="button"
            disabled={!prompt.trim() || busy}
            onClick={() => void handleDispatch()}
            className="p-1 rounded-lg cursor-pointer disabled:opacity-35"
            style={{
              background: "var(--accent-soft)",
              color: "var(--accent)",
            }}
          >
            <SendHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }
);
