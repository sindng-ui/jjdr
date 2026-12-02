import React, { useMemo } from "react";
import { Sparkles, Terminal } from "lucide-react";
import { AGENT_OPTIONS } from "../../../utils/agents";
import { formatAutoReviewCommandPreview } from "../../../utils/teamSettings";
import type {
  ReviewRoundModelRule,
  TeamOrchestrationSettings,
} from "../../../types/domain";
import { TeamRereviewModelTiersSection } from "./TeamRereviewModelTiersSection";

interface TeamWorkerAiSectionProps {
  primaryAgent: string;
  primaryModel: string;
  fallbackAgent: string;
  fallbackModel: string;
  rereviewModelTiers: ReviewRoundModelRule[];
  globalMaxAutoReviewWorkers: number;
  perProjectMaxWorkers: number;
  ackTeardownMode: TeamOrchestrationSettings["ack_teardown_mode"];
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

export const TeamWorkerAiSection = React.memo(function TeamWorkerAiSection({
  primaryAgent,
  primaryModel,
  fallbackAgent,
  fallbackModel,
  rereviewModelTiers,
  globalMaxAutoReviewWorkers,
  perProjectMaxWorkers,
  ackTeardownMode,
  onPatchTeam,
}: TeamWorkerAiSectionProps) {
  const effectiveCmdPreview = useMemo(
    () => formatAutoReviewCommandPreview(primaryAgent, primaryModel),
    [primaryAgent, primaryModel]
  );

  return (
    <div
      className="rounded-2xl p-3.5 space-y-3"
      style={{
        background: "var(--input-bg)",
        border: "1px solid var(--input-border)",
      }}
    >
      <div className="flex items-center gap-1.5">
        <Sparkles
          className="w-3.5 h-3.5"
          style={{ color: "var(--accent)" }}
        />
        <span
          className="font-bold text-xs"
          style={{ color: "var(--text-primary)" }}
        >
          2. 자동 리뷰 일꾼 AI / 한도 초과 Fallback & 동시 상한
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            1순위 리뷰 AI CLI
          </span>
          <select
            value={primaryAgent}
            onChange={(e) => onPatchTeam({ primary_agent: e.target.value })}
            className="jjdr-input w-full px-3 py-1.5 rounded-xl text-xs"
          >
            <option value="">프로젝트 기본 AI 상속</option>
            {AGENT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            1순위 모델명 (선택 · 플래그 없이 모델명만)
          </span>
          <input
            type="text"
            value={primaryModel}
            onChange={(e) => onPatchTeam({ primary_model: e.target.value })}
            placeholder="예: gemini-3.1-pro-preview"
            className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
          />
        </label>

        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            2순위 Fallback AI (429/한도 초과 시 자동 전환)
          </span>
          <select
            value={fallbackAgent}
            onChange={(e) => onPatchTeam({ fallback_agent: e.target.value })}
            className="jjdr-input w-full px-3 py-1.5 rounded-xl text-xs"
          >
            <option value="">사용 안 함 (한도 초과 시 중단)</option>
            {AGENT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            2순위 Fallback 모델명 (선택)
          </span>
          <input
            type="text"
            value={fallbackModel}
            onChange={(e) => onPatchTeam({ fallback_model: e.target.value })}
            placeholder="예: gemini-2.5-pro"
            className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
          />
        </label>
      </div>

      {/* Live Effective CLI Command Preview */}
      <div
        className="rounded-xl px-3 py-2 flex items-center gap-2 text-[11px] font-mono-code overflow-x-auto"
        style={{
          background: "var(--pill-bg)",
          border: "1px solid var(--divider)",
          color: "var(--text-secondary)",
        }}
        title="자동 리뷰 워커 기동 시 실제 전달되는 명령어 및 환경변수"
      >
        <Terminal
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: "var(--accent)" }}
        />
        <span className="truncate">{effectiveCmdPreview}</span>
      </div>

      {/* Round-based Re-Review AI / Model Tiers */}
      <TeamRereviewModelTiersSection
        primaryAgent={primaryAgent}
        primaryModel={primaryModel}
        tiers={rereviewModelTiers}
        onPatchTeam={onPatchTeam}
      />

      <div className="grid grid-cols-3 gap-3 pt-1">
        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            PC 전체 동시 상한 (1~5 · 기본 3)
          </span>
          <input
            type="number"
            min={1}
            max={5}
            value={globalMaxAutoReviewWorkers}
            onChange={(e) =>
              onPatchTeam({
                global_max_auto_review_workers: Number(e.target.value),
              })
            }
            className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
          />
        </label>

        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            프로젝트당 동시 상한 (1~3 · 기본 3)
          </span>
          <input
            type="number"
            min={1}
            max={3}
            value={perProjectMaxWorkers}
            onChange={(e) =>
              onPatchTeam({ per_project_max_workers: Number(e.target.value) })
            }
            className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
          />
        </label>

        <label className="space-y-1">
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            임시 Worktree 자동 삭제 시점
          </span>
          <select
            value={ackTeardownMode}
            onChange={(e) =>
              onPatchTeam({
                ack_teardown_mode:
                  e.target.value === "immediate" ? "immediate" : "on_ack",
              })
            }
            className="jjdr-input w-full px-3 py-1.5 rounded-xl text-xs"
          >
            <option value="on_ack">Zen 도장(Ack) 시 삭제 (추천)</option>
            <option value="immediate">AI 완료 즉시 삭제</option>
          </select>
        </label>
      </div>
    </div>
  );
});
