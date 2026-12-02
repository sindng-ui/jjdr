import React from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import {
  DEFAULT_AUTO_REREVIEW_PROMPT,
  DEFAULT_AUTO_REVIEW_PROMPT,
  REREVIEW_PROMPT_VARIABLES,
  REVIEW_PROMPT_VARIABLES,
} from "../../../utils/teamSettings";
import type { TeamOrchestrationSettings } from "../../../types/domain";

interface TeamReviewPromptsSectionProps {
  reviewPromptTemplate: string;
  rereviewPromptTemplate: string;
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

function appendVariableToken(current: string, token: string): string {
  if (!current) return token;
  const sep =
    current.endsWith(" ") || current.endsWith("\n") ? "" : " ";
  return `${current}${sep}${token}`;
}

export const TeamReviewPromptsSection = React.memo(
  function TeamReviewPromptsSection({
    reviewPromptTemplate,
    rereviewPromptTemplate,
    onPatchTeam,
  }: TeamReviewPromptsSectionProps) {
    const isRereviewFallback = rereviewPromptTemplate.trim().length === 0;

    return (
      <div
        className="rounded-2xl p-3.5 space-y-4"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        {/* 3-A. First Review Prompt */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="font-bold text-xs"
                  style={{ color: "var(--text-primary)" }}
                >
                  3. Pre-defined 자동 리뷰 프롬프트 (스킬 호출 포함)
                </span>
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--pill-bg)",
                    color: "var(--text-secondary)",
                    border: "1px solid var(--pill-border)",
                  }}
                >
                  1차 리뷰
                </span>
              </div>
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
                onClick={() =>
                  onPatchTeam({
                    review_prompt_template: appendVariableToken(
                      reviewPromptTemplate,
                      v.token
                    ),
                  })
                }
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

        {/* 3-B. Follow-up Re-Review Prompt (2nd+ review by my GitHub ID on same PR) */}
        <div
          className="pt-3.5 space-y-2.5"
          style={{ borderTop: "1px dashed var(--divider)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <RefreshCw
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span
                  className="font-bold text-xs"
                  style={{ color: "var(--text-primary)" }}
                >
                  재-리뷰 전용 프롬프트 (Re-Review)
                </span>
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                    border: "1px solid var(--accent-border)",
                  }}
                >
                  2회차 이상 자동 적용
                </span>
                {isRereviewFallback && (
                  <span
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                    style={{
                      background: "var(--warn-soft)",
                      color: "var(--warn-fg)",
                    }}
                  >
                    비어 있음 · 1차 프롬프트 폴백
                  </span>
                )}
              </div>
              <p
                className="text-[11px] mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                해당 PR 내 내 GitHub ID의 이전 제출 리뷰가 1건 이상(또는 로컬 완료
                이력 존재)이면 2회차 이상 재-리뷰로 판단해 이 프롬프트를 사용합니다.
                비워두면 1차 프롬프트가 사용됩니다.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onPatchTeam({
                  rereview_prompt_template: DEFAULT_AUTO_REREVIEW_PROMPT,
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
            {REREVIEW_PROMPT_VARIABLES.map((v) => {
              const isExtra = "rereviewOnly" in v && v.rereviewOnly;
              return (
                <button
                  key={v.token}
                  type="button"
                  onClick={() =>
                    onPatchTeam({
                      rereview_prompt_template: appendVariableToken(
                        rereviewPromptTemplate,
                        v.token
                      ),
                    })
                  }
                  title={`${v.desc} 삽입`}
                  className="px-2 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer"
                  style={{
                    background: isExtra ? "var(--accent-soft)" : "var(--pill-bg)",
                    color: "var(--accent)",
                    border: `1px solid ${
                      isExtra ? "var(--accent-border)" : "var(--pill-border)"
                    }`,
                  }}
                >
                  {v.token}
                </button>
              );
            })}
          </div>

          <textarea
            rows={5}
            value={rereviewPromptTemplate}
            onChange={(e) =>
              onPatchTeam({ rereview_prompt_template: e.target.value })
            }
            placeholder="비워두면 재-리뷰 시에도 1차 자동 리뷰 프롬프트를 그대로 사용합니다."
            className="jjdr-input w-full px-3 py-2 rounded-xl font-mono-code text-[11px] leading-relaxed resize-y"
          />
        </div>
      </div>
    );
  }
);
