import React, { useMemo, useState } from "react";
import { AlertTriangle, Cpu, ShieldCheck } from "lucide-react";
import type {
  ReviewModelTier,
  ReviewModelTierConfig,
  TeamOrchestrationSettings,
} from "../../types/domain";
import { useUiStore } from "../../store/useUiStore";
import { setCodexDaybreakAutoContinue } from "../../services/tauriBridge";
import {
  analyzeModelTierWarnings,
  formatAutoReviewCommandPreview,
  MAX_GLOBAL_AUTO_REVIEW_WORKERS,
  MAX_PER_PROJECT_AUTO_REVIEW_WORKERS,
} from "../../utils/teamSettings";
import { TierCliOptionsEditor } from "../zen/settings/TierCliOptionsEditor";

const AGENT_CHOICES = [
  { value: "", label: "기본 CLI (claude / 프로젝트 기본값)" },
  { value: "claude", label: "Claude Code (claude)" },
  { value: "codex", label: "OpenAI Codex CLI (codex)" },
  { value: "gemini", label: "Gemini CLI (gemini)" },
  { value: "agy", label: "Antigravity (agy)" },
];

const TIER_CARDS: Array<{
  tier: ReviewModelTier;
  field: "model_tier_high" | "model_tier_medium" | "model_tier_low";
  title: string;
  badge: string;
  accent: string;
  soft: string;
}> = [
  {
    tier: "high",
    field: "model_tier_high",
    title: "고급 (High)",
    badge: "정밀 리뷰",
    accent: "var(--accent)",
    soft: "var(--accent-soft)",
  },
  {
    tier: "medium",
    field: "model_tier_medium",
    title: "중급 (Medium · 기본)",
    badge: "기본 등급",
    accent: "var(--run-fg)",
    soft: "var(--run-soft)",
  },
  {
    tier: "low",
    field: "model_tier_low",
    title: "하급 (Low · Fallback)",
    badge: "자동 폴백",
    accent: "var(--warn-fg)",
    soft: "var(--warn-soft)",
  },
];

interface ReviewOnlyModelsTabProps {
  team: TeamOrchestrationSettings;
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

/**
 * Compact vertical-stacked 3-Tier AI Models & Workers configuration optimized for
 * 380~700px partial window width.
 */
export const ReviewOnlyModelsTab = React.memo(function ReviewOnlyModelsTab({
  team,
  onPatchTeam,
}: ReviewOnlyModelsTabProps) {
  const codexDaybreakAutoContinue = useUiStore(
    (s) => s.codexDaybreakAutoContinue
  );
  const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
  const [daybreakBusy, setDaybreakBusy] = useState(false);

  const warnings = useMemo(() => analyzeModelTierWarnings(team), [team]);

  const updateTier = (
    field: "model_tier_high" | "model_tier_medium" | "model_tier_low",
    patch: Partial<ReviewModelTierConfig>
  ) => {
    const cur = team[field];
    onPatchTeam({ [field]: { ...cur, ...patch } });
  };

  const handleToggleDaybreak = async () => {
    if (daybreakBusy) return;
    setDaybreakBusy(true);
    try {
      const next = await setCodexDaybreakAutoContinue(
        !codexDaybreakAutoContinue
      );
      setAutoApproveStatus(next);
    } finally {
      setDaybreakBusy(false);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      {warnings.length > 0 && (
        <div
          className="rounded-2xl p-3 space-y-1 text-[11px]"
          style={{
            background: "var(--warn-soft)",
            border: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
          }}
        >
          {warnings.map((w, idx) => (
            <div key={idx} className="flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{w.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* 3-Tier Stacked Vertical Cards */}
      {TIER_CARDS.map(({ field, title, badge, accent, soft }) => {
        const cfg = team[field];
        const preview = formatAutoReviewCommandPreview(
          cfg.agent,
          cfg.model,
          cfg.cli_options
        );
        return (
          <section
            key={field}
            className="rounded-2xl p-3.5 space-y-2.5"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="font-bold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                {title}
              </span>
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                style={{ background: soft, color: accent }}
              >
                {badge}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span
                  className="text-[10.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  AI CLI
                </span>
                <select
                  value={cfg.agent}
                  onChange={(e) =>
                    updateTier(field, {
                      agent: e.target.value,
                      cli_options: null,
                    })
                  }
                  className="jjdr-input w-full px-2.5 py-1.5 rounded-xl text-[11.5px]"
                >
                  {AGENT_CHOICES.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span
                  className="text-[10.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  모델 ID (선택)
                </span>
                <input
                  type="text"
                  value={cfg.model}
                  onChange={(e) => updateTier(field, { model: e.target.value })}
                  placeholder="예: claude-opus-4-6"
                  className="jjdr-input w-full px-2.5 py-1.5 rounded-xl font-mono-code text-[11px]"
                />
              </label>
            </div>

            <TierCliOptionsEditor
              agent={cfg.agent}
              cliOptions={cfg.cli_options}
              onChange={(nextOpts) =>
                updateTier(field, { cli_options: nextOpts })
              }
            />

            <div
              className="rounded-xl px-2.5 py-1.5 font-mono-code text-[10px] truncate"
              style={{
                background: "var(--card-bg)",
                color: "var(--text-faint)",
              }}
              title={preview}
            >
              $ {preview}
            </div>
          </section>
        );
      })}

      {/* Concurrency & Cleanup Policy */}
      <section
        className="rounded-2xl p-3.5 space-y-2.5"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div
          className="font-bold text-xs inline-flex items-center gap-1.5"
          style={{ color: "var(--text-primary)" }}
        >
          <Cpu className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          동시 실행 상한 & 정리 정책
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span
              className="text-[10.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              글로벌 동시 워커 (1~{MAX_GLOBAL_AUTO_REVIEW_WORKERS})
            </span>
            <input
              type="number"
              min={1}
              max={MAX_GLOBAL_AUTO_REVIEW_WORKERS}
              value={team.global_max_auto_review_workers}
              onChange={(e) =>
                onPatchTeam({
                  global_max_auto_review_workers: Number(e.target.value),
                })
              }
              className="jjdr-input w-full px-2.5 py-1.5 rounded-xl font-mono-code text-xs"
            />
          </label>
          <label className="space-y-1">
            <span
              className="text-[10.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              레포별 동시 워커 (1~{MAX_PER_PROJECT_AUTO_REVIEW_WORKERS})
            </span>
            <input
              type="number"
              min={1}
              max={MAX_PER_PROJECT_AUTO_REVIEW_WORKERS}
              value={team.per_project_max_workers}
              onChange={(e) =>
                onPatchTeam({ per_project_max_workers: Number(e.target.value) })
              }
              className="jjdr-input w-full px-2.5 py-1.5 rounded-xl font-mono-code text-xs"
            />
          </label>
        </div>

        {(team.per_project_max_workers > team.global_max_auto_review_workers ||
          team.global_max_auto_review_workers >= 4) && (
          <p className="text-[10px] leading-snug" style={{ color: "var(--text-muted)" }}>
            {team.per_project_max_workers > team.global_max_auto_review_workers
              ? `레포별 상한이 글로벌 상한(${team.global_max_auto_review_workers})을 초과하면 글로벌 상한이 우선 적용됩니다.`
              : "4개 이상 동시 실행 시 6초 순차 런치 · 폴링 ≥120s 자동 완화가 적용됩니다."}
          </p>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          <span
            className="text-[11px]"
            style={{ color: "var(--text-secondary)" }}
          >
            임시 워크트리 정리 시점
          </span>
          <select
            value={team.ack_teardown_mode}
            onChange={(e) =>
              onPatchTeam({ ack_teardown_mode: e.target.value })
            }
            className="jjdr-input px-2.5 py-1 rounded-xl text-[11px]"
          >
            <option value="on_ack">10분 후 자동 확인·정리 (추천)</option>
            <option value="immediate">GH 코멘트 확인 즉시 정리</option>
            <option value="manual">수동 확인(Ack) 전까지 유지</option>
          </select>
        </div>

        <div
          className="flex items-center justify-between gap-2 pt-2"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <div className="min-w-0">
            <div
              className="text-[11px] font-semibold inline-flex items-center gap-1"
              style={{ color: "var(--text-primary)" }}
            >
              <ShieldCheck className="w-3.5 h-3.5" style={{ color: "var(--warn-fg)" }} />
              Codex 보안 필터(Daybreak) 자동 계속
            </div>
            <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
              세션당 최대 2회 안전 자동 계속
            </div>
          </div>
          <button
            type="button"
            disabled={daybreakBusy}
            onClick={() => void handleToggleDaybreak()}
            className="px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer shrink-0"
            style={{
              background: codexDaybreakAutoContinue
                ? "var(--warn-soft)"
                : "var(--pill-bg)",
              color: codexDaybreakAutoContinue
                ? "var(--warn-fg)"
                : "var(--text-muted)",
              border: "1px solid var(--pill-border)",
            }}
          >
            {codexDaybreakAutoContinue ? "ON" : "OFF"}
          </button>
        </div>
      </section>
    </div>
  );
});
