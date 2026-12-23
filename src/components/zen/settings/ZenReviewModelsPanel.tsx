import React, { useMemo } from "react";
import {
  AlertTriangle,
  Cpu,
  Info,
  Shield,
  Sparkles,
  Terminal,
  Zap,
} from "lucide-react";
import { AGENT_OPTIONS } from "../../../utils/agents";
import {
  analyzeModelTierWarnings,
  formatAutoReviewCommandPreview,
  MAX_GLOBAL_AUTO_REVIEW_WORKERS,
  MAX_PER_PROJECT_AUTO_REVIEW_WORKERS,
} from "../../../utils/teamSettings";
import { REVIEW_MODEL_TIER_META } from "../../../utils/teamReviews";
import { TierCliOptionsEditor } from "./TierCliOptionsEditor";
import type {
  ReviewModelTier,
  ReviewModelTierConfig,
  TeamOrchestrationSettings,
} from "../../../types/domain";

interface ZenReviewModelsPanelProps {
  tierHigh: ReviewModelTierConfig;
  tierMedium: ReviewModelTierConfig;
  tierLow: ReviewModelTierConfig;
  globalMaxAutoReviewWorkers: number;
  perProjectMaxWorkers: number;
  ackTeardownMode: TeamOrchestrationSettings["ack_teardown_mode"];
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

const TIER_CARD_SPECS: Array<{
  tier: ReviewModelTier;
  field: "model_tier_high" | "model_tier_medium" | "model_tier_low";
  badge: string;
  placeholder: string;
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}> = [
  {
    tier: "high",
    field: "model_tier_high",
    badge: "고급 · High",
    placeholder: "예: claude-opus-4-5, gemini-3.1-pro-preview",
    Icon: Sparkles,
  },
  {
    tier: "medium",
    field: "model_tier_medium",
    badge: "중급 · Medium (기본)",
    placeholder: "예: claude-sonnet-4-5, gemini-2.5-pro",
    Icon: Zap,
  },
  {
    tier: "low",
    field: "model_tier_low",
    badge: "하급 · Low (자동 Fallback)",
    placeholder: "예: gemini-2.5-flash, claude-haiku-4-5",
    Icon: Shield,
  },
];

export const ZenReviewModelsPanel = React.memo(function ZenReviewModelsPanel({
  tierHigh,
  tierMedium,
  tierLow,
  globalMaxAutoReviewWorkers,
  perProjectMaxWorkers,
  ackTeardownMode,
  onPatchTeam,
}: ZenReviewModelsPanelProps) {
  const tierMap = useMemo(
    () => ({
      high: tierHigh,
      medium: tierMedium,
      low: tierLow,
    }),
    [tierHigh, tierMedium, tierLow]
  );

  const warnings = useMemo(
    () =>
      analyzeModelTierWarnings({
        model_tier_high: tierHigh,
        model_tier_medium: tierMedium,
        model_tier_low: tierLow,
      }),
    [tierHigh, tierMedium, tierLow]
  );

  const updateTier = (
    field: "model_tier_high" | "model_tier_medium" | "model_tier_low",
    current: ReviewModelTierConfig,
    patch: Partial<ReviewModelTierConfig>
  ) => {
    onPatchTeam({
      [field]: { ...current, ...patch },
    });
  };

  return (
    <div className="space-y-5">
      {/* Intro Banner */}
      <div
        className="rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div className="space-y-0.5">
          <div
            className="text-sm font-bold"
            style={{ color: "var(--text-primary)" }}
          >
            3-Tier 자동 리뷰 AI 모델 설정 (고급 / 중급 / 하급 Fallback)
          </div>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            리뷰 요청자가 리뷰어별로 지정한 등급(기본: 중급)에 따라 내 PC의 해당
            티어 모델이 실행됩니다. 고급·중급에서 한도(Quota/429) 초과나 오류가
            발생하면 <strong>하급(Fallback)</strong> 모델로 1회 자동 전환됩니다.
          </p>
        </div>
      </div>

      {/* Model Tier Warnings (Fallback identical / unset guards) */}
      {warnings.length > 0 && (
        <div className="space-y-2">
          {warnings.map((w) => {
            const isWarn = w.severity === "warn";
            return (
              <div
                key={w.id}
                className="rounded-2xl px-4 py-2.5 flex items-start gap-2.5 text-xs"
                style={{
                  background: isWarn ? "var(--warn-soft)" : "var(--pill-bg)",
                  border: `1px solid ${
                    isWarn ? "var(--warn-border)" : "var(--divider)"
                  }`,
                  color: isWarn ? "var(--warn-fg)" : "var(--text-secondary)",
                }}
              >
                {isWarn ? (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="leading-relaxed">{w.message}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* 3-Column Spacious Tier Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        {TIER_CARD_SPECS.map(({ tier, field, badge, placeholder, Icon }) => {
          const cfg = tierMap[tier];
          const meta = REVIEW_MODEL_TIER_META[tier];
          const cmdPreview = formatAutoReviewCommandPreview(
            cfg.agent,
            cfg.model,
            cfg.cli_options
          );
          const hasTierWarn = warnings.some(
            (w) => w.severity === "warn" && w.tier === tier
          );

          return (
            <div
              key={tier}
              className="rounded-2xl p-5 flex flex-col gap-4"
              style={{
                background: "var(--card-bg)",
                border: `1.5px solid ${
                  hasTierWarn ? "var(--warn-border)" : meta.border
                }`,
              }}
            >
              {/* Card Header */}
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <span
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold"
                    style={{
                      background: meta.bg,
                      border: `1px solid ${meta.border}`,
                      color: meta.fg,
                    }}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {badge}
                  </span>
                  <p
                    className="text-xs leading-snug pt-0.5"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {meta.desc}
                  </p>
                </div>
              </div>

              {/* AI CLI Select */}
              <label className="space-y-1.5 block">
                <span
                  className="text-xs font-semibold block"
                  style={{ color: "var(--text-secondary)" }}
                >
                  AI CLI
                </span>
                <select
                  value={cfg.agent}
                  onChange={(e) =>
                    updateTier(field, cfg, {
                      agent: e.target.value,
                      cli_options: null,
                    })
                  }
                  className="jjdr-input w-full px-3.5 py-2.5 rounded-xl text-sm font-medium"
                >
                  <option value="">프로젝트 기본 AI 상속</option>
                  {AGENT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              {/* Model ID Input */}
              <label className="space-y-1.5 block">
                <span
                  className="text-xs font-semibold block"
                  style={{ color: "var(--text-secondary)" }}
                >
                  모델명 (선택 · 플래그 없이 모델명만)
                </span>
                <input
                  type="text"
                  value={cfg.model}
                  onChange={(e) =>
                    updateTier(field, cfg, { model: e.target.value })
                  }
                  placeholder={placeholder}
                  className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
                />
              </label>

              {/* Editable CLI Options List */}
              <TierCliOptionsEditor
                agent={cfg.agent}
                cliOptions={cfg.cli_options}
                onChange={(nextOptions) =>
                  updateTier(field, cfg, { cli_options: nextOptions })
                }
              />

              {/* Live CLI Command Preview */}
              <div
                className="mt-auto rounded-xl px-3 py-2.5 flex items-start gap-2 text-[11px] font-mono-code"
                style={{
                  background: "var(--pill-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-secondary)",
                }}
                title="이 등급 선택 시 워커에 전달되는 실제 CLI 명령어 및 환경변수"
              >
                <Terminal
                  className="w-3.5 h-3.5 shrink-0 mt-0.5"
                  style={{ color: meta.fg }}
                />
                <span className="break-all leading-relaxed">{cmdPreview}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Worker Concurrency & Worktree Cleanup Policy */}
      <div
        className="rounded-2xl p-5 space-y-4"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4" style={{ color: "var(--accent)" }} />
          <span
            className="text-sm font-bold"
            style={{ color: "var(--text-primary)" }}
          >
            워커 동시 실행 상한 & 임시 Worktree 정리 정책
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              PC 전체 동시 상한 (1~{MAX_GLOBAL_AUTO_REVIEW_WORKERS} · 기본 3)
            </span>
            <input
              type="number"
              min={1}
              max={MAX_GLOBAL_AUTO_REVIEW_WORKERS}
              value={globalMaxAutoReviewWorkers}
              onChange={(e) =>
                onPatchTeam({
                  global_max_auto_review_workers: Number(e.target.value),
                })
              }
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              프로젝트당 동시 상한 (1~{MAX_PER_PROJECT_AUTO_REVIEW_WORKERS} · 기본 3)
            </span>
            <input
              type="number"
              min={1}
              max={MAX_PER_PROJECT_AUTO_REVIEW_WORKERS}
              value={perProjectMaxWorkers}
              onChange={(e) =>
                onPatchTeam({ per_project_max_workers: Number(e.target.value) })
              }
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl font-mono-code text-sm"
            />
          </label>

          <label className="space-y-1.5 block">
            <span
              className="text-xs font-semibold block"
              style={{ color: "var(--text-secondary)" }}
            >
              임시 Worktree 자동 삭제 시점
            </span>
            <select
              value={ackTeardownMode}
              onChange={(e) =>
                onPatchTeam({
                  ack_teardown_mode:
                    e.target.value === "immediate"
                      ? "immediate"
                      : e.target.value === "manual"
                      ? "manual"
                      : "on_ack",
                })
              }
              className="jjdr-input w-full px-3.5 py-2.5 rounded-xl text-sm font-medium"
            >
              <option value="on_ack">10분 후 자동 확인·삭제 (추천)</option>
              <option value="immediate">AI 완료 즉시 삭제</option>
              <option value="manual">수동 도장(Ack) 전까지 유지</option>
            </select>
          </label>
        </div>

        {(perProjectMaxWorkers > globalMaxAutoReviewWorkers ||
          globalMaxAutoReviewWorkers >= 4) && (
          <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
            {perProjectMaxWorkers > globalMaxAutoReviewWorkers
              ? `프로젝트당 상한(${perProjectMaxWorkers})이 PC 전체 상한(${globalMaxAutoReviewWorkers})보다 크면 실제 실행은 PC 전체 상한(${globalMaxAutoReviewWorkers}개)에 맞춰 제한됩니다.`
              : "동시 4개 이상 실행 시 6초 순차 런치 · GitHub 폴링 자동 완화(≥120s) · 잔여량 <500 시 1개 자동 축소가 적용됩니다."}
          </p>
        )}
      </div>
    </div>
  );
});
