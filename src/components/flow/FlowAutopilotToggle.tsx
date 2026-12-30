import React, { useEffect, useMemo, useState } from "react";
import { Check, Pause, Zap } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { flowResolveProjectRepoUrl } from "../../services/tauriFlowBridge";
import {
  extractRepoUrlFromPrUrl,
  readFavoriteReviewers,
} from "../../utils/teamReviews";
import { selectAutopilotFavoriteReviewers } from "../../utils/flowAutopilot";
import type { FlowAutopilotStatus } from "../../types/flow";

interface FlowAutopilotToggleProps {
  variant: "card" | "pill";
  enabled: boolean;
  status?: FlowAutopilotStatus;
  projectId: string;
  prUrl?: string | null;
  disabled?: boolean;
  onToggle: (next: boolean) => void;
}

/**
 * Per-Flow Autopilot ON/OFF control (Default OFF).
 * - `card`: used in `FlowPlanGoalCard` and `FlowPromoteModal` with preflight favorite-reviewer preview.
 * - `pill`: compact toggle pill in `FlowStepperHeader` for mid-flow control.
 * Zero-Blur, O(1) primitive Zustand selectors, `React.memo`.
 */
export const FlowAutopilotToggle = React.memo(function FlowAutopilotToggle({
  variant,
  enabled,
  status = "off",
  projectId,
  prUrl,
  disabled = false,
  onToggle,
}: FlowAutopilotToggleProps) {
  const teamEnabled = useAppStore((s) =>
    variant === "card" && enabled ? s.settings.team?.enabled ?? false : false
  );
  const trackOutgoing = useAppStore((s) =>
    variant === "card" && enabled ? s.settings.team?.track_outgoing_prs !== false : true
  );
  const myGithubId = useAppStore((s) =>
    variant === "card" && enabled
      ? s.settings.team?.github_id_override?.trim() ||
        s.teamSnapshot?.github_id?.trim() ||
        null
      : null
  );
  const storeRepoUrl = useAppStore((s) => {
    if (variant !== "card" || !enabled) return "";
    const fromPr = extractRepoUrlFromPrUrl(prUrl);
    if (fromPr) return fromPr;
    for (const pr of s.myOpenPrs) {
      if (pr.project_ids.includes(projectId) && pr.repo_url) {
        return pr.repo_url;
      }
    }
    return "";
  });

  const [resolvedRepo, setResolvedRepo] = useState<{
    projectId: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    if (variant !== "card" || !enabled) return;
    if (storeRepoUrl) {
      setResolvedRepo({ projectId, url: storeRepoUrl });
      return;
    }
    let cancelled = false;
    void flowResolveProjectRepoUrl(projectId).then((url) => {
      if (!cancelled) {
        setResolvedRepo({ projectId, url: url || "" });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [variant, enabled, storeRepoUrl, projectId]);

  const effectiveRepoUrl =
    storeRepoUrl || (resolvedRepo?.projectId === projectId ? resolvedRepo.url : "");
  const reviewerPreview = useMemo(() => {
    if (variant !== "card" || !enabled) return null;
    if (!teamEnabled || !trackOutgoing) {
      return {
        tone: "warn" as const,
        text: !teamEnabled
          ? "Team Reviews가 꺼져 있어 PR 생성 후 리뷰 요청에서 일시정지됩니다."
          : "수신 전용 모드여서 PR 생성 후 리뷰 요청에서 일시정지됩니다.",
      };
    }
    if (!effectiveRepoUrl) {
      return {
        tone: "muted" as const,
        text: "PR 생성 후 즐겨찾기 리뷰어 2명(고급 1 · 중급 1)에게 자동 요청됩니다.",
      };
    }
    const favs = readFavoriteReviewers(effectiveRepoUrl);
    const picked = selectAutopilotFavoriteReviewers({
      favoriteHandles: favs,
      myGithubId,
    });
    if (picked.reviewerIds.length === 0) {
      return {
        tone: "warn" as const,
        text: "이 레포에 즐겨찾기 리뷰어가 없어 PR 생성 후 수동 지정이 필요합니다.",
      };
    }
    if (picked.reviewerIds.length === 1) {
      return {
        tone: "accent" as const,
        text: `리뷰 자동 지정: @${picked.reviewerIds[0]} (고급) · 즐겨찾기 1명만 등록됨`,
      };
    }
    return {
      tone: "ready" as const,
      text: `리뷰 자동 지정: @${picked.reviewerIds[0]} (고급) · @${picked.reviewerIds[1]} (중급)`,
    };
  }, [variant, enabled, teamEnabled, trackOutgoing, effectiveRepoUrl, myGithubId]);

  if (variant === "pill") {
    const isRunning = enabled && status === "running";
    const isPaused = enabled && status === "paused";
    const isCompleted = enabled && status === "completed";
    const style: React.CSSProperties = isRunning
      ? {
          background: "var(--run-soft)",
          border: "1px solid var(--run-border)",
          color: "var(--run-fg)",
        }
      : isPaused
      ? {
          background: "var(--action-soft)",
          border: "1px solid var(--action-border)",
          color: "var(--action-fg)",
        }
      : isCompleted
      ? {
          background: "var(--ready-soft)",
          border: "1px solid var(--ready-border)",
          color: "var(--ready-fg)",
        }
      : {
          color: "var(--text-muted)",
        };

    const label = isRunning
      ? "자동 ON"
      : isPaused
      ? "자동 정지"
      : isCompleted
      ? "자동 완료"
      : "자동";

    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onToggle(!enabled)}
        style={style}
        title={
          enabled
            ? "Flow 자동 진행(Autopilot) 끄기 — 계획→구현→자체리뷰/수정→PR→리뷰 요청 자동 실행 중"
            : "Flow 자동 진행(Autopilot) 켜기 — 결정이 필요할 때만 멈추고 PR 리뷰 요청까지 자동 진행"
        }
        className="jjdr-pill inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-bold cursor-pointer disabled:opacity-40"
      >
        {isPaused ? (
          <Pause className="w-3 h-3 shrink-0" />
        ) : isCompleted ? (
          <Check className="w-3 h-3 shrink-0" />
        ) : (
          <Zap className="w-3 h-3 shrink-0" />
        )}
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div
      className="rounded-2xl p-3 flex flex-col gap-2"
      style={{
        background: enabled ? "var(--run-soft)" : "var(--input-bg)",
        border: `1px solid ${enabled ? "var(--run-border)" : "var(--divider)"}`,
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <Zap
            className="w-3.5 h-3.5 shrink-0 mt-0.5"
            style={{ color: enabled ? "var(--run-fg)" : "var(--text-muted)" }}
          />
          <div className="flex flex-col gap-0.5 min-w-0 text-left">
            <span
              className="text-[11.5px] font-extrabold leading-tight"
              style={{ color: "var(--text-primary)" }}
            >
              자동 진행 (Autopilot)
            </span>
            <span
              className="text-[10.5px] leading-snug"
              style={{ color: "var(--text-muted)" }}
            >
              계획 → 구현 → 자체리뷰/수정 → PR → 리뷰 요청까지 자동 실행 (사람 결정 필요 시 자동 정지)
            </span>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={disabled}
          onClick={() => onToggle(!enabled)}
          className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full cursor-pointer transition-colors disabled:opacity-40"
          style={{
            background: enabled ? "var(--run-fg)" : "var(--divider)",
          }}
        >
          <span
            className="inline-block h-3.5 w-3.5 rounded-full transition-transform"
            style={{
              background: "var(--card-bg)",
              transform: enabled ? "translateX(18px)" : "translateX(3px)",
            }}
          />
        </button>
      </div>

      {reviewerPreview && (
        <div
          className="text-[10.5px] font-semibold pl-5 leading-snug"
          style={{
            color:
              reviewerPreview.tone === "ready"
                ? "var(--ready-fg)"
                : reviewerPreview.tone === "warn"
                ? "var(--warn-fg)"
                : reviewerPreview.tone === "accent"
                ? "var(--accent)"
                : "var(--text-secondary)",
          }}
        >
          {reviewerPreview.text}
        </div>
      )}
    </div>
  );
});
