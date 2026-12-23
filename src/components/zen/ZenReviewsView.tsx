import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  GitPullRequest,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import type { TeamReviewRole } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  listMyAuthoredOpenPrs,
  pollGithubReviewsNow,
  saveSettings,
} from "../../services/tauriBridge";
import {
  analyzeModelTierWarnings,
  applyTeamReviewRolePatch,
  normalizeTeamSettings,
  resolveTeamReviewRole,
  TEAM_REVIEW_ROLE_META,
} from "../../utils/teamSettings";
import {
  partitionIncomingAutoReviews,
  readReviewsHistoryOpen,
  sortOutgoingReviews,
  writeReviewsHistoryOpen,
} from "../../utils/zenReviews";
import { isAutoAckCandidate } from "../../utils/teamReviews";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { formatElapsed } from "../../utils/format";
import { ZenOutgoingReviewsColumn } from "./ZenOutgoingReviewsColumn";
import { ZenIncomingReviewsColumn } from "./ZenIncomingReviewsColumn";
import { ZenReviewSettingsWorkspace } from "./settings/ZenReviewSettingsWorkspace";
import { TeamReviewRoleControl } from "../team/TeamReviewRoleControl";

const AUTO_REFRESH_COOLDOWN_MS = 30_000;
let lastAutoRefreshMs = 0;

export const ZenReviewsView = React.memo(function ZenReviewsView() {
  const projects = useAppStore((s) => s.projects);
  const teamSettings = useAppStore((s) => s.settings.team);
  const teamEnabled = teamSettings?.enabled ?? false;
  const needsYouCount = useAppStore((s) => s.computed.globalCounts.needsYou);
  const teamSnapshot = useAppStore((s) => s.teamSnapshot);
  const authoredReviews = useAppStore((s) => s.authoredReviews);
  const myOpenPrs = useAppStore((s) => s.myOpenPrs);
  const autoReviewJobs = useAppStore((s) => s.autoReviewJobs);

  const zenReviewSettingsOpen = useUiStore((s) => s.zenReviewSettingsOpen);
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );

  const [refreshing, setRefreshing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() => readReviewsHistoryOpen());
  const historyOpenRef = useRef(historyOpen);
  historyOpenRef.current = historyOpen;
  const [dismissedBannerCount, setDismissedBannerCount] = useState<number>(0);

  const handleToggleIncomingHistory = useCallback(() => {
    const prev = historyOpenRef.current;
    const next = { ...prev, incoming: !prev.incoming };
    historyOpenRef.current = next;
    setHistoryOpen(next);
    writeReviewsHistoryOpen(next);
  }, []);

  const reviewRole = resolveTeamReviewRole(teamSettings);
  const isPaused = reviewRole === "outgoing_only";
  const isReceivingOnly = reviewRole === "receiving_only";
  const autoAckEnabled = (teamSettings?.ack_teardown_mode ?? "on_ack") !== "manual";
  const pollIntervalSecs =
    teamSnapshot?.poll_interval_secs ?? teamSettings?.poll_interval_secs ?? 60;
  const watchedCount = teamSnapshot?.watched_repos.length ?? 0;
  const etagHits = teamSnapshot?.etag_hit_count ?? 0;
  const hasError = teamSnapshot?.state === "error";
  const rateLimitRemaining = teamSnapshot?.rate_limit_remaining ?? null;
  const isRateLimitLow = rateLimitRemaining !== null && rateLimitRemaining < 1000;

  const visibleAuthored = useMemo(
    () =>
      authoredReviews.filter(
        (item) => !dismissedAuthoredReviewIds[item.request.request_id]
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );
  const hiddenAuthoredCount = authoredReviews.length - visibleAuthored.length;

  const sortedOutgoing = useMemo(
    () => sortOutgoingReviews(visibleAuthored),
    [visibleAuthored]
  );
  const incomingPartition = useMemo(
    () => partitionIncomingAutoReviews(autoReviewJobs),
    [autoReviewJobs]
  );
  const nowMs = useRelativeTimeTick(
    teamEnabled &&
      !zenReviewSettingsOpen &&
      ((!isReceivingOnly && (sortedOutgoing.length > 0 || myOpenPrs.length > 0)) ||
        autoReviewJobs.length > 0)
  );
  const effectiveNowMs = nowMs || Date.now();
  const rateLimitResetMins =
    teamSnapshot?.rate_limit_reset_ms &&
    teamSnapshot.rate_limit_reset_ms > effectiveNowMs
      ? Math.max(
          1,
          Math.ceil((teamSnapshot.rate_limit_reset_ms - effectiveNowMs) / 60_000)
        )
      : null;

  const refreshingRef = useRef(false);
  const handleRefresh = useCallback(async (manual = true, forceBypassEtag = false) => {
    if (refreshingRef.current) return;
    const now = Date.now();
    if (!manual && now - lastAutoRefreshMs < AUTO_REFRESH_COOLDOWN_MS) {
      return;
    }
    lastAutoRefreshMs = now;
    refreshingRef.current = true;
    setRefreshing(true);
    try {
      const app = useAppStore.getState();
      // Preserve ETags on normal manual & auto Sync (HTTP 304 = 0 quota); Shift+Click bypasses ETags
      const snap = await pollGithubReviewsNow(forceBypassEtag).catch(() => null);
      if (snap) app.setTeamSnapshot(snap);
      const roleNow = resolveTeamReviewRole(app.settings.team);
      const [authored, myPrs, jobs] = await Promise.all([
        roleNow === "receiving_only"
          ? Promise.resolve(null)
          : listAuthoredTeamReviews().catch(() => null),
        roleNow === "receiving_only"
          ? Promise.resolve(null)
          : listMyAuthoredOpenPrs().catch(() => null),
        listAutoReviewJobs().catch(() => null),
      ]);
      if (authored) app.setAuthoredReviews(authored);
      if (myPrs) app.setMyOpenPrs(myPrs);
      if (jobs) app.setAutoReviewJobs(jobs);
      if (manual && forceBypassEtag && snap) {
        useUiStore
          .getState()
          .showToast(
            `강제 동기화 완료 (ETag 우회) · 감시 레포 ${snap.watched_repos.length}개`,
            "info",
            1800
          );
      }
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, []);

  // Cooldown-guarded one-shot ETag refresh when entering Reviews view (only when team mode is ON)
  useEffect(() => {
    if (!teamEnabled) return;
    void handleRefresh(false);
  }, [teamEnabled, handleRefresh]);

  const handleOpenManualModal = useCallback(() => {
    useUiStore.getState().setManualReviewModalOpen(true);
  }, []);

  const handleSelectRole = useCallback((nextRole: TeamReviewRole) => {
    void (async () => {
      const app = useAppStore.getState();
      const ui = useUiStore.getState();
      const prevSettings = app.settings;
      const normalized = normalizeTeamSettings(prevSettings.team);
      if (resolveTeamReviewRole(normalized) === nextRole) return;
      const nextSettings = {
        ...prevSettings,
        team: {
          ...normalized,
          ...applyTeamReviewRolePatch(nextRole, normalized, Date.now()),
        },
      };
      app.setSettings(nextSettings);
      if (nextRole === "receiving_only") {
        ui.clearReviewCommentAlerts();
      }
      try {
        const saved = await saveSettings(nextSettings);
        app.setSettings(saved);
        ui.showToast(TEAM_REVIEW_ROLE_META[nextRole].toastMessage, "info", 2200);
      } catch (err) {
        app.setSettings(prevSettings);
        ui.showToast(`설정 저장 실패: ${String(err)}`, "error");
      }
    })();
  }, []);

  const hasTierWarning = useMemo(() => {
    const norm = normalizeTeamSettings(teamSettings);
    return analyzeModelTierWarnings(norm).some((w) => w.severity === "warn");
  }, [teamSettings]);

  if (!teamEnabled) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center p-8">
        <div
          className="w-full max-w-md rounded-3xl p-6 text-center space-y-4"
          style={{
            background: "var(--card-bg)",
            border: "1px solid var(--card-border)",
          }}
        >
          <div
            className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--accent-border)",
              color: "var(--accent)",
            }}
          >
            <GitPullRequest className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2
              className="text-sm font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              팀 자동 PR 리뷰가 비활성화되어 있습니다
            </h2>
            <p
              className="text-xs leading-relaxed"
              style={{ color: "var(--text-muted)" }}
            >
              GitHub ETag 폴링을 켜면 내 오픈 PR 리뷰 현황 확인, 리뷰어별 AI 모델 등급 지정,
              나에게 온 PR 자동 리뷰를 한 화면에서 관리할 수 있습니다.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => useUiStore.getState().openSettingsAt("team")}
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Team 자동 리뷰 설정 열기</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (zenReviewSettingsOpen) {
    return <ZenReviewSettingsWorkspace />;
  }

  const showIncomingTaskBanner =
    needsYouCount > 0 && needsYouCount > dismissedBannerCount;

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      {/* Non-intrusive incoming task banner (replaces forced jump to Zen Inbox) */}
      {showIncomingTaskBanner && (
        <div
          className="rounded-2xl px-4 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0 text-xs"
          style={{
            background: "var(--action-bg)",
            border: "1px solid var(--action-border)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2 h-2 rounded-full jjdr-dot-pulse shrink-0"
              style={{ background: "var(--action-fg)" }}
            />
            <span
              className="font-semibold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              확인이 필요한 결재 요청 {needsYouCount}건이 대기 중입니다
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => useUiStore.getState().returnToZenInbox()}
              className="jjdr-primary-btn px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
            >
              Zen Inbox에서 처리 →
            </button>
            <button
              type="button"
              onClick={() => setDismissedBannerCount(needsYouCount)}
              title="알림 배너 닫기"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
      {/* Compact 1-Line Top Control Bar */}
      <div
        className="rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-center gap-2 flex-wrap">
          {!isReceivingOnly && (
            <button
              type="button"
              onClick={() => useUiStore.getState().setManualReviewModalOpen(true)}
              title="내 오픈 PR 목록 또는 PR 번호로 GitHub 리뷰어 지정 및 리뷰 요청"
              className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Request Review</span>
            </button>
          )}

          <button
            type="button"
            onClick={(e) => void handleRefresh(true, e.shiftKey)}
            disabled={refreshing}
            title="GitHub ETag 즉시 동기화 (Shift+클릭: ETag 우회 강제 동기화)"
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            style={{ color: "var(--text-secondary)" }}
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>

          <span
            className="text-[11px] font-mono-code hidden md:inline"
            style={{ color: "var(--text-faint)" }}
          >
            Ctrl+4 / Ctrl+Shift+R · Esc Zen Inbox 복귀
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* GitHub ETag Polling Status Pill */}
          <div
            className="jjdr-pill inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-mono-code"
            style={{
              color: isRateLimitLow ? "var(--warn-fg)" : "var(--text-secondary)",
              borderColor: isRateLimitLow ? "var(--warn-border)" : undefined,
              background: isRateLimitLow ? "var(--warn-soft)" : undefined,
            }}
            title={
              teamSnapshot?.last_error
                ? `GitHub Sync Error: ${teamSnapshot.last_error}`
                : `GitHub ETag ${pollIntervalSecs}s polling · ${watchedCount} repos · 304 hits: ${etagHits}${
                    rateLimitRemaining != null
                      ? ` · API remaining: ${rateLimitRemaining}${
                          rateLimitResetMins ? ` (reset ~${rateLimitResetMins}m)` : ""
                        }${
                          isRateLimitLow
                            ? " · API 잔여량 부족 — 폴링/동시 실행 자동 절약 모드"
                            : ""
                        }`
                      : ""
                  }`
            }
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background: hasError
                  ? "var(--action-fg)"
                  : isPaused || isRateLimitLow
                  ? "var(--warn-fg)"
                  : isReceivingOnly
                  ? "var(--accent)"
                  : "var(--ready-fg)",
              }}
            />
            <GitPullRequest
              className="w-3 h-3 shrink-0"
              style={{ color: isRateLimitLow ? "var(--warn-fg)" : "var(--text-muted)" }}
            />
            <span>
              {hasError
                ? "GitHub Auth/Sync Error"
                : isRateLimitLow
                ? `API 잔여 ${rateLimitRemaining}${rateLimitResetMins ? ` (${rateLimitResetMins}분 후 초기화)` : ""}`
                : isPaused
                ? `GitHub ETag ${pollIntervalSecs}s · Outgoing only`
                : isReceivingOnly
                ? `GitHub ETag ${pollIntervalSecs}s · Receiving only`
                : `GitHub ETag ${pollIntervalSecs}s · ${watchedCount} repos`}
            </span>
            {teamSnapshot?.github_id && !hasError && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px]"
                style={{
                  background: "var(--ready-soft)",
                  color: "var(--ready-fg)",
                }}
              >
                @{teamSnapshot.github_id}
              </span>
            )}
            {teamSnapshot?.last_poll_ms && !hasError && (
              <span className="text-[10px]" style={{ color: "var(--text-faint)" }}>
                · {formatElapsed(effectiveNowMs - teamSnapshot.last_poll_ms)} ago
              </span>
            )}
          </div>

          {/* 1-Click 3-Way PC Review Role Switcher */}
          <TeamReviewRoleControl
            variant="segmented"
            role={reviewRole}
            onSelectRole={handleSelectRole}
          />

          {/* 1-Click Full-Width Auto-Review Settings Entry */}
          <button
            type="button"
            onClick={() => useUiStore.getState().setZenReviewSettingsOpen(true)}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
            style={{ color: "var(--text-primary)" }}
            title="AI 모델(고급/중급/하급 Fallback), 프롬프트, 로컬 필터 및 진단 로그 설정"
          >
            <Settings className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
            <span>Settings</span>
            {hasTierWarning && (
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: "var(--warn-fg)" }}
                title="모델 Fallback 설정 경고가 있습니다"
              />
            )}
          </button>
        </div>
      </div>

      {/* Reviews Board: 2-Column (Both/Outgoing) OR 1-Column Full Incoming (Receiving Only) */}
      <div
        className={
          isReceivingOnly
            ? "flex-1 min-h-0 grid grid-cols-1 gap-3"
            : "flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 gap-3"
        }
      >
        {!isReceivingOnly && (
          <ZenOutgoingReviewsColumn
            reviews={sortedOutgoing}
            allAuthoredReviews={authoredReviews}
            myOpenPrs={myOpenPrs}
            hiddenCount={hiddenAuthoredCount}
            nowMs={nowMs}
            projects={projects}
            onOpenManualModal={handleOpenManualModal}
          />
        )}
        <ZenIncomingReviewsColumn
          activeJobs={incomingPartition.active}
          completedJobs={incomingPartition.completed}
          completedTodayCount={incomingPartition.completedTodayCount}
          historyOpen={historyOpen.incoming}
          onToggleHistory={handleToggleIncomingHistory}
          receivingOff={isPaused}
          nowMs={
            incomingPartition.active.some(
              (j) =>
                (j.phase === "queued" && j.next_retry_ms != null) ||
                (autoAckEnabled && isAutoAckCandidate(j))
            )
              ? nowMs
              : undefined
          }
        />
      </div>
    </div>
  );
});
