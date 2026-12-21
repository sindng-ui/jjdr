import React, { useMemo } from "react";
import { ArrowRight, SlidersHorizontal } from "lucide-react";
import {
  analyzeModelTierWarnings,
  formatTierSummaryLabel,
} from "../../../utils/teamSettings";
import { REVIEW_MODEL_TIER_META } from "../../../utils/teamReviews";
import type { TeamOrchestrationSettings } from "../../../types/domain";

interface TeamReviewSettingsBridgeCardProps {
  team: TeamOrchestrationSettings;
  savedTeamEnabled: boolean;
  onOpenZenReviewSettings: () => void;
}

export const TeamReviewSettingsBridgeCard = React.memo(
  function TeamReviewSettingsBridgeCard({
    team,
    savedTeamEnabled,
    onOpenZenReviewSettings,
  }: TeamReviewSettingsBridgeCardProps) {
    const hasTierWarning = useMemo(
      () => analyzeModelTierWarnings(team).some((w) => w.severity === "warn"),
      [team]
    );

    return (
      <div
        className="rounded-2xl p-4 space-y-3"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <div>
              <div className="flex items-center gap-2">
                <span
                  className="text-xs font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  세부 리뷰 설정은 Zen → Reviews에서 넓은 화면으로 관리합니다
                </span>
                {hasTierWarning && (
                  <span
                    className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                    style={{
                      background: "var(--warn-soft)",
                      color: "var(--warn-fg)",
                    }}
                  >
                    Fallback 확인 필요
                  </span>
                )}
              </div>
              <p
                className="text-[11px] mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                AI 3-Tier 모델(고급/중급/하급 Fallback), 1차·재-리뷰 프롬프트,
                로컬 제외 필터, 진단 로그를 풀-폭 워크스페이스에서 바로 편집할 수
                있습니다.
              </p>
            </div>
          </div>

          {savedTeamEnabled && (
            <button
              type="button"
              onClick={onOpenZenReviewSettings}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
            >
              <span>Zen → Reviews 세부 설정 열기</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
          {(
            [
              ["high", team.model_tier_high],
              ["medium", team.model_tier_medium],
              ["low", team.model_tier_low],
            ] as const
          ).map(([tier, cfg]) => {
            const meta = REVIEW_MODEL_TIER_META[tier];
            return (
              <div
                key={tier}
                className="rounded-xl px-3 py-2 flex flex-col gap-1"
                style={{
                  background: "var(--pill-bg)",
                  border: "1px solid var(--divider)",
                }}
              >
                <span
                  className="text-[10px] font-bold"
                  style={{ color: meta.fg }}
                >
                  {meta.label} ({meta.enLabel}
                  {tier === "low"
                    ? " · Fallback"
                    : tier === "medium"
                    ? " · 기본"
                    : ""}
                  )
                </span>
                <span
                  className="text-[11px] font-mono-code truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {formatTierSummaryLabel(cfg)}
                </span>
              </div>
            );
          })}
        </div>

        <div
          className="text-[11px] font-mono-code"
          style={{ color: "var(--text-faint)" }}
        >
          동시 상한: PC {team.global_max_auto_review_workers} / 프로젝트{" "}
          {team.per_project_max_workers} · Worktree 정리:{" "}
          {team.ack_teardown_mode === "immediate"
            ? "완료 즉시"
            : team.ack_teardown_mode === "manual"
            ? "수동 Ack 시"
            : "10분 후 자동 확인"}
        </div>
      </div>
    );
  }
);
