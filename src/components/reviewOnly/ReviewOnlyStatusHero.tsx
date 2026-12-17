import React from "react";
import { RefreshCw } from "lucide-react";
import type { ReviewOnlyFilter } from "../../store/reviewOnlyUiStore";

interface ReviewOnlyStatusHeroProps {
  outgoingCount: number;
  outgoingAttentionCount: number;
  incomingActiveCount: number;
  incomingRunningCount: number;
  incomingReadyCount: number;
  incomingFailedCount: number;
  receivingOff: boolean;
  filter: ReviewOnlyFilter;
  syncing: boolean;
  onChangeFilter: (next: ReviewOnlyFilter) => void;
  onSyncNow: () => void;
}

/**
 * Compact Time-to-Chill inspired Quiet Lounge hero strip for Review-Only Mode.
 * Zero-Blur radial aura + dynamic breath/orbit ring + 1-line summary + 3-way filter pills.
 */
export const ReviewOnlyStatusHero = React.memo(function ReviewOnlyStatusHero({
  outgoingCount,
  outgoingAttentionCount,
  incomingActiveCount,
  incomingRunningCount,
  incomingReadyCount,
  incomingFailedCount,
  receivingOff,
  filter,
  syncing,
  onChangeFilter,
  onSyncNow,
}: ReviewOnlyStatusHeroProps) {
  const hasWarn = incomingFailedCount > 0 || outgoingAttentionCount > 0;
  const isWorking = incomingRunningCount > 0;

  const auraColor = hasWarn
    ? "var(--warn-soft)"
    : isWorking
    ? "var(--run-soft)"
    : "var(--ready-soft)";

  let headline = "All quiet";
  let subtitle = receivingOff
    ? "수신 OFF (리뷰 요청 전용)"
    : "새 자동 리뷰 요청을 대기 중입니다";

  if (incomingFailedCount > 0) {
    headline = "확인이 필요해요";
    subtitle = `문제/미등록 리뷰 ${incomingFailedCount}건 · 터미널로 확인해 보세요`;
  } else if (isWorking) {
    headline = `자동 리뷰 ${incomingRunningCount}건 진행 중`;
    subtitle =
      outgoingCount > 0
        ? `보낸 요청 ${outgoingCount}건${
            incomingReadyCount > 0 ? ` · 완료 대기 ${incomingReadyCount}건` : ""
          }`
        : incomingReadyCount > 0
        ? `완료 확인 대기 ${incomingReadyCount}건`
        : "진행 중인 카드를 눌러 터미널을 바로 볼 수 있어요";
  } else if (incomingReadyCount > 0) {
    headline = `리뷰 완료 ${incomingReadyCount}건`;
    subtitle = "확인 & 정리를 눌러 임시 워크트리를 정리하세요";
  } else if (outgoingAttentionCount > 0) {
    headline = `리뷰 피드백 ${outgoingAttentionCount}건`;
    subtitle = `내 오픈 PR ${outgoingCount}건 중 수정 요청이 도착했습니다`;
  } else if (outgoingCount > 0) {
    headline = `보낸 요청 ${outgoingCount}건 추적 중`;
    subtitle = receivingOff
      ? "수신 OFF · 내 PR 리뷰 상태만 추적 중"
      : "팀원 리뷰가 등록되면 바로 알려드릴게요";
  }

  return (
    <section className="relative flex flex-col gap-2.5 pt-2 pb-1 px-1 select-none">
      {/* Zero-Blur soft radial aura */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2 w-[300px] h-[110px]"
        style={{
          background: `radial-gradient(ellipse at center, ${auraColor} 0%, transparent 72%)`,
        }}
      />

      <div className="relative flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          {isWorking ? (
            <svg
              width="34"
              height="34"
              viewBox="0 0 52 52"
              aria-hidden="true"
              className="shrink-0"
            >
              <circle
                cx="26"
                cy="26"
                r="22"
                fill="none"
                stroke="var(--run-border)"
                strokeWidth="1.5"
                opacity="0.7"
              />
              <g className="zen-chill-orbit-slow">
                <circle cx="26" cy="4" r="3.6" fill="var(--run-fg)" />
              </g>
              <circle
                cx="26"
                cy="26"
                r="7.5"
                fill="var(--run-soft)"
                stroke="var(--run-fg)"
                strokeWidth="1.5"
              />
            </svg>
          ) : (
            <svg
              width="34"
              height="34"
              viewBox="0 0 52 52"
              aria-hidden="true"
              className="shrink-0"
            >
              <circle
                cx="26"
                cy="26"
                r="22"
                fill="none"
                stroke={hasWarn ? "var(--warn-border)" : "var(--ready-border)"}
                strokeWidth="1.5"
                className="zen-chill-breath"
              />
              <circle
                cx="26"
                cy="26"
                r="16"
                fill={hasWarn ? "var(--warn-soft)" : "var(--ready-soft)"}
                stroke={hasWarn ? "var(--warn-border)" : "var(--ready-border)"}
                strokeWidth="1.5"
              />
              {hasWarn ? (
                <path
                  d="M26 18v9M26 32.5h.02"
                  fill="none"
                  stroke="var(--warn-fg)"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
              ) : (
                <path
                  d="M19.5 26.5l4.2 4.2 9-9.5"
                  fill="none"
                  stroke="var(--ready-fg)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          )}

          <div className="min-w-0">
            <h2
              className="text-[14.5px] font-bold tracking-[-0.02em] truncate"
              style={{ color: "var(--text-primary)" }}
            >
              {headline}
            </h2>
            <p
              className="text-[11px] truncate"
              style={{
                color: hasWarn ? "var(--warn-fg)" : "var(--text-muted)",
              }}
            >
              {subtitle}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncing}
          title="GitHub ETag 즉시 동기화 (Ctrl+R)"
          className="jjdr-pill h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer shrink-0 disabled:opacity-50"
          style={{ color: "var(--text-secondary)" }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* 1-Line Quick Filter Chips */}
      <div className="relative flex items-center gap-1.5 flex-wrap">
        {(
          [
            { id: "all", label: "전체", count: outgoingCount + incomingActiveCount },
            { id: "outgoing", label: "보낸 요청", count: outgoingCount },
            { id: "incoming", label: "받은 리뷰", count: incomingActiveCount },
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeFilter(tab.id)}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
              style={
                active
                  ? {
                      background: "var(--pill-active-bg)",
                      color: "var(--pill-active-fg)",
                    }
                  : {
                      background: "var(--card-idle-bg)",
                      border: "1px solid var(--divider)",
                      color: "var(--text-muted)",
                    }
              }
            >
              <span>{tab.label}</span>
              <span className="font-mono-code text-[10px] opacity-80 tabular-nums">
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
});
