import React from "react";
import { FileText, RefreshCw, RotateCcw } from "lucide-react";
import {
  DEFAULT_AUTO_REREVIEW_PROMPT,
  DEFAULT_AUTO_REVIEW_PROMPT,
  REREVIEW_PROMPT_VARIABLES,
  REVIEW_PROMPT_VARIABLES,
} from "../../../utils/teamSettings";
import type { TeamOrchestrationSettings } from "../../../types/domain";

interface ZenReviewPromptsPanelProps {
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

export const ZenReviewPromptsPanel = React.memo(function ZenReviewPromptsPanel({
  reviewPromptTemplate,
  rereviewPromptTemplate,
  onPatchTeam,
}: ZenReviewPromptsPanelProps) {
  const isRereviewFallback = rereviewPromptTemplate.trim().length === 0;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 h-full min-h-[460px]">
      {/* Left: First Review Prompt */}
      <div
        className="rounded-2xl p-5 flex flex-col gap-3 min-h-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-start justify-between gap-2 shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <FileText
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="text-sm font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                1차 자동 리뷰 프롬프트
              </span>
              <span
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                style={{
                  background: "var(--pill-bg)",
                  color: "var(--text-secondary)",
                  border: "1px solid var(--pill-border)",
                }}
              >
                1차 리뷰 (스킬 호출 포함)
              </span>
            </div>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              PR 코멘트 등록과{" "}
              <code className="font-mono-code">{"{{review_report_path}}"}</code>{" "}
              저장 지침을 포함하면 완료 후 내장 Markdown 뷰어로 1클릭 열람할 수
              있습니다.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onPatchTeam({
                review_prompt_template: DEFAULT_AUTO_REVIEW_PROMPT,
              })
            }
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            기본값 복원
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 shrink-0">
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
              className="px-2.5 py-1 rounded-full text-[11px] font-mono-code cursor-pointer hover:opacity-85"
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
          value={reviewPromptTemplate}
          onChange={(e) =>
            onPatchTeam({ review_prompt_template: e.target.value })
          }
          className="jjdr-input w-full flex-1 min-h-[320px] px-4 py-3 rounded-xl font-mono-code text-xs leading-relaxed resize-y"
        />
      </div>

      {/* Right: Re-Review Prompt (2nd+ review by my GitHub ID on same PR) */}
      <div
        className="rounded-2xl p-5 flex flex-col gap-3 min-h-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-start justify-between gap-2 shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <RefreshCw
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="text-sm font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                재-리뷰 전용 프롬프트 (Re-Review)
              </span>
              <span
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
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
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--warn-soft)",
                    color: "var(--warn-fg)",
                  }}
                >
                  비어 있음 · 1차 프롬프트 폴백
                </span>
              )}
            </div>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              같은 PR에 내 GitHub ID의 이전 리뷰가 있으면 2회차 이상 재-리뷰로
              판단해 이 프롬프트를 사용합니다. 비워두면 1차 프롬프트가
              사용됩니다.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onPatchTeam({
                rereview_prompt_template: DEFAULT_AUTO_REREVIEW_PROMPT,
              })
            }
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            기본값 복원
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 shrink-0">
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
                className="px-2.5 py-1 rounded-full text-[11px] font-mono-code cursor-pointer hover:opacity-85"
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
          value={rereviewPromptTemplate}
          onChange={(e) =>
            onPatchTeam({ rereview_prompt_template: e.target.value })
          }
          placeholder="비워두면 재-리뷰 시에도 1차 자동 리뷰 프롬프트를 그대로 사용합니다."
          className="jjdr-input w-full flex-1 min-h-[320px] px-4 py-3 rounded-xl font-mono-code text-xs leading-relaxed resize-y"
        />
      </div>
    </div>
  );
});
