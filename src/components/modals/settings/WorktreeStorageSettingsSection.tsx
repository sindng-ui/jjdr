import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  HardDrive,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import {
  cleanupWorktreeTrashDirs,
  inspectProjectsStorage,
  validateWorktreeRoot,
} from "../../../services/tauriWorktreeStorageBridge";
import type { AppSettings } from "../../../types/domain";
import type {
  ProjectsStorageSnapshot,
  WorktreeRootValidation,
} from "../../../types/worktreeStorage";
import {
  computeVolumeUsedPercent,
  DEV_DRIVE_CPP_CSHARP_TIPS,
  formatStorageBytes,
  getDriveMediaBadgeMeta,
  getDriveMediaBadgeStyle,
  isLowDiskSpace,
} from "../../../utils/worktreeStorage";

interface WorktreeStorageSettingsSectionProps {
  worktreeRootDir: string;
  applyAutoReview: boolean;
  hddLowIoMode: boolean;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
  showTopDivider?: boolean;
}

export const WorktreeStorageSettingsSection = React.memo(
  function WorktreeStorageSettingsSection({
    worktreeRootDir,
    applyAutoReview,
    hddLowIoMode,
    onChangeDraft,
    showTopDivider = true,
  }: WorktreeStorageSettingsSectionProps) {
    const projects = useAppStore((s) => s.projects);
    const savedRootDir = useAppStore(
      (s) => (s.settings.worktree_root_dir ?? "").trim()
    );
    const showToast = useUiStore((s) => s.showToast);

    const rootDir = worktreeRootDir;
    const trimmedRoot = rootDir.trim();

    const [validation, setValidation] = useState<WorktreeRootValidation | null>(
      null
    );
    const [projSnapshot, setProjSnapshot] =
      useState<ProjectsStorageSnapshot | null>(null);
    const [cleaningTrash, setCleaningTrash] = useState(false);
    const [tipsOpen, setTipsOpen] = useState(false);
    const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

    const mountedRef = useRef(true);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
      };
    }, []);

    const refreshProjectsStorage = useCallback(() => {
      void inspectProjectsStorage()
        .then((snap) => {
          if (mountedRef.current) setProjSnapshot(snap);
        })
        .catch(() => {});
    }, []);

    useEffect(() => {
      refreshProjectsStorage();
    }, [refreshProjectsStorage]);

    useEffect(() => {
      if (!trimmedRoot) {
        setValidation(null);
        return;
      }
      let cancelled = false;
      const timer = setTimeout(() => {
        void validateWorktreeRoot(trimmedRoot)
          .then((res) => {
            if (!cancelled && mountedRef.current) setValidation(res);
          })
          .catch(() => {});
      }, 220);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }, [trimmedRoot]);

    const hddProjects = useMemo(() => {
      if (!projSnapshot) return [];
      return projects
        .filter((p) => projSnapshot.by_project_id[p.id]?.is_hdd)
        .map((p) => ({
          id: p.id,
          name: p.name,
          drive: projSnapshot.by_project_id[p.id]?.drive_root ?? "",
        }));
    }, [projects, projSnapshot]);

    const validationMatchesInput =
      validation !== null && validation.normalized_path.trim() === trimmedRoot;
    const activeStorage = !trimmedRoot
      ? null
      : validationMatchesInput
      ? validation.ok
        ? validation.storage ?? null
        : null
      : trimmedRoot === savedRootDir
      ? projSnapshot?.global_root ?? null
      : null;
    const mediaBadge = activeStorage
      ? getDriveMediaBadgeMeta(activeStorage.media_kind, activeStorage.filesystem)
      : null;
    const usedPercent = computeVolumeUsedPercent(activeStorage);
    const trashCount = activeStorage?.trash_dir_count ?? 0;

    const handleBrowseRoot = useCallback(async () => {
      try {
        const selected = await openDialog({ directory: true, multiple: false });
        if (typeof selected === "string" && selected.trim()) {
          onChangeDraft((prev) => ({
            ...prev,
            worktree_root_dir: selected.trim(),
          }));
        }
      } catch (err) {
        showToast(`폴더 선택 실패: ${String(err)}`, "error");
      }
    }, [onChangeDraft, showToast]);

    const handleResetRoot = useCallback(() => {
      onChangeDraft((prev) => ({ ...prev, worktree_root_dir: null }));
    }, [onChangeDraft]);

    const handleCleanupTrash = useCallback(async () => {
      if (cleaningTrash) return;
      setCleaningTrash(true);
      try {
        const extraRoots =
          trimmedRoot && validationMatchesInput && validation?.ok
            ? [trimmedRoot]
            : undefined;
        const res = await cleanupWorktreeTrashDirs(extraRoots);
        if (res.removed_count > 0) {
          showToast(
            `잔여 임시 폴더 ${res.removed_count}개를 정리했습니다`,
            "success",
            2600
          );
        } else {
          showToast("정리할 잔여 임시 폴더가 없습니다", "info", 2000);
        }
        refreshProjectsStorage();
        if (trimmedRoot) {
          const next = await validateWorktreeRoot(trimmedRoot).catch(
            () => null
          );
          if (next && mountedRef.current) setValidation(next);
        }
      } catch (err) {
        showToast(`임시 폴더 정리 실패: ${String(err)}`, "error");
      } finally {
        if (mountedRef.current) setCleaningTrash(false);
      }
    }, [
      cleaningTrash,
      refreshProjectsStorage,
      showToast,
      trimmedRoot,
      validation,
      validationMatchesInput,
    ]);

    const handleCopyTip = useCallback(async (cmd: string, idx: number) => {
      try {
        await navigator.clipboard.writeText(cmd);
        if (!mountedRef.current) return;
        setCopiedIdx(idx);
        if (copyTimerRef.current !== null) {
          clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) {
            setCopiedIdx((prev) => (prev === idx ? null : prev));
          }
        }, 1500);
      } catch {
        // clipboard unavailable
      }
    }, []);

    return (
      <div
        id="settings-worktree-storage"
        className={showTopDivider ? "pt-4 space-y-3" : "space-y-3"}
        style={
          showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <HardDrive
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              Worktree 저장 경로 (Dev Drive · SSD) & HDD 최적화
            </span>
          </div>
          {rootDir.trim() !== "" && (
            <button
              type="button"
              onClick={handleResetRoot}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
              title="원본 레포 옆 폴더에 생성(기본값)으로 복원"
            >
              <RotateCcw className="w-3 h-3" />
              <span>레포 옆으로 복원</span>
            </button>
          )}
        </div>

        <p
          className="text-[11px] leading-snug"
          style={{ color: "var(--text-muted)" }}
        >
          메인 레포가 HDD(예: D:\)에 있더라도 Worktree만 Dev Drive(V:\wt) 또는
          SSD(C:\wt)에 생성하여 빌드·AI I/O를 가속합니다. (이 PC 전용 설정 · 변경
          후 하단 Save Settings 저장)
        </p>

        {/* HDD auto-detection banner when projects live on HDD and global root is unset */}
        {hddProjects.length > 0 && !rootDir.trim() && (
          <div
            className="rounded-2xl p-3 flex items-start gap-2 text-[11px]"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }}
          >
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <div className="space-y-0.5">
              <div className="font-bold">
                HDD 볼륨 프로젝트 {hddProjects.length}개 감지됨:{" "}
                {hddProjects
                  .map((p) => `${p.name} (${p.drive})`)
                  .slice(0, 4)
                  .join(", ")}
                {hddProjects.length > 4 ? ` 외 ${hddProjects.length - 4}개` : ""}
              </div>
              <div style={{ color: "var(--text-secondary)" }}>
                아래에 Dev Drive(ReFS) 또는 SSD 폴더(예: V:\wt)를 지정하면
                빌드·체크아웃·삭제 속도가 크게 개선됩니다.
              </div>
            </div>
          </div>
        )}

        {/* Global Worktree Root input + Browse */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={rootDir}
            onChange={(e) => {
              const val = e.target.value;
              onChangeDraft((prev) => ({
                ...prev,
                worktree_root_dir: val,
              }));
            }}
            placeholder="비워두면 원본 레포 옆 폴더 생성 (권장: V:\wt 또는 C:\wt)"
            className="jjdr-input flex-1 min-w-0 px-3.5 py-2 rounded-full font-mono-code text-xs"
          />
          <button
            type="button"
            onClick={() => void handleBrowseRoot()}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-semibold cursor-pointer shrink-0"
            style={{ color: "var(--accent)" }}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>폴더 선택</span>
          </button>
        </div>

        {/* Validation Error */}
        {validation && !validation.ok && validation.error && (
          <div
            className="rounded-2xl px-3 py-2 text-[11px] font-medium"
            style={{
              background: "var(--action-soft)",
              border: "1px solid var(--action-border)",
              color: "var(--action-fg)",
            }}
          >
            {validation.error}
          </div>
        )}

        {/* Drive Badge + O(1) Capacity Bar */}
        {activeStorage && mediaBadge && (
          <div
            className="rounded-2xl p-3 space-y-2"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="px-2 py-0.5 rounded-full text-[10.5px] font-bold shrink-0"
                  style={getDriveMediaBadgeStyle(mediaBadge.tone)}
                >
                  {mediaBadge.label}
                </span>
                <span
                  className="font-mono-code text-[11px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {activeStorage.drive_root}
                </span>
                <span
                  className="text-[11px] tabular-nums"
                  style={{
                    color: isLowDiskSpace(activeStorage)
                      ? "var(--warn-fg)"
                      : "var(--text-muted)",
                  }}
                >
                  여유 {formatStorageBytes(activeStorage.free_bytes)} / 전체{" "}
                  {formatStorageBytes(activeStorage.total_bytes)}
                </span>
              </div>

              <button
                type="button"
                disabled={cleaningTrash}
                onClick={() => void handleCleanupTrash()}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  color:
                    trashCount > 0 ? "var(--warn-fg)" : "var(--text-secondary)",
                }}
                title="비정상 종료 등으로 남은 .jjdr-trash-* 폴더를 즉시 정리합니다"
              >
                <Trash2 className="w-3 h-3" />
                <span>
                  {cleaningTrash
                    ? "정리 중..."
                    : trashCount > 0
                    ? `잔여 임시 폴더 정리 (${trashCount})`
                    : "잔여 임시 폴더 정리"}
                </span>
              </button>
            </div>

            {activeStorage.total_bytes > 0 && (
              <div
                className="h-1.5 rounded-full overflow-hidden"
                style={{ background: "var(--divider)" }}
              >
                <div
                  className="h-full rounded-full origin-left"
                  style={{
                    transform: `scaleX(${usedPercent / 100})`,
                    background: isLowDiskSpace(activeStorage)
                      ? "var(--warn-fg)"
                      : activeStorage.is_dev_drive
                      ? "var(--ready-fg)"
                      : "var(--accent)",
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Validation Soft Warnings */}
        {validation && validation.ok && validation.warnings.length > 0 && (
          <div
            className="rounded-2xl p-2.5 space-y-1 text-[11px]"
            style={{
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }}
          >
            {validation.warnings.map((w, i) => (
              <div key={i} className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Toggles */}
        <div
          className="rounded-2xl p-3 space-y-2.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <label
            className="flex items-start justify-between gap-3 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <div className="space-y-0.5">
              <div
                className="text-xs font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                자동 PR 리뷰(-rev-pr) 워크트리에도 동일 루트 적용
              </div>
              <div
                className="text-[10.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                임시 PR 리뷰 워크트리의 체크아웃·삭제 I/O도 HDD 대신 Dev Drive /
                SSD로 분산합니다.
              </div>
            </div>
            <input
              type="checkbox"
              className="mt-1 shrink-0"
              checked={applyAutoReview}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  worktree_root_apply_to_auto_review: e.target.checked,
                }))
              }
            />
          </label>

          <label
            className="flex items-start justify-between gap-3 cursor-pointer pt-2"
            style={{
              color: "var(--text-secondary)",
              borderTop: "1px solid var(--divider)",
            }}
          >
            <div className="space-y-0.5">
              <div
                className="text-xs font-semibold flex items-center gap-1.5 flex-wrap"
                style={{ color: "var(--text-primary)" }}
              >
                <span>HDD 자동 감지 · 저부하 Git 스캔 모드</span>
                {hddProjects.length > 0 && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                    style={getDriveMediaBadgeStyle(hddLowIoMode ? "warn" : "neutral")}
                  >
                    HDD {hddProjects.length}개 {hddLowIoMode ? "직렬화 활성" : "감지됨"}
                  </span>
                )}
              </div>
              <div
                className="text-[10.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                HDD 볼륨으로 감지된 레포/워크트리는 Git 상태 조회를 동시 1개로
                직렬화해 빌드 중 헤드 쓰래싱을 방지합니다. (SSD/Dev Drive는 기존
                4병렬 유지)
              </div>
            </div>
            <input
              type="checkbox"
              className="mt-1 shrink-0"
              checked={hddLowIoMode}
              onChange={(e) =>
                onChangeDraft((prev) => ({
                  ...prev,
                  hdd_low_io_mode: e.target.checked,
                }))
              }
            />
          </label>
        </div>

        {/* Collapsible C++/C# + Dev Drive Quick Tips */}
        <div
          className="rounded-2xl px-3 py-2"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--divider)",
          }}
        >
          <button
            type="button"
            onClick={() => setTipsOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 text-left cursor-pointer text-[11px] font-semibold"
            style={{ color: "var(--text-muted)" }}
          >
            <span className="inline-flex items-center gap-1.5">
              {tipsOpen ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              Dev Drive (ReFS) + C++/C# 성능 권장 팁
            </span>
            <span className="text-[10px]" style={{ color: "var(--text-faint)" }}>
              {tipsOpen ? "접기" : "펼치기"}
            </span>
          </button>

          {tipsOpen && (
            <div className="mt-2.5 space-y-2 pt-2" style={{ borderTop: "1px solid var(--divider)" }}>
              {DEV_DRIVE_CPP_CSHARP_TIPS.map((tip, idx) => (
                <div key={tip.title} className="space-y-1 text-[11px]">
                  <div
                    className="font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {tip.title}
                  </div>
                  <div
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl font-mono-code text-[10.5px]"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span className="truncate">{tip.command}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyTip(tip.command, idx)}
                      className="p-1 rounded hover:bg-black/10 cursor-pointer shrink-0"
                      style={{ color: "var(--accent)" }}
                      title="복사"
                    >
                      {copiedIdx === idx ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                  <div
                    className="text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {tip.desc}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }
);
