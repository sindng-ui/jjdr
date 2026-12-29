import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, FolderOpen, HardDrive } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  inspectPathStorage,
  validateWorktreeRoot,
} from "../../services/tauriWorktreeStorageBridge";
import type {
  VolumeStorageInfo,
  WorktreeRootMode,
  WorktreeRootValidation,
} from "../../types/worktreeStorage";
import {
  formatStorageBytes,
  getDriveMediaBadgeMeta,
  getDriveMediaBadgeStyle,
} from "../../utils/worktreeStorage";

interface ProjectWorktreeRootFieldProps {
  repoPath: string;
  mode: WorktreeRootMode;
  overridePath: string;
  onChangeMode: (mode: WorktreeRootMode) => void;
  onChangeOverridePath: (path: string) => void;
}

const MODE_OPTIONS: ReadonlyArray<{
  id: WorktreeRootMode;
  label: string;
  hint: string;
}> = [
  {
    id: "global",
    label: "전역 설정 따름",
    hint: "Settings에 지정한 Dev Drive / SSD 루트 사용",
  },
  {
    id: "repo_sibling",
    label: "원본 레포 옆 유지",
    hint: "../CommonLib·Directory.Build.props 등 상대경로 의존 프로젝트용",
  },
  {
    id: "custom",
    label: "전용 경로 지정",
    hint: "이 프로젝트 Worktree만 별도 폴더에 생성",
  },
];

export const ProjectWorktreeRootField = React.memo(
  function ProjectWorktreeRootField({
    repoPath,
    mode,
    overridePath,
    onChangeMode,
    onChangeOverridePath,
  }: ProjectWorktreeRootFieldProps) {
    const [repoStorage, setRepoStorage] = useState<VolumeStorageInfo | null>(
      null
    );
    const [validation, setValidation] = useState<WorktreeRootValidation | null>(
      null
    );

    useEffect(() => {
      const trimmed = repoPath.trim();
      if (!trimmed) {
        setRepoStorage(null);
        return;
      }
      let cancelled = false;
      void inspectPathStorage(trimmed)
        .then((info) => {
          if (!cancelled) setRepoStorage(info);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [repoPath]);

    useEffect(() => {
      if (mode !== "custom") {
        setValidation(null);
        return;
      }
      const trimmed = overridePath.trim();
      if (!trimmed) {
        setValidation(null);
        return;
      }
      let cancelled = false;
      const timer = setTimeout(() => {
        void validateWorktreeRoot(trimmed)
          .then((res) => {
            if (!cancelled) setValidation(res);
          })
          .catch(() => {});
      }, 200);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [mode, overridePath]);

    const handleBrowse = useCallback(async () => {
      try {
        const selected = await openDialog({ directory: true, multiple: false });
        if (typeof selected === "string" && selected.trim()) {
          onChangeOverridePath(selected.trim());
        }
      } catch {
        // dialog cancelled
      }
    }, [onChangeOverridePath]);

    const repoBadge = repoStorage
      ? getDriveMediaBadgeMeta(repoStorage.media_kind, repoStorage.filesystem)
      : null;
    const customStorage = validation?.storage ?? null;
    const customBadge = customStorage
      ? getDriveMediaBadgeMeta(
          customStorage.media_kind,
          customStorage.filesystem
        )
      : null;

    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label
            className="flex items-center gap-1.5 font-semibold"
            style={{ color: "var(--text-secondary)" }}
          >
            <HardDrive
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span>Worktree 생성 위치 (예외 설정)</span>
          </label>
          {repoStorage && repoBadge && (
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-bold"
              style={getDriveMediaBadgeStyle(repoBadge.tone)}
              title={`원본 레포 볼륨: ${repoStorage.drive_root} (${repoBadge.label})`}
            >
              레포: {repoStorage.drive_root} {repoBadge.shortLabel}
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                title={opt.hint}
                onClick={() => onChangeMode(opt.id)}
                className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer truncate"
                style={
                  active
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
                {opt.label}
              </button>
            );
          })}
        </div>

        <p
          className="text-[10.5px]"
          style={{ color: "var(--text-faint)" }}
        >
          {MODE_OPTIONS.find((o) => o.id === mode)?.hint}
        </p>

        {mode === "custom" && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={overridePath}
                onChange={(e) => onChangeOverridePath(e.target.value)}
                placeholder="예: V:\wt\my-cpp-project"
                className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-full font-mono-code text-[11px]"
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer shrink-0"
                style={{ color: "var(--accent)" }}
              >
                <FolderOpen className="w-3 h-3" />
                <span>선택</span>
              </button>
            </div>

            {validation && !validation.ok && validation.error && (
              <div
                className="px-2.5 py-1.5 rounded-xl text-[10.5px]"
                style={{
                  background: "var(--action-soft)",
                  border: "1px solid var(--action-border)",
                  color: "var(--action-fg)",
                }}
              >
                {validation.error}
              </div>
            )}

            {customStorage && customBadge && (
              <div className="flex items-center gap-2 text-[10.5px]">
                <span
                  className="px-2 py-0.5 rounded-full font-bold"
                  style={getDriveMediaBadgeStyle(customBadge.tone)}
                >
                  {customBadge.label}
                </span>
                <span style={{ color: "var(--text-muted)" }}>
                  여유 {formatStorageBytes(customStorage.free_bytes)} /{" "}
                  {formatStorageBytes(customStorage.total_bytes)}
                </span>
              </div>
            )}

            {validation && validation.ok && validation.warnings.length > 0 && (
              <div
                className="px-2.5 py-1.5 rounded-xl space-y-0.5 text-[10.5px]"
                style={{
                  background: "var(--warn-soft)",
                  border: "1px solid var(--warn-border)",
                  color: "var(--warn-fg)",
                }}
              >
                {validation.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-1">
                    <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
