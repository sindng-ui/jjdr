import React, { useEffect, useState } from "react";
import { FolderMinus, ShieldAlert } from "lucide-react";
import { formatCsvTokens, parseCsvTokens } from "../../../utils/teamSettings";
import type {
  ProjectConfig,
  TeamOrchestrationSettings,
} from "../../../types/domain";

interface ZenReviewFiltersPanelProps {
  rejectExcludedLabels: string[];
  rejectExcludedBranches: string[];
  rejectAllowedAuthors: string[];
  rejectBlockedAuthors: string[];
  rejectDisabledProjectIds: string[];
  rejectMaxQueueSize: number;
  autoSparseSkipLargeDirs?: boolean;
  worktreeSparseExcludePaths?: string[];
  projects: ProjectConfig[];
  resetNonce: number;
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

export const ZenReviewFiltersPanel = React.memo(function ZenReviewFiltersPanel({
  rejectExcludedLabels,
  rejectExcludedBranches,
  rejectAllowedAuthors,
  rejectBlockedAuthors,
  rejectDisabledProjectIds,
  rejectMaxQueueSize,
  autoSparseSkipLargeDirs = true,
  worktreeSparseExcludePaths = [],
  projects,
  resetNonce,
  onPatchTeam,
}: ZenReviewFiltersPanelProps) {
  const [labelsText, setLabelsText] = useState(() =>
    formatCsvTokens(rejectExcludedLabels)
  );
  const [branchesText, setBranchesText] = useState(() =>
    formatCsvTokens(rejectExcludedBranches)
  );
  const [allowedText, setAllowedText] = useState(() =>
    formatCsvTokens(rejectAllowedAuthors)
  );
  const [blockedText, setBlockedText] = useState(() =>
    formatCsvTokens(rejectBlockedAuthors)
  );
  const [sparseExcludesText, setSparseExcludesText] = useState(() =>
    formatCsvTokens(worktreeSparseExcludePaths)
  );

  // Sync local text mirrors ONLY when the user explicitly hits Reset
  useEffect(() => {
    setLabelsText(formatCsvTokens(rejectExcludedLabels));
    setBranchesText(formatCsvTokens(rejectExcludedBranches));
    setAllowedText(formatCsvTokens(rejectAllowedAuthors));
    setBlockedText(formatCsvTokens(rejectBlockedAuthors));
    setSparseExcludesText(formatCsvTokens(worktreeSparseExcludePaths));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetNonce]);

  const toggleDisabledProject = (projectId: string) => {
    const set = new Set(rejectDisabledProjectIds);
    if (set.has(projectId)) set.delete(projectId);
    else set.add(projectId);
    onPatchTeam({ reject_disabled_project_ids: Array.from(set) });
  };

  return (
    <div className="space-y-5">
      <div
        className="rounded-2xl p-5 space-y-5"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-center gap-2">
          <ShieldAlert
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--warn-fg)" }}
          />
          <div>
            <div
              className="text-sm font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              자동 리뷰 제외 조건 (Layer-2 로컬 필터 정책)
            </div>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
              아래 조건에 해당하는 PR은 내 PC에서 자동 리뷰를 시작하지 않고
              스킵합니다. (스킵 사유는 Diagnostics 탭에 기록됩니다)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              제외 라벨 (콤마 구분)
            </span>
            <input
              type="text"
              value={labelsText}
              onChange={(e) => {
                setLabelsText(e.target.value);
                onPatchTeam({
                  reject_excluded_labels: parseCsvTokens(e.target.value),
                });
              }}
              placeholder="wip, no-ai-review, chore"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              제외 브랜치 패턴 (콤마 구분 · Glob 지원)
            </span>
            <input
              type="text"
              value={branchesText}
              onChange={(e) => {
                setBranchesText(e.target.value);
                onPatchTeam({
                  reject_excluded_branches: parseCsvTokens(e.target.value),
                });
              }}
              placeholder="release/*, dependabot/*"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              허용 작성자 화이트리스트 (비우면 전체 허용)
            </span>
            <input
              type="text"
              value={allowedText}
              onChange={(e) => {
                setAllowedText(e.target.value);
                onPatchTeam({
                  reject_allowed_authors: parseCsvTokens(e.target.value),
                });
              }}
              placeholder="alice, bob (선택)"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              차단 작성자 목록 (콤마 구분)
            </span>
            <input
              type="text"
              value={blockedText}
              onChange={(e) => {
                setBlockedText(e.target.value);
                onPatchTeam({
                  reject_blocked_authors: parseCsvTokens(e.target.value),
                });
              }}
              placeholder="bot-user (선택)"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>
        </div>

        <div
          className="pt-4 grid grid-cols-1 md:grid-cols-[240px_1fr] gap-5 items-start"
          style={{ borderTop: "1px dashed var(--divider)" }}
        >
          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              로컬 대기 큐 상한 (1~20)
            </span>
            <input
              type="number"
              min={1}
              max={20}
              value={rejectMaxQueueSize}
              onChange={(e) =>
                onPatchTeam({ reject_max_queue_size: Number(e.target.value) })
              }
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <div className="space-y-2">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              자동 리뷰 제외 프로젝트 (클릭하여 제외 토글)
            </span>
            {projects.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--text-faint)" }}>
                등록된 로컬 프로젝트가 없습니다.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {projects.map((p) => {
                  const disabled = rejectDisabledProjectIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleDisabledProject(p.id)}
                      className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors"
                      style={{
                        background: disabled
                          ? "var(--action-soft)"
                          : "var(--pill-bg)",
                        color: disabled
                          ? "var(--action-fg)"
                          : "var(--text-secondary)",
                        border: `1px solid ${
                          disabled ? "var(--action-border)" : "var(--pill-border)"
                        }`,
                      }}
                    >
                      {disabled ? `✕ ${p.name} (제외됨)` : p.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Large Repo / Subtree Sparse Checkout Optimization Card */}
      <div
        className="rounded-2xl p-5 space-y-4"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <FolderMinus
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <div>
              <div
                className="text-sm font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                대형 레포 · 서브트리 체크아웃 제외 (Sparse Checkout)
              </div>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-muted)" }}>
                임시 리뷰 워크트리에만 격리 적용되어 메인 프로젝트 폴더에는 영향을
                주지 않습니다. 대용량 서브트리 체크아웃 시간 초과를 방지합니다.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoSparseSkipLargeDirs}
            onClick={() =>
              onPatchTeam({
                auto_sparse_skip_large_dirs: !autoSparseSkipLargeDirs,
              })
            }
            className="shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors"
            style={
              autoSparseSkipLargeDirs
                ? {
                    background: "var(--ready-soft)",
                    border: "1px solid var(--ready-border)",
                    color: "var(--ready-fg)",
                  }
                : {
                    background: "var(--pill-bg)",
                    border: "1px solid var(--pill-border)",
                    color: "var(--text-muted)",
                  }
            }
          >
            {autoSparseSkipLargeDirs
              ? "거대 미변경 폴더 자동 제외 ON (2,500+ 파일)"
              : "거대 미변경 폴더 자동 제외 OFF"}
          </button>
        </div>

        <label className="space-y-1.5 block">
          <span
            className="text-xs font-semibold block"
            style={{ color: "var(--text-secondary)" }}
          >
            항상 제외할 서브트리 / 대용량 폴더 경로 (콤마 구분 · 레포 루트 기준)
          </span>
          <input
            type="text"
            value={sparseExcludesText}
            onChange={(e) => {
              setSparseExcludesText(e.target.value);
              onPatchTeam({
                worktree_sparse_exclude_paths: parseCsvTokens(e.target.value),
              });
            }}
            placeholder="subtrees/big-sdk, third_party/vendor, external/assets"
            className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
          />
          <span
            className="text-[11px] block leading-relaxed"
            style={{ color: "var(--text-faint)" }}>
            서브트리를 포함한 PR에서도 체크아웃에서 제외됩니다. 자동 제외는 PR에서
            수정되지 않은 2,500파일 이상 폴더만 자동으로 건너뜁니다.
          </span>
        </label>
      </div>
    </div>
  );
});
