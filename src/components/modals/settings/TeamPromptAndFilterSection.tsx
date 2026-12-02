import React, { useState } from "react";
import { RotateCcw, ShieldAlert } from "lucide-react";
import {
  DEFAULT_AUTO_REVIEW_PROMPT,
  formatCsvTokens,
  parseCsvTokens,
  REVIEW_PROMPT_VARIABLES,
} from "../../../utils/teamSettings";
import type {
  ProjectConfig,
  TeamOrchestrationSettings,
} from "../../../types/domain";

interface TeamPromptAndFilterSectionProps {
  reviewPromptTemplate: string;
  rejectExcludedLabels: string[];
  rejectExcludedBranches: string[];
  rejectAllowedAuthors: string[];
  rejectBlockedAuthors: string[];
  rejectDisabledProjectIds: string[];
  rejectMaxQueueSize: number;
  projects: ProjectConfig[];
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

export const TeamPromptAndFilterSection = React.memo(
  function TeamPromptAndFilterSection({
    reviewPromptTemplate,
    rejectExcludedLabels,
    rejectExcludedBranches,
    rejectAllowedAuthors,
    rejectBlockedAuthors,
    rejectDisabledProjectIds,
    rejectMaxQueueSize,
    projects,
    onPatchTeam,
  }: TeamPromptAndFilterSectionProps) {
    // Local text mirrors for CSV fields so users can type trailing commas smoothly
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

    const toggleDisabledProject = (projectId: string) => {
      const set = new Set(rejectDisabledProjectIds);
      if (set.has(projectId)) set.delete(projectId);
      else set.add(projectId);
      onPatchTeam({ reject_disabled_project_ids: Array.from(set) });
    };

    const appendPromptToken = (token: string) => {
      const sep =
        reviewPromptTemplate.endsWith(" ") ||
        reviewPromptTemplate.endsWith("\n")
          ? ""
          : " ";
      onPatchTeam({
        review_prompt_template: `${reviewPromptTemplate}${sep}${token}`,
      });
    };

    return (
      <>
        {/* Section 3: Pre-defined Review Prompt */}
        <div
          className="rounded-2xl p-3.5 space-y-2.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <span
                className="font-bold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                3. Pre-defined 자동 리뷰 프롬프트 (스킬 호출 포함)
              </span>
              <p
                className="text-[11px] mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                PR 코멘트 등록과 `{"{{review_report_path}}"}` 저장 지침을 포함하면
                완료 후 내장 Markdown 뷰어로 1클릭 열람할 수 있습니다.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onPatchTeam({
                  review_prompt_template: DEFAULT_AUTO_REVIEW_PROMPT,
                })
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <RotateCcw className="w-3 h-3" />
              기본값 복원
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {REVIEW_PROMPT_VARIABLES.map((v) => (
              <button
                key={v.token}
                type="button"
                onClick={() => appendPromptToken(v.token)}
                title={`${v.desc} 삽입`}
                className="px-2 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer"
                style={{
                  background: "var(--pill-bg)",
                  color: "var(--accent)",
                  border: "1px solid var(--pill-border)",
                }}
              >
                {v.token}
              </button>
            ))}
          </div>

          <textarea
            rows={5}
            value={reviewPromptTemplate}
            onChange={(e) =>
              onPatchTeam({ review_prompt_template: e.target.value })
            }
            className="jjdr-input w-full px-3 py-2 rounded-xl font-mono-code text-[11px] leading-relaxed resize-y"
          />
        </div>

        {/* Section 4: Layer-2 Local Reject Rules */}
        <div
          className="rounded-2xl p-3.5 space-y-3"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center gap-1.5">
            <ShieldAlert
              className="w-3.5 h-3.5"
              style={{ color: "var(--warn-fg)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              4. 자동 리뷰 제외 조건 (로컬 필터 정책)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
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
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                제외 브랜치 패턴 (콤마 구분)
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
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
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
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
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
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-[11px]">
              <span style={{ color: "var(--text-secondary)" }}>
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
                className="jjdr-input w-20 px-2.5 py-1 rounded-xl font-mono-code text-xs"
              />
            </label>

            {projects.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  제외 프로젝트:
                </span>
                {projects.map((p) => {
                  const disabled = rejectDisabledProjectIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleDisabledProject(p.id)}
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer"
                      style={{
                        background: disabled
                          ? "var(--action-soft)"
                          : "var(--pill-bg)",
                        color: disabled
                          ? "var(--action-fg)"
                          : "var(--text-secondary)",
                        border: "1px solid var(--pill-border)",
                      }}
                    >
                      {disabled ? `✕ ${p.name}` : p.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </>
    );
  }
);
