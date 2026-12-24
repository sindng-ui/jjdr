import React, { useEffect, useState } from "react";
import { AlertTriangle, EyeOff, GitBranch, Pencil, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import type { MissionKind } from "../../types/domain";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  attachWorktreeBranch,
  inspectGitRepo,
  listProjectWorktrees,
  renameWorktreeBranch,
} from "../../services/tauriBridge";
import {
  MISSION_KIND_META,
  normalizeMissionKind,
  normalizePrNumber,
} from "../../utils/missionDetector";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";
import {
  shortCommitSha,
  suggestRecoveryBranchName,
} from "../../utils/worktreeDisplay";
import { MissionTagPicker } from "../shared/MissionBadges";

function worktreeBasename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export const EditWorktreeModal = React.memo(function EditWorktreeModal() {
  const target = useUiStore((s) => s.editWorktreeTarget);
  const setTarget = useUiStore((s) => s.setEditWorktreeTarget);
  const showToast = useUiStore((s) => s.showToast);

  const normPath = target ? normalizePath(target.worktreePath) : "";
  const existingMeta = useAppStore((s) =>
    normPath ? s.worktreeMeta[normPath] : undefined
  );
  const autoMission = useAppStore((s) =>
    normPath ? s.autoMissionByWorktree[normPath] : undefined
  );
  const autoOpenPr = useAppStore((s) =>
    target && !target.isMain && target.branch
      ? s.myOpenPrByProjectBranch[`${target.projectId}::${target.branch}`]
      : undefined
  );
  const projectRepoPath = useAppStore((s) =>
    target ? s.projects.find((p) => p.id === target.projectId)?.repo_path : undefined
  );
  const hasAutoReviewJob = useAppStore((s) =>
    normPath ? Boolean(s.autoReviewJobsByWorktree[normPath]) : false
  );

  const [displayName, setDisplayName] = useState("");
  const [note, setNote] = useState("");
  const [missionKind, setMissionKind] = useState<MissionKind | null>(null);
  const [prNumberText, setPrNumberText] = useState("");
  const [prBadgeHidden, setPrBadgeHidden] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [recoveryMode, setRecoveryMode] = useState<"new" | "existing">("new");
  const [recoveryBranchInput, setRecoveryBranchInput] = useState("");
  const [selectedExistingBranch, setSelectedExistingBranch] = useState("");
  const [localBranches, setLocalBranches] = useState<string[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAutoReview = target
    ? hasAutoReviewJob || isAutoReviewWorktreePath(target.worktreePath)
    : false;
  const isRebasing = Boolean(target?.rebaseBranch);
  const canRecoverDetached = Boolean(
    target?.isDetached && !isRebasing && !isAutoReview
  );

  useEffect(() => {
    if (!target) return;
    const norm = normalizePath(target.worktreePath);
    const meta = useAppStore.getState().worktreeMeta[norm];
    const fallbackName = target.branch || worktreeBasename(target.worktreePath);
    setDisplayName(meta?.display_name?.trim() || fallbackName);
    setNote(meta?.note ?? "");
    setMissionKind(normalizeMissionKind(meta?.mission_kind));
    setPrNumberText(meta?.pr_number ? String(meta.pr_number) : "");
    setPrBadgeHidden(Boolean(meta?.pr_badge_hidden));
    setBranchName(target.branch || "");
    setRecoveryMode("new");
    setRecoveryBranchInput(
      suggestRecoveryBranchName(
        target.worktreePath,
        target.sessionBranchHint,
        target.headSha
      )
    );
    setSelectedExistingBranch("");
    setError(null);
  }, [target]);

  useEffect(() => {
    if (!target || !canRecoverDetached || !projectRepoPath) {
      setLocalBranches([]);
      setBranchesLoading(false);
      return;
    }
    let cancelled = false;
    setBranchesLoading(true);
    void inspectGitRepo(projectRepoPath)
      .then((info) => {
        if (cancelled) return;
        const normSelf = normalizePath(target.worktreePath);
        const wts =
          useAppStore.getState().worktreesByProject[target.projectId] ?? [];
        const checkedOutElsewhere = new Set(
          wts
            .filter(
              (w) =>
                normalizePath(w.path) !== normSelf &&
                !w.is_detached &&
                Boolean(w.branch)
            )
            .map((w) => w.branch)
        );
        const available = info.branches.filter(
          (br) => !checkedOutElsewhere.has(br)
        );
        setLocalBranches(available);
        setSelectedExistingBranch((prev) =>
          prev && available.includes(prev) ? prev : available[0] || ""
        );
      })
      .catch(() => {
        if (!cancelled) {
          setLocalBranches([]);
          setSelectedExistingBranch("");
        }
      })
      .finally(() => {
        if (!cancelled) setBranchesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target, canRecoverDetached, projectRepoPath]);

  if (!target) return null;

  const handleRecoverDetachedBranch = async () => {
    const chosen =
      recoveryMode === "new"
        ? recoveryBranchInput.trim()
        : selectedExistingBranch.trim();
    if (!chosen || recovering) return;
    setRecovering(true);
    setError(null);
    try {
      const attached = await attachWorktreeBranch({
        project_id: target.projectId,
        worktree_path: target.worktreePath,
        branch_name: chosen,
        create_new: recoveryMode === "new",
      });
      const updatedWts = await listProjectWorktrees(target.projectId).catch(
        () => null
      );
      if (updatedWts) {
        useAppStore.getState().setProjectWorktrees(target.projectId, updatedWts);
      }
      showToast(
        recoveryMode === "new"
          ? `새 브랜치 '${attached}'을(를) 생성해 연결했습니다.`
          : `기존 브랜치 '${attached}'(으)로 복귀했습니다.`,
        "success"
      );
      setTarget(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setRecovering(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      // Optional Git branch rename for non-main attached worktrees
      const nextBranch = branchName.trim();
      if (
        !target.isMain &&
        !target.isDetached &&
        !isRebasing &&
        target.branch &&
        nextBranch &&
        nextBranch !== target.branch
      ) {
        await renameWorktreeBranch({
          project_id: target.projectId,
          old_branch: target.branch,
          new_branch: nextBranch,
        });
        const updatedWts = await listProjectWorktrees(target.projectId).catch(
          () => null
        );
        if (updatedWts) {
          useAppStore
            .getState()
            .setProjectWorktrees(target.projectId, updatedWts);
        }
      }

      const nextPr = normalizePrNumber(prNumberText);
      const matchedOpenPr =
        nextPr !== null
          ? useAppStore
              .getState()
              .myOpenPrs.find(
                (p) =>
                  p.pr_number === nextPr &&
                  p.project_ids.includes(target.projectId)
              )
          : undefined;
      const preservedUrl =
        nextPr !== null
          ? existingMeta?.pr_number === nextPr
            ? existingMeta.pr_url ?? matchedOpenPr?.pr_url ?? null
            : matchedOpenPr?.pr_url ?? null
          : null;

      const trimmedName = displayName.trim();
      const effectiveBranch = nextBranch || target.branch || "";
      const hadCustomAlias = Boolean(existingMeta?.display_name?.trim());
      const defaultShownName =
        target.branch || worktreeBasename(target.worktreePath);
      // Avoid freezing a stale branch name as a custom alias when the user didn't customize
      // the display name or when it matches the resulting Git branch name.
      const resolvedDisplayName =
        !trimmedName ||
        trimmedName === effectiveBranch ||
        (!hadCustomAlias && trimmedName === defaultShownName)
          ? null
          : trimmedName;

      useAppStore.getState().setWorktreeMeta(normPath, {
        display_name: resolvedDisplayName,
        note: note.trim() || null,
        mission_kind: missionKind,
        pr_number: nextPr,
        pr_url: preservedUrl,
        pr_badge_hidden: nextPr === null && prBadgeHidden ? true : null,
      });

      showToast("Worktree 카드가 업데이트되었습니다.", "success");
      setTarget(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="jjdr-modal w-full max-w-md rounded-[22px] overflow-hidden"
      >
        <div
          className="px-5 py-4 flex items-center justify-between"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Pencil
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <h3
              className="text-sm font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              Worktree 카드 편집
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setTarget(null)}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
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

          <div
            className="text-[11px] font-mono-code truncate"
            style={{ color: "var(--text-muted)" }}
          >
            {target.worktreePath}
          </div>

          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              카드 표시 이름 (별칭)
            </label>
            <input
              type="text"
              autoFocus={!target.focusBranchRecovery}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={`비워두면 Git 브랜치명(${target.branch || "main"}) 표시`}
              className="jjdr-input w-full px-3.5 py-2 rounded-full"
            />
          </div>

          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              작업 태그 &amp; PR 번호 (선택 · 비우면 자동 감지)
            </label>
            <MissionTagPicker
              kind={missionKind}
              prNumberText={prNumberText}
              onKindChange={setMissionKind}
              onPrNumberChange={(next) => {
                setPrNumberText(next);
                if (next.trim()) setPrBadgeHidden(false);
              }}
              autoHint={
                autoOpenPr || (autoMission && (autoMission.kind || autoMission.prNumber))
                  ? `Auto detected: ${[
                      autoMission?.kind
                        ? MISSION_KIND_META[autoMission.kind].label
                        : null,
                      autoOpenPr
                        ? `내 PR #${autoOpenPr.pr_number}${
                            autoOpenPr.pr_title ? ` (${autoOpenPr.pr_title})` : ""
                          }`
                        : autoMission?.prNumber
                        ? `PR #${autoMission.prNumber}`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}`
                  : null
              }
            />
            {!target.isMain && !isAutoReviewWorktreePath(target.worktreePath) && (
              <div className="mt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextHidden = !prBadgeHidden;
                    setPrBadgeHidden(nextHidden);
                    if (nextHidden) setPrNumberText("");
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={
                    prBadgeHidden
                      ? {
                          background: "var(--accent-soft)",
                          border: "1px solid var(--accent-border)",
                          color: "var(--accent)",
                        }
                      : {
                          background: "var(--input-bg)",
                          border: "1px solid var(--input-border)",
                          color: "var(--text-muted)",
                        }
                  }
                >
                  <EyeOff className="w-3 h-3" />
                  <span>
                    {prBadgeHidden
                      ? "카드 왼쪽 #PR 뱃지 숨김 중"
                      : "카드 왼쪽 #PR 뱃지 숨기기"}
                  </span>
                </button>
                <span
                  className="text-[10px]"
                  style={{ color: "var(--text-faint)" }}
                >
                  번호 입력 시 수동 고정
                </span>
              </div>
            )}
          </div>

          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              간단 메모 (선택)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="예: 결제 API 리팩토링, 핫픽스 확인 중..."
              className="jjdr-input w-full px-3.5 py-2 rounded-full"
            />
          </div>

          {canRecoverDetached && (
            <div
              className="p-3.5 rounded-2xl space-y-2.5"
              style={{
                background: "var(--warn-soft)",
                border: "1px solid var(--warn-border)",
              }}
            >
              <div
                className="flex items-center gap-1.5 font-bold"
                style={{ color: "var(--warn-fg)" }}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  분리된 HEAD 브랜치 복구
                  {shortCommitSha(target.headSha)
                    ? ` (@${shortCommitSha(target.headSha)})`
                    : ""}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRecoveryMode("new")}
                  className="px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                  style={
                    recoveryMode === "new"
                      ? {
                          background: "var(--warn-fg)",
                          color: "#111318",
                        }
                      : {
                          background: "var(--input-bg)",
                          border: "1px solid var(--input-border)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  새 브랜치 생성 (권장)
                </button>
                <button
                  type="button"
                  onClick={() => setRecoveryMode("existing")}
                  className="px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer"
                  style={
                    recoveryMode === "existing"
                      ? {
                          background: "var(--warn-fg)",
                          color: "#111318",
                        }
                      : {
                          background: "var(--input-bg)",
                          border: "1px solid var(--input-border)",
                          color: "var(--text-secondary)",
                        }
                  }
                >
                  기존 브랜치로 전환
                </button>
              </div>
              {recoveryMode === "new" ? (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    autoFocus={Boolean(target.focusBranchRecovery)}
                    value={recoveryBranchInput}
                    onChange={(e) => setRecoveryBranchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleRecoverDetachedBranch();
                      }
                    }}
                    placeholder="예: feat/recovered-work"
                    className="jjdr-input flex-1 px-3 py-1.5 rounded-full font-mono-code"
                  />
                  <button
                    type="button"
                    disabled={recovering || !recoveryBranchInput.trim()}
                    onClick={() => void handleRecoverDetachedBranch()}
                    className="px-3 py-1.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-45"
                    style={{ background: "var(--warn-fg)", color: "#111318" }}
                  >
                    {recovering ? "연결 중…" : "새 브랜치로 연결"}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <select
                    value={selectedExistingBranch}
                    onChange={(e) => setSelectedExistingBranch(e.target.value)}
                    className="jjdr-input flex-1 px-3 py-1.5 rounded-full font-mono-code"
                  >
                    {localBranches.length === 0 ? (
                      <option value="">
                        {branchesLoading
                          ? "로컬 브랜치 불러오는 중…"
                          : "전환 가능한 로컬 브랜치 없음"}
                      </option>
                    ) : (
                      localBranches.map((br) => (
                        <option key={br} value={br}>
                          {br}
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={recovering || !selectedExistingBranch.trim()}
                    onClick={() => void handleRecoverDetachedBranch()}
                    className="px-3 py-1.5 rounded-full text-[11px] font-bold shrink-0 cursor-pointer disabled:opacity-45"
                    style={{ background: "var(--warn-fg)", color: "#111318" }}
                  >
                    {recovering ? "전환 중…" : "브랜치로 전환"}
                  </button>
                </div>
              )}
              <p
                className="text-[10.5px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {recoveryMode === "new"
                  ? "현재 커밋에서 새 브랜치를 생성(`git checkout -b`)하므로 분리 상태에서 만든 커밋과 수정사항이 100% 보존됩니다."
                  : "선택한 기존 로컬 브랜치로 전환(`git checkout`)합니다. 다른 Worktree에 체크아웃된 브랜치는 전환할 수 없습니다."}
              </p>
            </div>
          )}

          {isRebasing && (
            <div
              className="p-3 rounded-2xl text-[11px]"
              style={{
                background: "var(--run-soft)",
                border: "1px solid var(--run-border)",
                color: "var(--text-secondary)",
              }}
            >
              리베이스 진행 중(
              <code className="font-mono-code font-bold">{target.rebaseBranch}</code>
              )에는 브랜치명을 변경할 수 없습니다. 터미널에서 리베이스를 먼저 마무리하세요.
            </div>
          )}

          {!target.isMain && !target.isDetached && !isRebasing && target.branch && (
            <div
              className="pt-3"
              style={{ borderTop: "1px solid var(--divider)" }}
            >
              <label
                className="flex items-center gap-1.5 mb-1.5 font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                <GitBranch
                  className="w-3.5 h-3.5"
                  style={{ color: "var(--ready-fg)" }}
                />
                <span>실제 Git 브랜치명 변경 (선택)</span>
              </label>
              <input
                type="text"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code"
              />
              <p
                className="mt-1 text-[10.5px]"
                style={{ color: "var(--text-faint)" }}
              >
                브랜치명을 수정하면 로컬 Git 브랜치가{" "}
                <code className="font-mono-code">git branch -m</code>으로
                변경됩니다.
              </p>
            </div>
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
            type="button"
            onClick={() => setTarget(null)}
            className="px-4 py-1.5 rounded-full text-xs cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="jjdr-primary-btn px-4 py-1.5 rounded-full text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {saving ? "저장 중..." : "저장"}
          </button>
        </div>
      </form>
    </div>
  );
});
