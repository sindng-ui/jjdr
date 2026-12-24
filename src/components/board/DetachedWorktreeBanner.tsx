import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, GitBranch, Terminal } from "lucide-react";
import type { ProjectConfig, WorktreeInfo } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  attachWorktreeBranch,
  listProjectWorktrees,
} from "../../services/tauriBridge";
import {
  shortCommitSha,
  suggestRecoveryBranchName,
} from "../../utils/worktreeDisplay";

interface DetachedWorktreeBannerProps {
  project: ProjectConfig;
  worktree: WorktreeInfo;
  sessionBranchHint?: string | null;
  primarySessionAddress?: string | null;
  cardKey: string;
  onOpenTerminal: (cardKey: string, addr: string) => void;
}

/**
 * Glance Stage banner for user worktrees that are either:
 * 1) Mid-`git rebase` (calm guidance to finish or abort in terminal), or
 * 2) Unexpectedly detached HEAD (warning + 1-click new-branch recovery + existing-branch picker).
 */
export const DetachedWorktreeBanner = React.memo(function DetachedWorktreeBanner({
  project,
  worktree,
  sessionBranchHint,
  primarySessionAddress,
  cardKey,
  onOpenTerminal,
}: DetachedWorktreeBannerProps) {
  const [branchInput, setBranchInput] = useState(() =>
    suggestRecoveryBranchName(worktree.path, sessionBranchHint, worktree.head)
  );
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activePathRef = useRef(worktree.path);
  const userEditedRef = useRef(false);
  activePathRef.current = worktree.path;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    userEditedRef.current = false;
    setBranchInput(
      suggestRecoveryBranchName(worktree.path, sessionBranchHint, worktree.head)
    );
    setErrMsg(null);
    setBusy(false);
  }, [worktree.path]);

  useEffect(() => {
    if (userEditedRef.current) return;
    setBranchInput(
      suggestRecoveryBranchName(worktree.path, sessionBranchHint, worktree.head)
    );
  }, [worktree.path, worktree.head, sessionBranchHint]);

  if (worktree.rebase_branch) {
    return (
      <div
        className="rounded-[16px] px-4 py-3 flex items-center justify-between gap-3"
        style={{
          background: "var(--run-soft)",
          border: "1px solid var(--run-border)",
        }}
      >
        <div className="min-w-0 space-y-0.5">
          <div
            className="inline-flex items-center gap-1.5 text-xs font-bold"
            style={{ color: "var(--run-fg)" }}
          >
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span>Git Rebase 진행 중 ({worktree.rebase_branch})</span>
          </div>
          <p
            className="text-xs leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            리베이스 도중에는 Git이 일시적으로 HEAD를 분리합니다. 터미널에서{" "}
            <code className="font-mono-code">git rebase --continue</code> 또는{" "}
            <code className="font-mono-code">git rebase --abort</code>로 마무리하면 원래 브랜치로 복귀합니다.
          </p>
        </div>
        {primarySessionAddress && (
          <button
            type="button"
            onClick={() => onOpenTerminal(cardKey, primarySessionAddress)}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer shrink-0"
            style={{ color: "var(--text-primary)" }}
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>터미널 열기</span>
          </button>
        )}
      </div>
    );
  }

  const shortSha = shortCommitSha(worktree.head);

  const handleQuickCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = branchInput.trim();
    if (!trimmed || busy) return;
    const targetPath = worktree.path;
    setBusy(true);
    setErrMsg(null);
    try {
      const attached = await attachWorktreeBranch({
        project_id: project.id,
        worktree_path: targetPath,
        branch_name: trimmed,
        create_new: true,
      });
      const latest = await listProjectWorktrees(project.id).catch(() => null);
      if (latest) {
        useAppStore.getState().setProjectWorktrees(project.id, latest);
      }
      useUiStore
        .getState()
        .showToast(`브랜치 '${attached}'을(를) 생성해 연결했습니다.`, "success");
    } catch (err) {
      if (mountedRef.current && activePathRef.current === targetPath) {
        setErrMsg(String(err));
      }
    } finally {
      if (mountedRef.current && activePathRef.current === targetPath) {
        setBusy(false);
      }
    }
  };

  const handleOpenExistingPicker = () => {
    useUiStore.getState().setEditWorktreeTarget({
      projectId: project.id,
      worktreePath: worktree.path,
      branch: worktree.branch,
      isMain: worktree.is_main,
      isDetached: worktree.is_detached,
      headSha: worktree.head,
      rebaseBranch: worktree.rebase_branch ?? null,
      sessionBranchHint: sessionBranchHint ?? null,
      focusBranchRecovery: true,
    });
  };

  return (
    <div
      className="rounded-[16px] px-4 py-3 space-y-2.5"
      style={{
        background: "var(--warn-soft)",
        border: "1px solid var(--warn-border)",
      }}
    >
      <div className="space-y-0.5">
        <div
          className="inline-flex items-center gap-1.5 text-xs font-extrabold"
          style={{ color: "var(--warn-fg)" }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            HEAD가 브랜치에서 분리되어 있습니다
            {shortSha ? ` (@${shortSha})` : ""} · 커밋 유실 주의
          </span>
        </div>
        <p
          className="text-xs leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          이 상태에서 만든 커밋은 어떤 브랜치에도 연결되지 않아 브랜치 전환·정리 시 유실될 수 있습니다.
          새 브랜치를 만들면 현재 커밋과 수정사항이 100% 보존됩니다.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleQuickCreateBranch(e)}
        className="flex items-center gap-2 flex-wrap"
      >
        <input
          type="text"
          value={branchInput}
          onChange={(e) => {
            userEditedRef.current = true;
            setBranchInput(e.target.value);
            if (errMsg) setErrMsg(null);
          }}
          placeholder="새 브랜치명 입력 (예: feat/recover)"
          className="jjdr-input flex-1 min-w-[180px] px-3 py-1.5 rounded-full text-xs font-mono-code"
        />
        <button
          type="submit"
          disabled={busy || !branchInput.trim()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer shrink-0 disabled:opacity-45"
          style={{
            background: "var(--warn-fg)",
            color: "#111318",
          }}
        >
          <GitBranch className="w-3.5 h-3.5" />
          <span>{busy ? "연결 중…" : "새 브랜치로 복구"}</span>
        </button>
        <button
          type="button"
          onClick={handleOpenExistingPicker}
          className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0"
          style={{ color: "var(--text-primary)" }}
        >
          기존 브랜치 선택…
        </button>
      </form>

      {errMsg && (
        <div
          className="text-[11px] font-medium"
          style={{ color: "var(--action-fg)" }}
        >
          {errMsg}
        </div>
      )}
    </div>
  );
});
