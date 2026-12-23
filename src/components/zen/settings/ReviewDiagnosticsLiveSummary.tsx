import React, { useMemo } from "react";
import { AlertTriangle, CheckCircle2, Server } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../../store/useAppStore";
import {
  extractDistinctWatchedHosts,
  resolveLiveErrorHint,
} from "../../../utils/reviewDiagnosticsHint";

interface ReviewDiagnosticsLiveSummaryProps {
  hasFailedEvents: boolean;
}

/**
 * Isolated live connection & multi-host health header for `ZenReviewDiagnosticsPanel`.
 * Subscribes only to primitive fields (including a joined `watchedReposSig`) so 60s polls
 * with identical repo lists trigger zero re-renders.
 */
export const ReviewDiagnosticsLiveSummary = React.memo(
  function ReviewDiagnosticsLiveSummary({
    hasFailedEvents,
  }: ReviewDiagnosticsLiveSummaryProps) {
    const live = useAppStore(
      useShallow((s) => {
        const repos = s.teamSnapshot?.watched_repos;
        return {
          enabled: s.settings.team?.enabled ?? false,
          state: s.teamSnapshot?.state ?? null,
          githubId: s.teamSnapshot?.github_id ?? null,
          watchedReposSig: repos && repos.length > 0 ? repos.join("\n") : "",
          watchedReposCount: repos ? repos.length : 0,
          rateLimitRemaining: s.teamSnapshot?.rate_limit_remaining ?? null,
          etagHits: s.teamSnapshot?.etag_hit_count ?? 0,
          lastError: s.teamSnapshot?.last_error ?? null,
          hostOverride: s.settings.team?.github_host_override ?? "",
          idOverride: s.settings.team?.github_id_override ?? "",
        };
      })
    );

    const watchedHosts = useMemo(
      () =>
        live.watchedReposSig
          ? extractDistinctWatchedHosts(live.watchedReposSig.split("\n"))
          : [],
      [live.watchedReposSig]
    );

    const liveErrorHint = useMemo(
      () => resolveLiveErrorHint(live.lastError),
      [live.lastError]
    );

    const statusBadge = useMemo(() => {
      const st = live.state ?? (live.enabled ? "active" : "disabled");
      if (st === "active") {
        return {
          label: "정상 연결",
          bg: "var(--ready-soft)",
          fg: "var(--ready-fg)",
          border: "var(--ready-border)",
        };
      }
      if (st === "error") {
        return {
          label: "연결 오류",
          bg: "var(--action-soft)",
          fg: "var(--action-fg)",
          border: "var(--action-border)",
        };
      }
      if (st === "paused") {
        return {
          label: "일시정지",
          bg: "var(--warn-soft)",
          fg: "var(--warn-fg)",
          border: "var(--warn-border)",
        };
      }
      return {
        label: "비활성",
        bg: "var(--pill-bg)",
        fg: "var(--text-muted)",
        border: "var(--pill-border)",
      };
    }, [live.enabled, live.state]);

    const effectiveIdDisplay =
      live.githubId || live.idOverride.trim().replace(/^@+/, "") || null;
    const isManualId = live.idOverride.trim().length > 0;
    const showHealthyPastFailureNotice =
      live.state === "active" && !live.lastError && hasFailedEvents;

    return (
      <div
        className="rounded-xl px-3.5 py-2.5 text-xs space-y-2 shrink-0"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="text-[11px] font-bold px-2 py-0.5 rounded-full"
            style={{
              background: statusBadge.bg,
              border: `1px solid ${statusBadge.border}`,
              color: statusBadge.fg,
            }}
          >
            {statusBadge.label}
          </span>
          <span
            className="font-mono-code font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {effectiveIdDisplay ? `@${effectiveIdDisplay}` : "ID 미감지"}
          </span>
          <span
            className="text-[10.5px] px-1.5 py-0.5 rounded-full"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-muted)",
            }}
          >
            {isManualId ? "ID 수동 지정" : "ID 자동 감지"}
          </span>
          <span
            className="inline-flex items-center gap-1 text-[11px] font-mono-code"
            style={{ color: "var(--text-secondary)" }}
          >
            <Server className="w-3 h-3 shrink-0" />
            <span>대표 Host: {live.hostOverride.trim() || "자동 선택"}</span>
          </span>
          <span
            className="text-[11px] font-mono-code ml-auto"
            style={{ color: "var(--text-muted)" }}
          >
            감시 레포 {live.watchedReposCount}개 · ETag 304 {live.etagHits}회
            {live.rateLimitRemaining != null
              ? ` · 잔여 API ${live.rateLimitRemaining}`
              : ""}
          </span>
        </div>

        {watchedHosts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span style={{ color: "var(--text-muted)" }}>
              {watchedHosts.length >= 2
                ? "다중 호스트 동시 감시 중:"
                : "감시 호스트:"}
            </span>
            {watchedHosts.map((host) => (
              <span
                key={host}
                className="font-mono-code px-2 py-0.5 rounded-full text-[10.5px]"
                style={{
                  background: "var(--card-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-primary)",
                }}
              >
                {host}
              </span>
            ))}
          </div>
        )}

        {showHealthyPastFailureNotice && (
          <div
            className="flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg"
            style={{
              background: "var(--ready-soft)",
              color: "var(--ready-fg)",
            }}
          >
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              현재 정상 연결되어 동작 중입니다. 아래 목록의 Failed 항목은 과거
              이력이며 [Clear]로 정리할 수 있습니다.
            </span>
          </div>
        )}

        {live.lastError && (
          <div
            className="rounded-lg px-2.5 py-2 space-y-1 text-[11px]"
            style={{
              background: "var(--action-soft)",
              border: "1px solid var(--action-border)",
              color: "var(--action-fg)",
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{liveErrorHint?.title ?? "현재 폴링 오류 발생 중"}</span>
            </div>
            {liveErrorHint && (
              <div className="leading-relaxed opacity-95">
                {liveErrorHint.guide}
              </div>
            )}
            <div className="font-mono-code text-[10.5px] break-words opacity-85">
              {live.lastError}
            </div>
          </div>
        )}
      </div>
    );
  }
);
