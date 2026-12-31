import React, { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  GitCompareArrows,
  RefreshCw,
} from "lucide-react";
import type {
  FlowBuildFileStat,
  FlowBuildFileStatus,
  FlowBuildSummary,
} from "../../types/flow";

const DEFAULT_VISIBLE_FILES = 6;

const STATUS_STYLE: Record<
  FlowBuildFileStatus,
  { tag: string; fg: string; bg: string }
> = {
  added: { tag: "A", fg: "var(--ready-fg)", bg: "var(--ready-soft)" },
  modified: { tag: "M", fg: "var(--accent)", bg: "var(--accent-soft)" },
  deleted: { tag: "D", fg: "var(--warn-fg)", bg: "var(--warn-soft)" },
  renamed: { tag: "R", fg: "var(--accent)", bg: "var(--accent-soft)" },
  untracked: { tag: "?", fg: "var(--ready-fg)", bg: "var(--ready-soft)" },
};

interface FlowBuildArtifactCardProps {
  summary: FlowBuildSummary | null;
  loading: boolean;
  fallbackDirtyCount?: number;
  fallbackAddedLines?: number;
  fallbackDeletedLines?: number;
  onRefresh: () => void;
  onOpenFullDiff: () => void;
  onOpenFile: (file: FlowBuildFileStat) => void;
}

interface BuildArtifactFileRowProps {
  file: FlowBuildFileStat;
  onOpenFile: (file: FlowBuildFileStat) => void;
}

const BuildArtifactFileRow = React.memo(function BuildArtifactFileRow({
  file,
  onOpenFile,
}: BuildArtifactFileRowProps) {
  const st = STATUS_STYLE[file.status] ?? STATUS_STYLE.modified;
  const handleClick = useCallback(() => onOpenFile(file), [onOpenFile, file]);
  return (
    <button
      type="button"
      onClick={handleClick}
      className="w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left cursor-pointer transition-colors hover:brightness-110"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--divider)",
      }}
      title={
        file.status === "deleted"
          ? `${file.path} (삭제됨 — 전체 Diff 열기)`
          : `${file.path} 클릭하여 좌측 코드 뷰어로 열기`
      }
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="font-mono-code text-[9.5px] font-bold w-4 h-4 rounded flex items-center justify-center shrink-0"
          style={{ background: st.bg, color: st.fg }}
        >
          {st.tag}
        </span>
        <span
          className="font-mono-code text-[11px] truncate"
          style={{
            color: "var(--text-primary)",
            textDecoration: file.status === "deleted" ? "line-through" : undefined,
          }}
        >
          {file.path}
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <span className="font-mono-code text-[10.5px] tabular-nums inline-flex items-center gap-1">
          {file.is_binary ? (
            <span style={{ color: "var(--text-faint)" }}>bin</span>
          ) : (
            <>
              {file.added_lines > 0 && (
                <span style={{ color: "var(--ready-fg)" }}>+{file.added_lines}</span>
              )}
              {file.deleted_lines > 0 && (
                <span style={{ color: "var(--warn-fg)" }}>-{file.deleted_lines}</span>
              )}
              {file.added_lines === 0 && file.deleted_lines === 0 && (
                <span style={{ color: "var(--text-faint)" }}>0</span>
              )}
            </>
          )}
        </span>
        {!file.is_binary && (file.added_lines > 0 || file.deleted_lines > 0) && (() => {
          const total = file.added_lines + file.deleted_lines;
          const addPct = Math.round((file.added_lines / total) * 100);
          return (
            <span
              className="w-9 h-[3px] rounded-full overflow-hidden flex shrink-0"
              style={{ background: "var(--divider)" }}
              aria-hidden="true"
            >
              {addPct > 0 && (
                <span
                  style={{ width: `${addPct}%`, background: "var(--ready-fg)" }}
                />
              )}
              {addPct < 100 && (
                <span
                  style={{
                    width: `${100 - addPct}%`,
                    background: "var(--warn-fg)",
                  }}
                />
              )}
            </span>
          );
        })()}
      </div>
    </button>
  );
});

/**
 * Compact, luxury-minimal Build stage artifact card showing modified file count,
 * `+added / -deleted` totals, commit/uncommitted badges, and clickable file list
 * (default 6 rows, expandable). Zero-Blur, O(1) render cost.
 */
export const FlowBuildArtifactCard = React.memo(function FlowBuildArtifactCard({
  summary,
  loading,
  fallbackDirtyCount = 0,
  fallbackAddedLines = 0,
  fallbackDeletedLines = 0,
  onRefresh,
  onOpenFullDiff,
  onOpenFile,
}: FlowBuildArtifactCardProps) {
  const [expanded, setExpanded] = useState(false);

  const totalFiles = summary ? summary.total_files : fallbackDirtyCount;
  const totalAdded = summary ? summary.total_added : fallbackAddedLines;
  const totalDeleted = summary ? summary.total_deleted : fallbackDeletedLines;
  const commitCount = summary?.commit_count ?? 0;
  const dirtyCount = summary ? summary.dirty_count : fallbackDirtyCount;
  const files = summary?.files ?? [];
  const hasMore = files.length > DEFAULT_VISIBLE_FILES;
  const visibleFiles = expanded ? files : files.slice(0, DEFAULT_VISIBLE_FILES);

  useEffect(() => {
    if (files.length <= DEFAULT_VISIBLE_FILES) {
      setExpanded(false);
    }
  }, [files.length]);

  const handleToggleExpanded = useCallback(() => {
    setExpanded((v) => !v);
  }, []);

  return (
    <div
      className="rounded-2xl p-3.5 flex flex-col gap-2.5 text-left"
      style={{
        background: "var(--stage-solid)",
        border: "1px solid var(--divider)",
      }}
    >
      {/* Header Summary Bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span
            className="font-mono-code text-[10px] font-bold tracking-[0.12em] uppercase inline-flex items-center gap-1.5"
            style={{ color: "var(--text-secondary)" }}
          >
            <FileCode2 className="w-3 h-3 shrink-0" style={{ color: "var(--accent)" }} />
            <span>구현 산출물</span>
          </span>
          <span
            className="font-mono-code text-[11px] font-bold tabular-nums"
            style={{ color: "var(--text-primary)" }}
          >
            {loading && !summary ? "집계 중…" : `${totalFiles}개 파일`}
          </span>
          {(totalAdded > 0 || totalDeleted > 0) && (
            <span className="font-mono-code text-[11px] font-semibold tabular-nums inline-flex items-center gap-1">
              <span style={{ color: "var(--ready-fg)" }}>+{totalAdded}</span>
              <span style={{ color: "var(--text-faint)" }}>/</span>
              <span style={{ color: "var(--warn-fg)" }}>-{totalDeleted}</span>
            </span>
          )}
          {commitCount > 0 && (
            <span
              className="font-mono-code text-[10px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
              title={
                summary?.base_branch
                  ? `${summary.base_branch} 대비 커밋 ${commitCount}건`
                  : `커밋 ${commitCount}건`
              }
            >
              커밋 {commitCount}
            </span>
          )}
          {dirtyCount > 0 && (
            <span
              className="font-mono-code text-[10px] font-semibold px-1.5 py-0.5 rounded-md tabular-nums"
              style={{
                background: "var(--action-soft)",
                color: "var(--action-fg)",
              }}
            >
              미커밋 {dirtyCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {totalFiles > 0 && (
            <button
              type="button"
              onClick={onOpenFullDiff}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
              title="워크트리 전체 Diff 보기"
            >
              <GitCompareArrows className="w-3 h-3" />
              <span>전체 Diff</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="jjdr-pill p-1 rounded-full cursor-pointer disabled:opacity-40"
            style={{ color: "var(--text-muted)" }}
            title="구현 산출물 새로고침"
            aria-label="구현 산출물 새로고침"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* File List */}
      {totalFiles === 0 && !loading ? (
        <p className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
          감지된 코드 변경이 없습니다. 우측 터미널에서 작업을 진행한 뒤 새로고침하세요.
        </p>
      ) : visibleFiles.length > 0 ? (
        <div className="flex flex-col gap-1">
          {visibleFiles.map((file) => (
            <BuildArtifactFileRow
              key={file.path}
              file={file}
              onOpenFile={onOpenFile}
            />
          ))}

          {(hasMore || summary?.truncated) && (
            <div className="flex items-center justify-between pt-0.5">
              {hasMore ? (
                <button
                  type="button"
                  onClick={handleToggleExpanded}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  {expanded ? (
                    <>
                      <ChevronUp className="w-3 h-3" />
                      <span>접기</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3 h-3" />
                      <span>+{files.length - DEFAULT_VISIBLE_FILES}개 파일 더 보기</span>
                    </>
                  )}
                </button>
              ) : (
                <span />
              )}
              {summary?.truncated && (
                <span
                  className="font-mono-code text-[10px]"
                  style={{ color: "var(--text-faint)" }}
                >
                  총 {summary.total_files}개 중 상위 {files.length}개 표시
                </span>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
});
