import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Minus,
  Pin,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import type { TeamReviewRole } from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { useReviewOnlyUiStore } from "../../store/reviewOnlyUiStore";
import { BrandMascotIcon } from "../shared/StartupSplash";
import {
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  pollGithubReviewsNow,
  saveSettings,
  setAutoApproveMode,
  windowClose,
  windowMinimize,
  windowStartDragging,
} from "../../services/tauriBridge";
import { windowSetAlwaysOnTop } from "../../services/tauriCompanionBridge";
import { setAutoApproveScope } from "../../services/tauriAutoApproveBridge";
import {
  analyzeModelTierWarnings,
  applyTeamReviewRolePatch,
  normalizeTeamSettings,
  resolveTeamReviewRole,
  TEAM_REVIEW_ROLE_META,
} from "../../utils/teamSettings";
import { writeSavedReviewOnlyAlwaysOnTop } from "../../utils/reviewOnlyLayout";
import { isPrereleaseVersion } from "../../utils/updatePolicy";
import { TeamReviewRoleControl } from "../team/TeamReviewRoleControl";

/**
 * 44px frameless draggable header for Review-Only Mode.
 * No maximize button (strict partial window), includes Receiving ON/OFF,
 * auto-review-only Auto-Approve toggle, + Request, Pin, and Settings.
 */
export const ReviewOnlyTopBar = React.memo(function ReviewOnlyTopBar() {
  const teamSettings = useAppStore((s) => s.settings.team);
  const teamSnapshot = useAppStore((s) => s.teamSnapshot);
  const healthConnected = useAppStore((s) => s.health.connected);
  const appVersion = useUiStore((s) => s.appVersion);
  const isBetaBuild = isPrereleaseVersion(appVersion);
  const alwaysOnTop = useUiStore((s) => s.alwaysOnTop);
  const setAlwaysOnTop = useUiStore((s) => s.setAlwaysOnTop);
  const autoApproveEnabled = useUiStore((s) => s.autoApproveEnabled);
  const autoApproveCount = useUiStore((s) => s.autoApproveCount);
  const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
  const setManualReviewModalOpen = useUiStore(
    (s) => s.setManualReviewModalOpen
  );
  const showToast = useUiStore((s) => s.showToast);

  const settingsOpen = useReviewOnlyUiStore((s) => s.reviewOnlySettingsOpen);
  const setSettingsOpen = useReviewOnlyUiStore(
    (s) => s.setReviewOnlySettingsOpen
  );

  const [syncing, setSyncing] = useState(false);
  const [aaBusy, setAaBusy] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    []
  );

  const reviewRole = resolveTeamReviewRole(teamSettings);
  const isOutgoingOnly = reviewRole === "outgoing_only";
  const isReceivingOnly = reviewRole === "receiving_only";
  const effectiveGithubId =
    teamSettings?.github_id_override?.trim() || teamSnapshot?.github_id || null;
  const hasError = teamSnapshot?.state === "error";
  const rateLimitRemaining = teamSnapshot?.rate_limit_remaining ?? null;
  const isRateLimitLow = rateLimitRemaining !== null && rateLimitRemaining < 1000;

  const hasSettingsWarning = useMemo(() => {
    if (hasError) return true;
    const norm = normalizeTeamSettings(teamSettings);
    return analyzeModelTierWarnings(norm).some((w) => w.severity === "warn");
  }, [hasError, teamSettings]);

  const syncingRef = useRef(false);
  const handleSyncNow = useCallback(async (forceBypassEtag = false) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const snap = await pollGithubReviewsNow(forceBypassEtag);
      const app = useAppStore.getState();
      app.setTeamSnapshot(snap);
      const roleNow = resolveTeamReviewRole(app.settings.team);
      const [authored, jobs] = await Promise.all([
        roleNow === "receiving_only"
          ? Promise.resolve(null)
          : listAuthoredTeamReviews().catch(() => null),
        listAutoReviewJobs().catch(() => null),
      ]);
      if (authored) app.setAuthoredReviews(authored);
      if (jobs) app.setAutoReviewJobs(jobs);
      showToast(
        forceBypassEtag
          ? `강제 동기화 완료 (ETag 우회) · 감시 레포 ${snap.watched_repos.length}개`
          : `동기화 완료 · 감시 레포 ${snap.watched_repos.length}개`,
        "info",
        forceBypassEtag ? 1800 : 1500
      );
    } catch (err) {
      showToast(`동기화 실패: ${String(err)}`, "error", 2600);
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [showToast]);

  const handleSelectRole = useCallback(
    (nextRole: TeamReviewRole) => {
      void (async () => {
        const app = useAppStore.getState();
        const prevSettings = app.settings;
        const norm = normalizeTeamSettings(prevSettings.team);
        if (resolveTeamReviewRole(norm) === nextRole) return;
        const nextSettings = {
          ...prevSettings,
          team: {
            ...norm,
            enabled: true,
            ...applyTeamReviewRolePatch(nextRole, norm, Date.now()),
          },
        };
        app.setSettings(nextSettings);
        if (nextRole === "receiving_only") {
          useUiStore.getState().clearReviewCommentAlerts();
          useReviewOnlyUiStore.getState().setDashboardFilter("all");
        }
        try {
          const saved = await saveSettings(nextSettings);
          app.setSettings(saved);
          showToast(TEAM_REVIEW_ROLE_META[nextRole].toastMessage, "info", 2200);
        } catch (err) {
          app.setSettings(prevSettings);
          showToast(`설정 저장 실패: ${String(err)}`, "error");
        }
      })();
    },
    [showToast]
  );

  const handleToggleAutoApprove = useCallback(async () => {
    if (aaBusy) return;
    setAaBusy(true);
    try {
      const nextEnabled = !autoApproveEnabled;
      if (nextEnabled && useUiStore.getState().autoApproveScope !== "auto_review_only") {
        await setAutoApproveScope("auto_review_only").catch(() => {});
      }
      const next = await setAutoApproveMode(nextEnabled);
      setAutoApproveStatus(next);
      showToast(
        next.enabled
          ? "자동승인 ON (자동 리뷰 전용 · 절전 방지 활성)"
          : "자동승인 OFF",
        "info",
        1800
      );
    } catch (err) {
      showToast(`자동승인 전환 실패: ${String(err)}`, "error");
    } finally {
      setAaBusy(false);
    }
  }, [aaBusy, autoApproveEnabled, setAutoApproveStatus, showToast]);

  const handleTogglePin = useCallback(async () => {
    const next = !alwaysOnTop;
    try {
      const applied = await windowSetAlwaysOnTop(next);
      setAlwaysOnTop(applied);
      writeSavedReviewOnlyAlwaysOnTop(applied);
      showToast(applied ? "항상 위 고정됨" : "항상 위 해제됨", "info", 1100);
    } catch {
      showToast("항상 위 전환 실패", "error");
    }
  }, [alwaysOnTop, setAlwaysOnTop, showToast]);

  const isInteractiveChild = (el: EventTarget | null) =>
    (el as Element | null)?.closest(
      "button, input, a, select, textarea, [data-no-drag='true']"
    ) !== null;

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || isInteractiveChild(e.target)) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let settled = false;
    const cleanup = () => {
      settled = true;
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", cleanup, true);
      window.removeEventListener("pointercancel", cleanup, true);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };
    dragCleanupRef.current = cleanup;
    const onMove = (ev: PointerEvent) => {
      if (settled) return;
      if ((ev.buttons & 1) === 0) {
        cleanup();
        return;
      }
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (dx * dx + dy * dy >= 16) {
        cleanup();
        void windowStartDragging();
      }
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", cleanup, true);
    window.addEventListener("pointercancel", cleanup, true);
  };

  return (
    <header
      onPointerDown={handlePointerDown}
      className="h-11 px-3 flex items-center justify-between gap-1.5 shrink-0 select-none"
    >
      {/* Left: Brand + GitHub ETag sync badge */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div
          className="w-6 h-6 rounded-[8px] flex items-center justify-center shrink-0"
          style={{ background: "var(--brand-bg)" }}
          title={
            healthConnected
              ? "herdr-core 연결됨"
              : "herdr-core 연결 끊김"
          }
        >
          <BrandMascotIcon size={16} />
        </div>
        <span
          className="font-semibold text-[12.5px] tracking-[-0.02em] shrink-0"
          style={{ color: "var(--text-primary)" }}
        >
          jjdr
        </span>
        {isBetaBuild && (
          <span
            className="text-[9px] font-mono-code font-bold uppercase px-1.5 py-0.2 rounded-full shrink-0"
            style={{
              background: "var(--action-soft)",
              color: "var(--action-fg)",
            }}
            title={`베타 테스트 빌드 실행 중 (v${appVersion ?? ""})`}
          >
            BETA
          </span>
        )}
        <span
          className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
          style={{
            background: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          Review
        </span>
        <button
          type="button"
          data-no-drag="true"
          onClick={(e) => void handleSyncNow(e.shiftKey)}
          title={
            teamSnapshot?.last_error
              ? `GitHub 오류: ${teamSnapshot.last_error} (클릭하여 재시도 · Shift+클릭: ETag 우회 강제 동기화)`
              : `GitHub ETag ${teamSnapshot?.poll_interval_secs ?? 60}s · ${
                  TEAM_REVIEW_ROLE_META[reviewRole].label
                } · 감시 레포 ${
                  teamSnapshot?.watched_repos.length ?? 0
                }개${
                  rateLimitRemaining != null
                    ? ` · API 잔여 ${rateLimitRemaining}${
                        isRateLimitLow
                          ? " (API 잔여량 부족 — 폴링/동시 실행 자동 절약 모드)"
                          : ""
                      }`
                    : ""
                } · 클릭하여 즉시 동기화 (Shift+클릭: ETag 우회 강제 동기화)`
          }
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer hover:bg-white/[0.06] truncate max-w-[110px]"
          style={{
            color: isRateLimitLow ? "var(--warn-fg)" : "var(--text-muted)",
            background: isRateLimitLow ? "var(--warn-soft)" : undefined,
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              background: hasError
                ? "var(--action-fg)"
                : isOutgoingOnly || isRateLimitLow
                ? "var(--warn-fg)"
                : isReceivingOnly
                ? "var(--accent)"
                : "var(--ready-fg)",
            }}
          />
          <span className="truncate">
            {effectiveGithubId ? `@${effectiveGithubId}` : "Sync"}
          </span>
          {syncing && <RefreshCw className="w-2.5 h-2.5 animate-spin shrink-0" />}
        </button>
      </div>

      {/* Right: 3-Way Role Switcher, Auto-Approve, + Request (when outgoing enabled), Pin, Settings, Min/Close */}
      <div data-no-drag="true" className="flex items-center gap-1 shrink-0">
        <TeamReviewRoleControl
          variant="dropdown-pill"
          role={reviewRole}
          onSelectRole={handleSelectRole}
        />

        <button
          type="button"
          disabled={aaBusy}
          onClick={() => void handleToggleAutoApprove()}
          title={
            autoApproveEnabled
              ? `자동승인 ON (리뷰 전용 · 누적 ${autoApproveCount}회) · 클릭 시 끄기`
              : "자동승인 OFF · 클릭 시 자동 리뷰 권한 확인 자동 승인"
          }
          className="inline-flex items-center gap-0.5 h-6 px-1.5 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-50"
          style={
            autoApproveEnabled
              ? {
                  background: "var(--warn-soft)",
                  border: "1px solid var(--warn-border)",
                  color: "var(--warn-fg)",
                }
              : {
                  background: "transparent",
                  border: "1px solid transparent",
                  color: "var(--text-muted)",
                }
          }
        >
          <ShieldCheck className="w-3 h-3" />
          {autoApproveEnabled && autoApproveCount > 0 && (
            <span className="font-mono-code tabular-nums">{autoApproveCount}</span>
          )}
        </button>

        {!isReceivingOnly && (
          <button
            type="button"
            onClick={() => setManualReviewModalOpen(true)}
            title="새 PR 자동 리뷰 요청 (Ctrl+N)"
            className="jjdr-primary-btn inline-flex items-center gap-0.5 h-6 px-2 rounded-full text-[10.5px] font-bold cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>요청</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleTogglePin()}
          title={alwaysOnTop ? "항상 위 해제" : "창 항상 위 고정"}
          className="jjdr-ghost-btn h-6 w-6 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{
            color: alwaysOnTop ? "var(--accent)" : "var(--text-muted)",
            background: alwaysOnTop ? "var(--accent-soft)" : undefined,
          }}
        >
          <Pin className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(!settingsOpen)}
          title="리뷰 설정 및 일반 모드 전환 (Ctrl+,)"
          className="relative jjdr-ghost-btn h-6 w-6 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{
            color: settingsOpen ? "var(--accent)" : "var(--text-muted)",
            background: settingsOpen ? "var(--accent-soft)" : undefined,
          }}
        >
          <Settings className="w-3.5 h-3.5" />
          {hasSettingsWarning && (
            <span
              className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full"
              style={{ background: "var(--warn-fg)" }}
            />
          )}
        </button>

        <div
          className="w-px h-3 mx-0.5"
          style={{ background: "var(--divider)" }}
        />

        <button
          type="button"
          onClick={() => void windowMinimize()}
          title="Minimize"
          className="jjdr-ghost-btn h-6 w-6 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <Minus className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => void windowClose()}
          title="Close"
          className="h-6 w-6 inline-flex items-center justify-center rounded-full hover:bg-[#e11d48] hover:text-white transition-colors cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </header>
  );
});
