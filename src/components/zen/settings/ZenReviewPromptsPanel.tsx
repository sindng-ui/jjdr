import React, { useMemo } from "react";
import { FileText, MessageSquareText, RefreshCw } from "lucide-react";
import {
  COMMENT_FIX_PROMPT_VARIABLES,
  DEFAULT_AUTO_REREVIEW_PROMPT,
  DEFAULT_AUTO_REVIEW_PROMPT,
  DEFAULT_REVIEW_COMMENT_FIX_PROMPT,
  REREVIEW_PROMPT_VARIABLES,
  REVIEW_PROMPT_VARIABLES,
} from "../../../utils/teamSettings";
import type { TeamOrchestrationSettings } from "../../../types/domain";
import { ReviewPromptTemplateCard } from "./ReviewPromptTemplateCard";

interface ZenReviewPromptsPanelProps {
  reviewPromptTemplate: string;
  rereviewPromptTemplate: string;
  commentFixPromptTemplate: string;
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

export const ZenReviewPromptsPanel = React.memo(function ZenReviewPromptsPanel({
  reviewPromptTemplate,
  rereviewPromptTemplate,
  commentFixPromptTemplate,
  onPatchTeam,
}: ZenReviewPromptsPanelProps) {
  const isRereviewFallback = rereviewPromptTemplate.trim().length === 0;
  const isCommentFixFallback = commentFixPromptTemplate.trim().length === 0;

  const rereviewVars = useMemo(
    () =>
      REREVIEW_PROMPT_VARIABLES.map((v) => ({
        token: v.token,
        desc: v.desc,
        highlight: "rereviewOnly" in v && Boolean(v.rereviewOnly),
      })),
    []
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <ReviewPromptTemplateCard
          title="1차 자동 리뷰 프롬프트"
          badge="1차 리뷰 (스킬 호출 포함)"
          Icon={FileText}
          description={
            <>
              PR 코멘트 등록과{" "}
              <code className="font-mono-code">{"{{review_report_path}}"}</code>{" "}
              저장 지침을 포함하면 완료 후 내장 Markdown 뷰어로 1클릭 열람할 수
              있습니다.
            </>
          }
          value={reviewPromptTemplate}
          defaultValue={DEFAULT_AUTO_REVIEW_PROMPT}
          variables={REVIEW_PROMPT_VARIABLES}
          minHeightClass="min-h-[280px]"
          onChange={(next) => onPatchTeam({ review_prompt_template: next })}
        />

        <ReviewPromptTemplateCard
          title="재-리뷰 전용 프롬프트 (Re-Review)"
          badge="2회차 이상 자동 적용"
          badgeAccent
          fallbackBadge={
            isRereviewFallback ? "비어 있음 · 1차 프롬프트 폴백" : undefined
          }
          Icon={RefreshCw}
          description="같은 PR에 내 GitHub ID의 이전 리뷰가 있으면 2회차 이상 재-리뷰로 판단해 이 프롬프트를 사용합니다. 비워두면 1차 프롬프트가 사용됩니다."
          value={rereviewPromptTemplate}
          defaultValue={DEFAULT_AUTO_REREVIEW_PROMPT}
          placeholder="비워두면 재-리뷰 시에도 1차 자동 리뷰 프롬프트를 그대로 사용합니다."
          variables={rereviewVars}
          minHeightClass="min-h-[280px]"
          onChange={(next) => onPatchTeam({ rereview_prompt_template: next })}
        />
      </div>

      <ReviewPromptTemplateCard
        title="AI 코멘트 반영 프롬프트"
        badge="Outgoing PR 코멘트 수정 지시"
        badgeAccent
        fallbackBadge={
          isCommentFixFallback ? "비어 있음 · 기본 문구 폴백" : undefined
        }
        Icon={MessageSquareText}
        description="내 PR에 리뷰 코멘트가 달렸을 때 [AI 코멘트 반영] / [AI에게 수정 지시 전달] 버튼이 자동으로 채워 넣는 기본 프롬프트입니다."
        value={commentFixPromptTemplate}
        defaultValue={DEFAULT_REVIEW_COMMENT_FIX_PROMPT}
        placeholder="비워두면 기본 코멘트 반영 프롬프트가 사용됩니다."
        variables={COMMENT_FIX_PROMPT_VARIABLES}
        minHeightClass="min-h-[140px]"
        onChange={(next) =>
          onPatchTeam({ comment_fix_prompt_template: next })
        }
      />
    </div>
  );
});
