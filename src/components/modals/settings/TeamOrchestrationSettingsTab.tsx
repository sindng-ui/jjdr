import React, { useCallback, useMemo, useState } from "react";
import {
  GitPullRequest,
  Loader2,
  PauseCircle,
  PlayCircle,
  PlugZap,
  RefreshCw,
} from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import {
  detectTeamGithubId,
  pollGithubReviewsNow,
  testGithubAutoReviewConnection,
} from "../../../services/tauriBridge";
import { normalizeTeamSettings } from "../../../utils/teamSettings";
import type {
  AppSettings,
  GithubTestResult,
  TeamOrchestrationSettings,
} from "../../../types/domain";
import { TeamWorkerAiSection } from "./TeamWorkerAiSection";
import { TeamPromptAndFilterSection } from "./TeamPromptAndFilterSection";
import { TeamDiagnosticsSection } from "./TeamDiagnosticsSection";

interface TeamOrchestrationSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

function isAuthTokenError(err?: string | null): boolean {
  if (!err) return false;
  const low = err.toLowerCase();
  return (
    low.includes("oauth") ||
    low.includes("token") ||
    low.includes("auth") ||
    low.includes("login")
  );
}

export const TeamOrchestrationSettingsTab = React.memo(
  function TeamOrchestrationSettingsTab({
    draft,
    onChangeDraft,
  }: TeamOrchestrationSettingsTabProps) {
    const team = useMemo(() => normalizeTeamSettings(draft.team), [draft.team]);
    const savedTeamEnabled = Boolean(
      useAppStore((s) => s.settings.team?.enabled)
    );
    const snapshot = useAppStore((s) => s.teamSnapshot);
    const projects = useAppStore((s) => s.projects);
    const showToast = useUiStore((s) => s.showToast);

    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<GithubTestResult | null>(null);
    const [detectingId, setDetectingId] = useState(false);
    const [syncing, setSyncing] = useState(false);

    const patchTeam = useCallback(
      (patch: Partial<TeamOrchestrationSettings>) => {
        onChangeDraft((prev) => ({
          ...prev,
          team: {
            ...normalizeTeamSettings(prev.team),
            ...patch,
          },
        }));
      },
      [onChangeDraft]
    );

    const handleTestGithub = async () => {
      setTesting(true);
      setTestResult(null);
      try {
        const res = await testGithubAutoReviewConnection(
          team.github_host_override
        );
        setTestResult(res);
        if (res.ok) {
          showToast(
            `GitHub 연결 성공 (${res.latency_ms}ms · @${res.github_id ?? "ok"} · ${res.api_host ?? "github.com"} · 감시 레포 ${res.watched_repos_count}개)`,
            "success"
          );
        } else {
          const hostLabel = res.api_host ? ` (${res.api_host})` : "";
          showToast(
            `${res.error || "GitHub 연결 테스트 실패"}${hostLabel}`,
            "error"
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), "error");
      } finally {
        setTesting(false);
      }
    };

    const handleSyncNow = async () => {
      setSyncing(true);
      try {
        const snap = await pollGithubReviewsNow(false);
        useAppStore.getState().setTeamSnapshot(snap);
        showToast(
          `GitHub ETag 동기화 완료 (감시 레포 ${snap.watched_repos.length}개 · 304 절약 ${snap.etag_hit_count}회)`,
          "info",
          2200
        );
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setSyncing(false);
      }
    };

    const handleDetectGithubId = async () => {
      setDetectingId(true);
      try {
        const id = await detectTeamGithubId(team.github_host_override);
        patchTeam({ github_id_override: id });
        showToast(`GitHub ID 감지됨: @${id}`, "success");
      } catch (err) {
        showToast(
          `GitHub ID 감지 실패: ${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      } finally {
        setDetectingId(false);
      }
    };

    const statusState = snapshot?.state ?? (team.enabled ? "active" : "disabled");
    const statusBadgeColor =
      statusState === "active"
        ? "var(--ready-fg)"
        : statusState === "paused"
        ? "var(--warn-fg)"
        : statusState === "error"
        ? "var(--action-fg)"
        : "var(--text-muted)";

    const statusBadgeBg =
      statusState === "active"
        ? "var(--ready-soft)"
        : statusState === "paused"
        ? "var(--warn-soft)"
        : statusState === "error"
        ? "var(--action-soft)"
        : "var(--pill-bg)";

    const suggestedHost =
      team.github_host_override.trim() ||
      (testResult?.api_host && testResult.api_host !== "github.com"
        ? testResult.api_host
        : "github.sec.samsung.net");

    return (
      <div className="space-y-4">
        {/* Live GitHub ETag Auto-Review Banner */}
        <div
          className="rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <GitPullRequest
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className="text-xs font-bold"
                  style={{ color: "var(--text-primary)" }}
                >
                  GitHub PR Auto-Review (ETag Polling)
                </span>
                <span
                  className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full"
                  style={{ background: statusBadgeBg, color: statusBadgeColor }}
                >
                  {statusState}
                </span>
                {snapshot?.enabled && (
                  <span
                    className="text-[11px] font-mono-code"
                    style={{ color: "var(--text-muted)" }}
                  >
                    감시 레포 {snapshot.watched_repos.length}개 · ETag 304{" "}
                    {snapshot.etag_hit_count}회
                    {snapshot.rate_limit_remaining != null
                      ? ` · 잔여 API ${snapshot.rate_limit_remaining}`
                      : ""}
                  </span>
                )}
              </div>
              <div
                className="text-[11px] mt-0.5 truncate"
                style={{ color: "var(--text-muted)" }}
              >
                {snapshot?.last_error
                  ? snapshot.last_error
                  : snapshot?.github_id
                  ? `내 계정: @${snapshot.github_id} · ${snapshot.poll_interval_secs}초 주기 조건부 폴링 (개발망·업무망 공통 지원)`
                  : "활성화 후 Save Settings를 누르면 Zen 상단에 Reviews 메뉴가 열리고 GitHub ETag 자동 리뷰가 시작됩니다."}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {savedTeamEnabled && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncNow()}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <RefreshCw
                  className={`w-3 h-3 ${syncing ? "animate-spin" : ""}`}
                />
                Sync Now
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={team.enabled}
              onClick={() => patchTeam({ enabled: !team.enabled })}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
              style={{
                background: team.enabled ? "var(--accent)" : "var(--pill-bg)",
                color: team.enabled ? "#ffffff" : "var(--text-muted)",
                border: "1px solid var(--pill-border)",
              }}
            >
              {team.enabled ? "Enabled" : "Disabled"}
            </button>
          </div>
        </div>

        {/* Section 1: GitHub Identity & ETag Polling */}
        <div
          className="rounded-2xl p-3.5 space-y-3"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <PlugZap
                className="w-3.5 h-3.5"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="font-bold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                1. GitHub / GHE 계정 & ETag 폴링 설정
              </span>
            </div>
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTestGithub()}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              {testing ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <PlugZap className="w-3 h-3" />
              )}
              Test GitHub Auth
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                GitHub / GHE Host (선택)
              </span>
              <input
                type="text"
                value={team.github_host_override}
                onChange={(e) =>
                  patchTeam({ github_host_override: e.target.value })
                }
                placeholder="비우면 자동 감지 (예: github.sec.samsung.net)"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span
                  className="text-[11px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  GitHub / GHE ID
                </span>
                <button
                  type="button"
                  disabled={detectingId}
                  onClick={() => void handleDetectGithubId()}
                  className="text-[10px] font-semibold hover:underline cursor-pointer"
                  style={{ color: "var(--accent)" }}
                >
                  {detectingId ? "감지 중..." : "gh 자동 감지"}
                </button>
              </div>
              <input
                type="text"
                value={team.github_id_override}
                onChange={(e) =>
                  patchTeam({ github_id_override: e.target.value })
                }
                placeholder={snapshot?.github_id || "비우면 gh 자동 감지"}
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </div>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                ETag 폴링 주기 (초 · 30~300)
              </span>
              <input
                type="number"
                min={30}
                max={300}
                step={10}
                value={team.poll_interval_secs}
                onChange={(e) =>
                  patchTeam({ poll_interval_secs: Number(e.target.value) })
                }
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span
              className="text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              활성화 시점 이후 `jjdr`로 요청받은 PR만 자동 리뷰합니다 (활성화 이전·GitHub 웹 수동 지정 PR 자동 제외 · Fork 레포 upstream 자동 감지).
            </span>

            <button
              type="button"
              onClick={() =>
                patchTeam({ auto_review_paused: !team.auto_review_paused })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
              style={{
                background: team.auto_review_paused
                  ? "var(--warn-soft)"
                  : "var(--ready-soft)",
                color: team.auto_review_paused
                  ? "var(--warn-fg)"
                  : "var(--ready-fg)",
                border: "1px solid var(--pill-border)",
              }}
            >
              {team.auto_review_paused ? (
                <>
                  <PauseCircle className="w-3.5 h-3.5" />
                  Auto-Review PAUSED (수신 중지)
                </>
              ) : (
                <>
                  <PlayCircle className="w-3.5 h-3.5" />
                  Auto-Review ACTIVE
                </>
              )}
            </button>
          </div>

          {testResult && (
            <div
              className="rounded-xl px-3 py-2 text-[11px] font-mono-code space-y-1"
              style={{
                background: testResult.ok
                  ? "var(--ready-soft)"
                  : "var(--action-soft)",
                color: testResult.ok ? "var(--ready-fg)" : "var(--action-fg)",
              }}
            >
              <div>
                {testResult.ok
                  ? `OK · @${testResult.github_id ?? "unknown"} (${testResult.api_host}) · ${testResult.latency_ms}ms · 감시 레포 ${testResult.watched_repos_count}개${
                      testResult.rate_limit_remaining != null
                        ? ` · RateLimit ${testResult.rate_limit_remaining}`
                        : ""
                    }`
                  : `FAIL (${testResult.api_host ?? "unknown"}) · ${testResult.error}`}
              </div>
              {!testResult.ok && isAuthTokenError(testResult.error) && (
                <div className="text-[10.5px] opacity-90">
                  팁: 사내 GHE를 사용 중이라면 위 Host에{" "}
                  <span className="underline">{suggestedHost}</span>를 입력하거나,
                  터미널에서{" "}
                  <code>gh auth login --hostname {suggestedHost}</code>를 실행해
                  주세요.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Section 2: Ephemeral Worker AI / Model / Fallback & Concurrency Caps */}
        <TeamWorkerAiSection
          primaryAgent={team.primary_agent}
          primaryModel={team.primary_model}
          fallbackAgent={team.fallback_agent}
          fallbackModel={team.fallback_model}
          rereviewModelTiers={team.rereview_model_tiers}
          globalMaxAutoReviewWorkers={team.global_max_auto_review_workers}
          perProjectMaxWorkers={team.per_project_max_workers}
          ackTeardownMode={team.ack_teardown_mode}
          onPatchTeam={patchTeam}
        />

        {/* Section 3 & 4: Pre-defined Review & Re-Review Prompts + Local Reject Rules */}
        <TeamPromptAndFilterSection
          reviewPromptTemplate={team.review_prompt_template}
          rereviewPromptTemplate={team.rereview_prompt_template}
          rejectExcludedLabels={team.reject_excluded_labels}
          rejectExcludedBranches={team.reject_excluded_branches}
          rejectAllowedAuthors={team.reject_allowed_authors}
          rejectBlockedAuthors={team.reject_blocked_authors}
          rejectDisabledProjectIds={team.reject_disabled_project_ids}
          rejectMaxQueueSize={team.reject_max_queue_size}
          projects={projects}
          onPatchTeam={patchTeam}
        />

        {/* Section 5: On-demand Auto-Review Diagnostics Ring Buffer */}
        <TeamDiagnosticsSection />
      </div>
    );
  }
);
