import React from "react";
import { AlertTriangle, Archive, FolderArchive } from "lucide-react";
import type { FlowCleanupActionMode } from "../../utils/flowCleanupSummary";
import type { FlowBundleDocCandidate } from "../../utils/flowRegistry";

interface FlowCleanupOptionsCardProps {
  branch: string;
  isMerged: boolean;
  dirtyCount: number;
  actionsDisabled: boolean;
  exportBundle: boolean;
  bundleFolder: string;
  includeReadme: boolean;
  availableDocs: readonly FlowBundleDocCandidate[];
  selectedDocs: Record<string, boolean>;
  effectiveSaveArchive: boolean;
  cleanupMode: FlowCleanupActionMode;
  deleteBranch: boolean;
  forceDelete: boolean;
  onExportBundleChange: (v: boolean) => void;
  onBundleFolderChange: (v: string) => void;
  onIncludeReadmeChange: (v: boolean) => void;
  onToggleDoc: (file: string, checked: boolean) => void;
  onSaveArchiveChange: (v: boolean) => void;
  onCleanupModeChange: (mode: FlowCleanupActionMode) => void;
  onDeleteBranchChange: (v: boolean) => void;
  onForceDeleteChange: (v: boolean) => void;
}

const CLEANUP_MODE_OPTIONS: ReadonlyArray<{
  id: FlowCleanupActionMode;
  label: string;
  desc: string;
}> = [
  {
    id: "delete_worktree",
    label: "Worktree 삭제 (권장)",
    desc: "연결된 터미널 종료 후 Worktree 폴더를 깔끔하게 제거합니다.",
  },
  {
    id: "close_flow_only",
    label: "Worktree 유지 · Flow만 완료 종료",
    desc: ".jjdr-flow/만 정리하고 Worktree는 일반 작업용으로 남겨둡니다.",
  },
  {
    id: "keep_all",
    label: "산출물만 보관하고 그대로 유지",
    desc: "PR 폴더/아카이브 저장만 수행하고 현재 상태를 유지합니다.",
  },
];

/**
 * PR bundle folder export, permanent archive, and 3-way local cleanup checklist card
 * embedded inside `FlowCleanupWorkspace`. Zero-Blur, `React.memo`.
 */
export const FlowCleanupOptionsCard = React.memo(function FlowCleanupOptionsCard({
  branch,
  isMerged,
  dirtyCount,
  actionsDisabled,
  exportBundle,
  bundleFolder,
  includeReadme,
  availableDocs,
  selectedDocs,
  effectiveSaveArchive,
  cleanupMode,
  deleteBranch,
  forceDelete,
  onExportBundleChange,
  onBundleFolderChange,
  onIncludeReadmeChange,
  onToggleDoc,
  onSaveArchiveChange,
  onCleanupModeChange,
  onDeleteBranchChange,
  onForceDeleteChange,
}: FlowCleanupOptionsCardProps) {
  return (
    <div
      className="rounded-2xl p-3.5 flex flex-col gap-3"
      style={{
        background: "var(--input-bg)",
        border: "1px solid var(--divider)",
      }}
    >
      {/* Option 1: PR-Scoped Folder Export in Main Repo */}
      <div className="flex flex-col gap-2">
        <label className="flex items-start gap-2.5 cursor-pointer text-left">
          <input
            type="checkbox"
            checked={exportBundle}
            disabled={actionsDisabled}
            onChange={(e) => onExportBundleChange(e.target.checked)}
            className="mt-0.5"
          />
          <div className="flex-1 min-w-0">
            <div
              className="text-xs font-bold inline-flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <FolderArchive
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span>프로젝트에 PR 단위 폴더로 산출물 저장</span>
            </div>
            <p className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
              메인 레포 <code>docs/pr-archive/</code>에 저장되어 Worktree 삭제 후에도 남습니다.
            </p>
          </div>
        </label>

        {exportBundle && (
          <div
            className="ml-6 p-2.5 rounded-xl flex flex-col gap-2"
            style={{
              background: "var(--card-bg)",
              border: "1px solid var(--card-border)",
            }}
          >
            <div className="flex items-center gap-1.5 text-[11px] font-mono-code">
              <span className="shrink-0" style={{ color: "var(--text-faint)" }}>
                docs/pr-archive/
              </span>
              <input
                type="text"
                value={bundleFolder}
                disabled={actionsDisabled}
                onChange={(e) => onBundleFolderChange(e.target.value)}
                className="jjdr-input flex-1 min-w-0 px-2 py-1 rounded-lg text-[11px] font-mono-code"
                placeholder="PR-42_feature-name"
              />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <label
                className="inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                <input
                  type="checkbox"
                  checked={includeReadme}
                  disabled={actionsDisabled}
                  onChange={(e) => onIncludeReadmeChange(e.target.checked)}
                />
                <span>README.md (PR 종합 요약)</span>
              </label>
              {availableDocs.map((d) => (
                <label
                  key={d.file}
                  className="inline-flex items-center gap-1 text-[10.5px] font-mono-code cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <input
                    type="checkbox"
                    checked={selectedDocs[d.file] !== false}
                    disabled={actionsDisabled}
                    onChange={(e) => onToggleDoc(d.file, e.target.checked)}
                  />
                  <span>{d.file}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Option 2: JJDR Permanent Archive */}
      <label
        className="flex items-start gap-2.5 pt-2.5 cursor-pointer text-left"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <input
          type="checkbox"
          checked={effectiveSaveArchive}
          disabled={actionsDisabled || cleanupMode === "delete_worktree"}
          onChange={(e) => onSaveArchiveChange(e.target.checked)}
          className="mt-0.5"
        />
        <div className="flex-1 min-w-0">
          <div
            className="text-xs font-bold inline-flex items-center gap-1.5"
            style={{ color: "var(--text-primary)" }}
          >
            <Archive
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--ready-fg)" }}
            />
            <span>JJDR 영구 아카이브 보관</span>
          </div>
          <p className="text-[11px] mt-0.5" style={{ color: "var(--text-muted)" }}>
            {cleanupMode === "delete_worktree"
              ? "Worktree 삭제 시 %APPDATA%/jjdr/flow-archive/에 자동 백업됩니다."
              : "Ctrl+K → Flow 아카이브에서 언제든 검색·열람할 수 있습니다."}
          </p>
        </div>
      </label>

      {/* Option 3: 3-Way Local Workspace Disposition */}
      <div
        className="pt-2.5 flex flex-col gap-2 text-left"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <span
          className="font-mono-code text-[10px] font-bold tracking-[0.12em] uppercase"
          style={{ color: "var(--text-muted)" }}
        >
          작업공간 정리 방식
        </span>
        {CLEANUP_MODE_OPTIONS.map((opt) => (
          <label
            key={opt.id}
            className="flex items-start gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer transition-colors"
            style={
              cleanupMode === opt.id
                ? {
                    background: "var(--accent-soft)",
                    border: "1px solid var(--accent-border)",
                  }
                : {
                    background: "transparent",
                    border: "1px solid transparent",
                  }
            }
          >
            <input
              type="radio"
              name="flow-cleanup-mode"
              checked={cleanupMode === opt.id}
              disabled={actionsDisabled}
              onChange={() => onCleanupModeChange(opt.id)}
              className="mt-0.5"
            />
            <div className="min-w-0">
              <div
                className="text-xs font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                {opt.label}
              </div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {opt.desc}
              </div>
            </div>
          </label>
        ))}

        {cleanupMode === "delete_worktree" && (
          <div className="ml-6 flex flex-col gap-1.5">
            {branch.trim() && (
              <label
                className="inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <input
                  type="checkbox"
                  checked={deleteBranch}
                  disabled={actionsDisabled}
                  onChange={(e) => onDeleteBranchChange(e.target.checked)}
                />
                <span>
                  로컬 브랜치 <code className="font-mono-code">{branch}</code> 함께 삭제
                  {!isMerged ? " (미머지 주의)" : ""}
                </span>
              </label>
            )}
            {dirtyCount > 0 && (
              <label
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--action-fg)" }}
              >
                <input
                  type="checkbox"
                  checked={forceDelete}
                  disabled={actionsDisabled}
                  onChange={(e) => onForceDeleteChange(e.target.checked)}
                />
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>미커밋 변경 {dirtyCount}건 무시하고 강제 삭제 (force)</span>
              </label>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
