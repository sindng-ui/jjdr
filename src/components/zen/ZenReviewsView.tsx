import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  GitPullRequest,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  pollGithubReviewsNow,
  saveSettings,
} from "../../services/tauriBridge";
import {
  analyzeModelTierWarnings,
  normalizeTeamSettings,
} from "../../utils/teamSettings";
import {
  partitionIncomingAutoReviews,
  partitionOutgoingReviews,
  readReviewsHistoryOpen,
  writeReviewsHistoryOpen,
} from "../../utils/zenReviews";
import { formatElapsed } from "../../utils/format";
import { ZenOutgoingReviewsColumn } from "./ZenOutgoingReviewsColumn";
import { ZenIncomingReviewsColumn } from "./ZenIncomingReviewsColumn";
import { ZenReviewSettingsWorkspace } from "./settings/ZenReviewSettingsWorkspace";

const AUTO_REFRESH_COOLDOWN_MS = 5_000;
let lastAutoRefreshMs = 0;

export const ZenReviewsView = React.memo(function ZenReviewsView() {
  const projects = useAppStore((s) => s.projects);
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const teamSnapshot = useAppStore((s) => s.teamSnapshot);
  const setTeamSnapshot = useAppStore((s) => s.setTeamSnapshot);
  const authoredReviews = useAppStore((s) => s.authoredReviews);
  const setAuthoredReviews = useAppStore((s) => s.setAuthoredReviews);
  const autoReviewJobs = useAppStore((s) => s.autoReviewJobs);
  const setAutoReviewJobs = useAppStore((s) => s.setAutoReviewJobs);

  const setManualModalOpen = useUiStore((s) => s.setManualReviewModalOpen);
  const zenReviewSettingsOpen = useUiStore((s) => s.zenReviewSettingsOpen);
  const setZenReviewSettingsOpen = useUiStore(
    (s) => s.setZenReviewSettingsOpen
  );
  const dismissedAuthoredReviewIds = useUiStore(
    (s) => s.dismissedAuthoredReviewIds
  );
  const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
  const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
  const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
  const showToast = useUiStore((s) => s.showToast);

  const [refreshing, setRefreshing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() => readReviewsHistoryOpen());

  const handleToggleOutgoingHistory = useCallback(() => {
    setHistoryOpen((prev) => {
      const next = { ...prev, outgoing: !prev.outgoing };
      writeReviewsHistoryOpen(next);
      return next;
    });
  }, []);

  const handleToggleIncomingHistory = useCallback(() => {
    setHistoryOpen((prev) => {
      const next = { ...prev, incoming: !prev.incoming };
      writeReviewsHistoryOpen(next);
      return next;
    });
  }, []);

  const isPaused = settings.team?.auto_review_paused ?? false;
  const pollIntervalSecs =
    teamSnapshot?.poll_interval_secs ?? settings.team?.poll_interval_secs ?? 60;
  const watchedCount = teamSnapshot?.watched_repos.length ?? 0;
  const etagHits = teamSnapshot?.etag_hit_count ?? 0;
  const hasError = teamSnapshot?.state === "error";

  const visibleAuthored = useMemo(
    () =>
      authoredReviews.filter(
        (item) => !dismissedAuthoredReviewIds[item.request.request_id]
      ),
    [authoredReviews, dismissedAuthoredReviewIds]
  );

  const outgoingPartition = useMemo(
    () => partitionOutgoingReviews(visibleAuthored),
    [visibleAuthored]
  );
  const incomingPartition = useMemo(
    () => partitionIncomingAutoReviews(autoReviewJobs),
    [autoReviewJobs]
  );

  const handleRefresh = useCallback(
    async (force = true) => {
      const now = Date.now();
      if (!force && now - lastAutoRefreshMs < AUTO_REFRESH_COOLDOWN_MS) {
        return;
      }
      lastAutoRefreshMs = now;
      setRefreshing(true);
      try {
        const snap = await pollGithubReviewsNow(force).catch(() => null);
        if (snap) setTeamSnapshot(snap);
        const [authored, jobs] = await Promise.all([
          listAuthoredTeamReviews().catch(() => null),
          listAutoReviewJobs().catch(() => null),
        ]);
        if (authored) setAuthoredReviews(authored);
        if (jobs) setAutoReviewJobs(jobs);
      } finally {
        setRefreshing(false);
      }
    },
    [setTeamSnapshot, setAuthoredReviews, setAutoReviewJobs]
  );

  // Cooldown-guarded one-shot ETag refresh when entering Reviews tab
  useEffect(() => {
    void handleRefresh(false);
  }, [handleRefresh]);

  const handleOpenManualModal = useCallback(() => {
    setManualModalOpen(true);
  }, [setManualModalOpen]);

  const handleTogglePause = useCallback(async () => {
    const normalized = normalizeTeamSettings(settings.team);
    const nextPaused = !normalized.auto_review_paused;
    const nextSettings = {
      ...settings,
      team: { ...normalized, auto_review_paused: nextPaused },
    };
    setSettings(nextSettings);
    try {
      await saveSettings(nextSettings);
      showToast(
        nextPaused
          ? "자동 리뷰 수신 일시정지 (Paused)"
          : "자동 리뷰 수신 재개 (Receiving ON)",
        "info",
        1800
      );
    } catch (err) {
      showToast(`설정 저장 실패: ${String(err)}`, "error");
    }
  }, [settings, setSettings, showToast]);

  const hasTierWarning = useMemo(() => {
    const norm = normalizeTeamSettings(settings.team);
    return analyzeModelTierWarnings(norm).some((w) => w.severity === "warn");
  }, [settings.team]);

  const handlePeekTerminal = useCallback(
    (address: string) => {
      const ui = useUiStore.getState();
      if (ui.viewMode === "zen" && ui.zenModeTab === "reviews") {
        ui.setViewMode("radar");
      }
      setSelectedAddress(address);
      setAttachedAddress(address);
      requestTerminalFocus();
    },
    [setSelectedAddress, setAttachedAddress, requestTerminalFocus]
  );

  if (zenReviewSettingsOpen) {
    return <ZenReviewSettingsWorkspace />;
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 pt-3">
      {/* Compact 1-Line Top Control Bar */}
      <div
        className="rounded-2xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setManualModalOpen(true)}
            title="내 오픈 PR 목록 또는 PR 번호로 GitHub 리뷰어 지정 및 리뷰 요청"
            className="jjdr-primary-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Request Review</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRefresh(true)}
            title="GitHub ETag 즉시 동기화"
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>

          <span
            className="text-[11px] font-mono-code hidden md:inline"
            style={{ color: "var(--text-faint)" }}
          >
            Ctrl+Shift+R / Ctrl+Shift+D / Esc · Inbox 복귀 · 새 승인/완료 도착 시 자동 전환
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* GitHub ETag Polling Status Pill */}
          <div
            className="jjdr-pill inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-mono-code"
            style={{ color: "var(--text-secondary)" }}
            title={
              teamSnapshot?.last_error
                ? `GitHub Sync Error: ${teamSnapshot.last_error}`
                : `GitHub ETag ${pollIntervalSecs}s polling · ${watchedCount} repos · 304 hits: ${etagHits}${
                    teamSnapshot?.rate_limit_remaining != null
                      ? ` · API remaining: ${teamSnapshot.rate_limit_remaining}`
                      : ""
                  }`
            }
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background: hasError
                  ? "var(--action-fg)"
                  : isPaused
                  ? "var(--warn-fg)"
                  : "var(--ready-fg)",
              }}
            />
            <GitPullRequest
              className="w-3 h-3 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
            <span>
              {hasError
                ? "GitHub Auth/Sync Error"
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
                · {formatElapsed(Date.now() - teamSnapshot.last_poll_ms)} ago
              </span>
            )}
          </div>

          {/* 1-Click Auto-Review Receiving Toggle */}
          <button
            type="button"
            onClick={() => void handleTogglePause()}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
            style={{
              background: isPaused ? "var(--warn-soft)" : "var(--ready-soft)",
              borderColor: isPaused ? "var(--warn-border)" : "var(--ready-border)",
              color: isPaused ? "var(--warn-fg)" : "var(--ready-fg)",
            }}
            title="클릭하여 자동 리뷰 수신 일시정지 / 재개"
          >
            {isPaused ? (
              <>
                <Play className="w-3 h-3" />
                <span>Paused</span>
              </>
            ) : (
              <>
                <Pause className="w-3 h-3" />
                <span>Receiving ON</span>
              </>
            )}
          </button>

          {/* 1-Click Full-Width Auto-Review Settings Entry */}
          <button
            type="button"
            onClick={() => setZenReviewSettingsOpen(true)}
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

      {/* 2-Column Reviews Board: Left Outgoing | Right Incoming */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 gap-3">
        <ZenOutgoingReviewsColumn
          activeReviews={outgoingPartition.active}
          completedReviews={outgoingPartition.completed}
          completedTodayCount={outgoingPartition.completedTodayCount}
          historyOpen={historyOpen.outgoing}
          onToggleHistory={handleToggleOutgoingHistory}
          projects={projects}
          onOpenManualModal={handleOpenManualModal}
        />
        <ZenIncomingReviewsColumn
          activeJobs={incomingPartition.active}
          completedJobs={incomingPartition.completed}
          completedTodayCount={incomingPartition.completedTodayCount}
          historyOpen={historyOpen.incoming}
          onToggleHistory={handleToggleIncomingHistory}
          onPeekTerminal={handlePeekTerminal}
        />
      </div>
    </div>
  );
});
