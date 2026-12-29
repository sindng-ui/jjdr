import React from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Settings2 } from "lucide-react";
import type { WorktreeRootMode } from "../../types/worktreeStorage";
import { detectPossiblyMisconfiguredCodeReviewSkill } from "../../utils/flowCodeReviewLoop";
import { ProjectWorktreeRootField } from "./ProjectWorktreeRootField";

interface ProjectAdvancedSectionProps {
  open: boolean;
  onToggle: () => void;
  repoPath: string;
  worktreeRootMode: WorktreeRootMode;
  worktreeRootOverride: string;
  onChangeWorktreeRootMode: (mode: WorktreeRootMode) => void;
  onChangeWorktreeRootOverride: (path: string) => void;
  envOptions: string[];
  selectedEnvFiles: string[];
  onToggleEnvFile: (file: string) => void;
  setupCommand: string;
  setupChoices: string[];
  onChangeSetupCommand: (cmd: string) => void;
  verifyCommand: string;
  verifyChoices: string[];
  onChangeVerifyCommand: (cmd: string) => void;
  buildPolicy: "local" | "ci_only";
  onChangeBuildPolicy: (policy: "local" | "ci_only") => void;
  flowContextDocsText: string;
  onChangeFlowContextDocsText: (val: string) => void;
  flowPlanSkill: string;
  onChangeFlowPlanSkill: (val: string) => void;
  flowReviewSkill: string;
  onChangeFlowReviewSkill: (val: string) => void;
  flowCodeReviewFixSkill: string;
  onChangeFlowCodeReviewFixSkill: (val: string) => void;
  flowPipelineSummary?: string;
  onOpenFlowPipelineConfig?: () => void;
}

export const ProjectAdvancedSection = React.memo(
  function ProjectAdvancedSection({
    open,
    onToggle,
    repoPath,
    worktreeRootMode,
    worktreeRootOverride,
    onChangeWorktreeRootMode,
    onChangeWorktreeRootOverride,
    envOptions,
    selectedEnvFiles,
    onToggleEnvFile,
    setupCommand,
    setupChoices,
    onChangeSetupCommand,
    verifyCommand,
    verifyChoices,
    onChangeVerifyCommand,
    buildPolicy,
    onChangeBuildPolicy,
    flowContextDocsText,
    onChangeFlowContextDocsText,
    flowPlanSkill,
    onChangeFlowPlanSkill,
    flowReviewSkill,
    onChangeFlowReviewSkill,
    flowCodeReviewFixSkill,
    onChangeFlowCodeReviewFixSkill,
    flowPipelineSummary,
    onOpenFlowPipelineConfig,
  }: ProjectAdvancedSectionProps) {
    const codeReviewSkillWarn = detectPossiblyMisconfiguredCodeReviewSkill(
      flowCodeReviewFixSkill
    );
    return (
      <div
        className="pt-3"
        style={{ borderTop: "1px solid var(--divider)" }}
      >
        <button
          type="button"
          onClick={onToggle}
          className="flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
          Advanced Options (Auto-detected bootstrap & verify)
        </button>

        {open && (
          <div className="mt-3 space-y-3 pl-1">
            <ProjectWorktreeRootField
              repoPath={repoPath}
              mode={worktreeRootMode}
              overridePath={worktreeRootOverride}
              onChangeMode={onChangeWorktreeRootMode}
              onChangeOverridePath={onChangeWorktreeRootOverride}
            />

            {envOptions.length > 0 && (
              <div>
                <div
                  className="mb-1.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Copy files into new worktree
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {envOptions.map((f) => {
                    const checked = selectedEnvFiles.includes(f);
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() => onToggleEnvFile(f)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-mono-code text-[11px] cursor-pointer"
                        style={{
                          background: checked
                            ? "var(--ready-soft)"
                            : "var(--input-bg)",
                          border: `1px solid ${
                            checked
                              ? "var(--ready-border)"
                              : "var(--input-border)"
                          }`,
                          color: checked
                            ? "var(--ready-fg)"
                            : "var(--text-muted)",
                        }}
                      >
                        {checked && <Check className="w-3 h-3" />}
                        {f}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label
                className="block mb-1"
                style={{ color: "var(--text-secondary)" }}
              >
                Post-create Setup Command
              </label>
              <select
                value={setupCommand}
                onChange={(e) => onChangeSetupCommand(e.target.value)}
                className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code"
              >
                <option value="">None (fastest)</option>
                {setupChoices.map((cmd) => (
                  <option key={cmd} value={cmd}>
                    {cmd}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                className="block mb-1"
                style={{ color: "var(--text-secondary)" }}
              >
                One-Click Verify Command
              </label>
              <select
                value={verifyCommand}
                onChange={(e) => onChangeVerifyCommand(e.target.value)}
                className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code"
              >
                <option value="">None</option>
                {verifyChoices.map((cmd) => (
                  <option key={cmd} value={cmd}>
                    {cmd}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                className="block mb-1.5"
                style={{ color: "var(--text-secondary)" }}
              >
                Flow 빌드·검증 정책
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeBuildPolicy("local")}
                  className="px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={
                    buildPolicy === "local"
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
                  로컬 검증 (기본)
                </button>
                <button
                  type="button"
                  onClick={() => onChangeBuildPolicy("ci_only")}
                  className="px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
                  style={
                    buildPolicy === "ci_only"
                      ? {
                          background: "var(--warn-soft)",
                          border: "1px solid var(--warn-border)",
                          color: "var(--warn-fg)",
                        }
                      : {
                          background: "var(--input-bg)",
                          border: "1px solid var(--input-border)",
                          color: "var(--text-muted)",
                        }
                  }
                >
                  CI 의존 (로컬 전체 빌드 금지)
                </button>
              </div>
              <p
                className="mt-1 text-[10.5px]"
                style={{ color: "var(--text-faint)" }}
              >
                빌드가 오래 걸리는 대형 레포는 CI 의존을 선택하면 AI가 임의로 전체 빌드를 실행하지 않습니다.
              </p>
            </div>

            <div>
              <label
                className="block mb-1"
                style={{ color: "var(--text-secondary)" }}
              >
                Flow 필독 규칙 문서 (선택, 쉼표 구분)
              </label>
              <input
                type="text"
                value={flowContextDocsText}
                onChange={(e) => onChangeFlowContextDocsText(e.target.value)}
                placeholder="예: important/*.md, CLAUDE.md, AGENTS.md"
                className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code text-[11px]"
              />
            </div>

            {/* Per-project Dynamic Flow Stages & Full Skill Chain Configurator */}
            <div
              className="p-3 rounded-2xl flex items-center justify-between gap-2 flex-wrap"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--divider)",
              }}
            >
              <div className="min-w-0">
                <div
                  className="text-[11px] font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  Flow 커스텀 단계 & 전체 스킬 체인
                </div>
                <div
                  className="text-[10.5px] font-mono-code"
                  style={{ color: "var(--text-muted)" }}
                >
                  {flowPipelineSummary ?? "기본 6단계"}
                </div>
              </div>
              {onOpenFlowPipelineConfig ? (
                <button
                  type="button"
                  onClick={onOpenFlowPipelineConfig}
                  className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
                  style={{
                    background: "var(--accent-soft)",
                    borderColor: "var(--accent-border)",
                    color: "var(--accent)",
                  }}
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>단계 · 스킬 설정</span>
                </button>
              ) : (
                <span
                  className="text-[10.5px]"
                  style={{ color: "var(--text-faint)" }}
                >
                  프로젝트 추가 후 세부 설정 가능
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label
                  className="block mb-1"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Plan 스킬 / 명령 (선택)
                </label>
                <input
                  type="text"
                  value={flowPlanSkill}
                  onChange={(e) => onChangeFlowPlanSkill(e.target.value)}
                  placeholder="예: /plan, 회사 계획 스킬명"
                  className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code text-[11px]"
                />
              </div>
              <div>
                <label
                  className="block mb-1"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Self-Review 스킬 / 명령 (선택)
                </label>
                <input
                  type="text"
                  value={flowReviewSkill}
                  onChange={(e) => onChangeFlowReviewSkill(e.target.value)}
                  placeholder="예: /final-check, 자체 점검 스킬명"
                  className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code text-[11px]"
                />
              </div>
            </div>
            <div>
              <label
                className="block mb-1"
                style={{ color: "var(--text-secondary)" }}
              >
                Code Review 지적사항 수정 스킬 (선택 · 내 PR 리뷰 반영 시 실행)
              </label>
              <input
                type="text"
                value={flowCodeReviewFixSkill}
                onChange={(e) => onChangeFlowCodeReviewFixSkill(e.target.value)}
                placeholder="예: /pr-fix · 내 PR에 달린 리뷰 코멘트 수정 시 실행"
                className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code text-[11px]"
              />
              {codeReviewSkillWarn && (
                <div
                  className="mt-1.5 px-2.5 py-1.5 rounded-xl flex items-start gap-1.5 text-[10.5px] leading-snug"
                  style={{
                    background: "var(--warn-soft)",
                    border: "1px solid var(--warn-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{codeReviewSkillWarn}</span>
                </div>
              )}
            </div>
            <p
              className="-mt-1.5 text-[10.5px]"
              style={{ color: "var(--text-faint)" }}
            >
              비워두어도 레포 내 스킬(.agents/skills, .claude/skills 등)을 존중하며, 이름을 명시하면 해당 스킬을 우선 호출하도록 지시합니다.
            </p>
          </div>
        )}
      </div>
    );
  }
);
