import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronUp,
  FolderArchive,
} from "lucide-react";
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
  shortLabel: string;
  desc: string;
}> = [
  {
    id: "delete_worktree",
    shortLabel: "Worktree 삭제",
    desc: "연결된 터미널 종료 후 Worktree 폴더를 깔끔하게 제거합니다 (권장).",
  },
  {
    id: "close_flow_only",
    shortLabel: "Flow만 종료",
    desc: ".jjdr-flow/만 정리하고 Worktree는 일반 작업용으로 남겨둡니다.",
  },
  {
    id: "keep_all",
    shortLabel: "보관만",
    desc: "PR 폴더/아카이브 저장만 수행하고 현재 Worktree·Flow 상태를 유지합니다.",
  },
];

/**
 * 3-way segmented workspace disposition + progressive-disclosure archive/bundle
 * options embedded inside `FlowCleanupWorkspace`. Always keeps uncommitted dirty
 * force-delete warning visible when `cleanupMode === "delete_worktree" && dirtyCount > 0`.
 * Zero-Blur, `React.memo`.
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
  const [detailsOpen, setDetailsOpen] = useState(false);

  useEffect(() => {
    setDetailsOpen(false);
  }, [branch]);

  const activeModeOpt =
    CLEANUP_MODE_OPTIONS.find((opt) => opt.id === cleanupMode) ??
    CLEANUP_MODE_OPTIONS[0];
  const selectedFileCount =
    availableDocs.filter((d) => selectedDocs[d.file] !== false).length +
    (includeReadme ? 1 : 0);

  const branchDeleteSuffix =
    cleanupMode === "delete_worktree" && deleteBranch && branch.trim()
      ? !isMerged
        ? " · 미머지 브랜치 삭제"
        : " · 브랜치 삭제"
      : "";
  const storageSummaryText = `${
    exportBundle
      ? `docs/pr-archive/${bundleFolder.trim() || "PR"} (${selectedFileCount}건)${
          effectiveSaveArchive ? " + 영구 아카이브" : ""
        }`
      : effectiveSaveArchive
      ? "JJDR 영구 아카이브 보관"
      : "산출물 별도 보관 없음"
  }${branchDeleteSuffix}`;

  return (
    <div className="flex flex-col gap-2.5 text-left">
      {/* 3-Way Segmented Workspace Disposition */}
      <div className="flex flex-col gap-1.5">
        <div
          className="grid grid-cols-3 gap-1 p-1 rounded-xl"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          {CLEANUP_MODE_OPTIONS.map((opt) => {
            const active = cleanupMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={actionsDisabled}
                onClick={() => onCleanupModeChange(opt.id)}
                className="px-2 py-2 rounded-lg text-[11.5px] font-bold cursor-pointer transition-colors disabled:opacity-40"
                style={{
                  background: active ? "var(--accent-soft)" : "transparent",
                  border: `1px solid ${
                    active ? "var(--accent-border)" : "transparent"
                  }`,
                  color: active ? "var(--text-primary)" : "var(--text-muted)",
                }}
              >
                {opt.shortLabel}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] px-0.5" style={{ color: "var(--text-muted)" }}>
          {activeModeOpt.desc}
        </p>
      </div>

      {/* Always-Visible Safety Guard for Dirty Worktree Force-Delete */}
      {cleanupMode === "delete_worktree" && dirtyCount > 0 && (
        <div
          data-flow-cleanup-dirty-guard="true"
          className="rounded-xl px-3 py-2 flex flex-col gap-1"
          style={{
            background: "var(--action-soft)",
            border: "1px solid var(--action-border)",
          }}
        >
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
        </div>
      )}

      {/* Progressive-Disclosure Archive & Bundle Details Strip */}
      <div
        className="rounded-xl px-3.5 py-2.5 flex flex-col gap-2.5"
        style={{
          background: "var(--stage-solid)",
          border: "1px solid var(--divider)",
        }}
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <span
            className="truncate min-w-0"
            style={{ color: "var(--text-secondary)" }}
            title={storageSummaryText}
          >
            보관:{" "}
            <span
              className="font-mono-code font-semibold text-[11px]"
              style={{ color: "var(--text-primary)" }}
            >
              {storageSummaryText}
            </span>
          </span>
          <button
            type="button"
            data-flow-cleanup-details-toggle="true"
            onClick={() => setDetailsOpen((v) => !v)}
            className="inline-flex items-center gap-0.5 text-[11px] font-semibold shrink-0 cursor-pointer hover:underline"
            style={{ color: "var(--accent)" }}
          >
            <span>{detailsOpen ? "세부 닫기" : "세부 설정"}</span>
            {detailsOpen ? (
              <ChevronUp className="w-3 h-3 shrink-0" />
            ) : (
              <ChevronDown className="w-3 h-3 shrink-0" />
            )}
          </button>
        </div>

        {detailsOpen && (
          <div
            className="pt-2.5 flex flex-col gap-3"
            style={{ borderTop: "1px solid var(--divider)" }}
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
                  <p
                    className="text-[11px] mt-0.5"
                    style={{ color: "var(--text-muted)" }}
                  >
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
                    <span
                      className="shrink-0"
                      style={{ color: "var(--text-faint)" }}
                    >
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
                <p
                  className="text-[11px] mt-0.5"
                  style={{ color: "var(--text-muted)" }}
                >
                  {cleanupMode === "delete_worktree"
                    ? "Worktree 삭제 시 %APPDATA%/jjdr/flow-archive/에 자동 백업됩니다."
                    : "Ctrl+K → Flow 아카이브에서 언제든 검색·열람할 수 있습니다."}
                </p>
              </div>
            </label>

            {/* Option 3: Local Branch Deletion */}
            {cleanupMode === "delete_worktree" && branch.trim() && (
              <label
                className="inline-flex items-center gap-1.5 pt-2.5 text-[11px] font-medium cursor-pointer"
                style={{
                  borderTop: "1px solid var(--divider)",
                  color: "var(--text-secondary)",
                }}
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
          </div>
        )}
      </div>
    </div>
  );
});
