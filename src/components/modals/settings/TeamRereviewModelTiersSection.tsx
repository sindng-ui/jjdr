import React, { useMemo } from "react";
import { ArrowRight, Layers, Plus, Trash2 } from "lucide-react";
import { AGENT_OPTIONS } from "../../../utils/agents";
import {
  buildReviewRoundTierSummary,
  describeTierRowRange,
  MAX_REREVIEW_MODEL_TIERS,
  MAX_REREVIEW_TIER_ROUND,
  MIN_REREVIEW_TIER_ROUND,
} from "../../../utils/teamSettings";
import type {
  ReviewRoundModelRule,
  TeamOrchestrationSettings,
} from "../../../types/domain";

interface TeamRereviewModelTiersSectionProps {
  primaryAgent: string;
  primaryModel: string;
  tiers: ReviewRoundModelRule[];
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

export const TeamRereviewModelTiersSection = React.memo(
  function TeamRereviewModelTiersSection({
    primaryAgent,
    primaryModel,
    tiers,
    onPatchTeam,
  }: TeamRereviewModelTiersSectionProps) {
    const summarySegments = useMemo(
      () => buildReviewRoundTierSummary(primaryAgent, primaryModel, tiers),
      [primaryAgent, primaryModel, tiers]
    );

    const handleAddTier = () => {
      if (tiers.length >= MAX_REREVIEW_MODEL_TIERS) return;
      const maxExisting = tiers.reduce(
        (acc, t) => Math.max(acc, Math.round(t.min_round || 2)),
        1
      );
      const nextRound = Math.min(
        MAX_REREVIEW_TIER_ROUND,
        Math.max(MIN_REREVIEW_TIER_ROUND, maxExisting + 1)
      );
      onPatchTeam({
        rereview_model_tiers: [
          ...tiers,
          { min_round: nextRound, agent: "", model: "" },
        ],
      });
    };

    const handleUpdateTier = (
      index: number,
      patch: Partial<ReviewRoundModelRule>
    ) => {
      const next = tiers.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item
      );
      onPatchTeam({ rereview_model_tiers: next });
    };

    const handleRemoveTier = (index: number) => {
      onPatchTeam({
        rereview_model_tiers: tiers.filter((_, idx) => idx !== index),
      });
    };

    return (
      <div
        className="pt-3 mt-1 space-y-2.5"
        style={{ borderTop: "1px dashed var(--divider)" }}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <Layers
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="font-bold text-[11.5px]"
                style={{ color: "var(--text-primary)" }}
              >
                재-리뷰 회차별 AI / 모델 지정 (2차, 3차, 4차+ ...)
              </span>
            </div>
            <p
              className="text-[10.5px] mt-0.5"
              style={{ color: "var(--text-muted)" }}
            >
              1차는 위 1순위 모델을 쓰고, 2차 이상 재-리뷰는 구간별로 경량/다른
              모델로 자동 전환할 수 있습니다. (규칙 없음 = 전 회차 1순위 모델)
            </p>
          </div>

          <button
            type="button"
            disabled={tiers.length >= MAX_REREVIEW_MODEL_TIERS}
            onClick={handleAddTier}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer disabled:opacity-40"
            style={{ color: "var(--accent)" }}
          >
            <Plus className="w-3 h-3" />
            구간 추가 ({tiers.length}/{MAX_REREVIEW_MODEL_TIERS})
          </button>
        </div>

        {/* Live Round Routing Timeline */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {summarySegments.map((seg, idx) => (
            <React.Fragment key={`${seg.label}-${idx}`}>
              {idx > 0 && (
                <ArrowRight
                  className="w-3 h-3 shrink-0"
                  style={{ color: "var(--text-faint)" }}
                />
              )}
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-code"
                style={{
                  background: seg.isPrimary
                    ? "var(--pill-bg)"
                    : "var(--accent-soft)",
                  border: `1px solid ${
                    seg.isPrimary
                      ? "var(--pill-border)"
                      : "var(--accent-border)"
                  }`,
                  color: seg.isPrimary
                    ? "var(--text-secondary)"
                    : "var(--accent)",
                }}
              >
                <strong className="font-bold">{seg.label}</strong>
                <span>
                  {seg.agentLabel} · {seg.modelLabel}
                </span>
              </span>
            </React.Fragment>
          ))}
        </div>

        {/* Editable Tier Rows */}
        {tiers.length > 0 && (
          <div className="space-y-2">
            {tiers.map((tier, idx) => {
              const range = describeTierRowRange(tiers, idx);
              return (
                <div
                  key={idx}
                  className="rounded-xl p-2 grid grid-cols-[118px_150px_1fr_auto] items-center gap-2"
                  style={{
                    background: "var(--pill-bg)",
                    border: `1px solid ${
                      range.isDuplicate
                        ? "var(--action-border)"
                        : "var(--divider)"
                    }`,
                  }}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <input
                      type="number"
                      min={MIN_REREVIEW_TIER_ROUND}
                      max={MAX_REREVIEW_TIER_ROUND}
                      value={tier.min_round}
                      onChange={(e) =>
                        handleUpdateTier(idx, {
                          min_round: Number(e.target.value),
                        })
                      }
                      aria-label="시작 회차"
                      className="jjdr-input w-12 px-2 py-1 rounded-lg font-mono-code text-xs text-center shrink-0"
                    />
                    <span
                      className="text-[10px] font-bold truncate"
                      style={{
                        color: range.isDuplicate
                          ? "var(--action-fg)"
                          : "var(--accent)",
                      }}
                      title={
                        range.isDuplicate
                          ? "동일한 시작 회차가 중복되었습니다 (뒤쪽 규칙 우선)"
                          : `적용 구간: ${range.label}`
                      }
                    >
                      {range.isDuplicate ? "회차 중복" : range.label}
                    </span>
                  </div>

                  <select
                    value={tier.agent}
                    onChange={(e) =>
                      handleUpdateTier(idx, { agent: e.target.value })
                    }
                    aria-label="재-리뷰 AI CLI"
                    className="jjdr-input w-full px-2.5 py-1 rounded-lg text-xs"
                  >
                    <option value="">1순위 AI 상속</option>
                    {AGENT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={tier.model}
                    onChange={(e) =>
                      handleUpdateTier(idx, { model: e.target.value })
                    }
                    placeholder="모델명 (예: claude-sonnet-4-5, gemini-2.5-flash)"
                    aria-label="재-리뷰 모델명"
                    className="jjdr-input w-full px-2.5 py-1 rounded-lg font-mono-code text-xs"
                  />

                  <button
                    type="button"
                    onClick={() => handleRemoveTier(idx)}
                    title="이 회차 구간 삭제"
                    className="jjdr-pill p-1.5 rounded-lg cursor-pointer shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);
