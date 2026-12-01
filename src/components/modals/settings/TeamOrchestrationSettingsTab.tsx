import React, { useMemo, useState } from "react";
import {
  GitPullRequest,
  Loader2,
  PauseCircle,
  PlayCircle,
  PlugZap,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
} from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useUiStore } from "../../../store/useUiStore";
import {
  detectTeamGithubId,
  pollGithubReviewsNow,
  testGithubAutoReviewConnection,
} from "../../../services/tauriBridge";
import { AGENT_OPTIONS } from "../../../utils/agents";
import {
  DEFAULT_AUTO_REVIEW_PROMPT,
  formatAutoReviewCommandPreview,
  formatCsvTokens,
  normalizeTeamSettings,
  parseCsvTokens,
  REVIEW_PROMPT_VARIABLES,
} from "../../../utils/teamSettings";
import type {
  AppSettings,
  GithubTestResult,
  TeamOrchestrationSettings,
} from "../../../types/domain";

interface TeamOrchestrationSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

export const TeamOrchestrationSettingsTab = React.memo(
  function TeamOrchestrationSettingsTab({
    draft,
    onChangeDraft,
  }: TeamOrchestrationSettingsTabProps) {
    const team = normalizeTeamSettings(draft.team);
    const savedTeamEnabled = Boolean(useAppStore((s) => s.settings.team?.enabled));
    const snapshot = useAppStore((s) => s.teamSnapshot);
    const projects = useAppStore((s) => s.projects);
    const showToast = useUiStore((s) => s.showToast);

    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState<GithubTestResult | null>(null);
    const [detectingId, setDetectingId] = useState(false);
    const [syncing, setSyncing] = useState(false);

    // Local text mirrors for CSV fields so users can type trailing commas smoothly
    const [labelsText, setLabelsText] = useState(() =>
      formatCsvTokens(team.reject_excluded_labels)
    );
    const [branchesText, setBranchesText] = useState(() =>
      formatCsvTokens(team.reject_excluded_branches)
    );
    const [allowedText, setAllowedText] = useState(() =>
      formatCsvTokens(team.reject_allowed_authors)
    );
    const [blockedText, setBlockedText] = useState(() =>
      formatCsvTokens(team.reject_blocked_authors)
    );

    const patchTeam = (patch: Partial<TeamOrchestrationSettings>) => {
      onChangeDraft((prev) => ({
        ...prev,
        team: {
          ...normalizeTeamSettings(prev.team),
          ...patch,
        },
      }));
    };

    const handleTestGithub = async () => {
      setTesting(true);
      setTestResult(null);
      try {
        const res = await testGithubAutoReviewConnection();
        setTestResult(res);
        if (res.ok) {
          showToast(
            `GitHub 연결 성공 (${res.latency_ms}ms · @${res.github_id ?? "ok"} · 감시 레포 ${res.watched_repos_count}개)`,
            "success"
          );
        } else {
          showToast(res.error || "GitHub 연결 테스트 실패", "error");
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
        const id = await detectTeamGithubId();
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

    const toggleDisabledProject = (projectId: string) => {
      const set = new Set(team.reject_disabled_project_ids);
      if (set.has(projectId)) set.delete(projectId);
      else set.add(projectId);
      patchTeam({ reject_disabled_project_ids: Array.from(set) });
    };

    const appendPromptToken = (token: string) => {
      const sep =
        team.review_prompt_template.endsWith(" ") ||
        team.review_prompt_template.endsWith("\n")
          ? ""
          : " ";
      patchTeam({
        review_prompt_template: `${team.review_prompt_template}${sep}${token}`,
      });
    };

    const effectiveCmdPreview = useMemo(
      () => formatAutoReviewCommandPreview(team.primary_agent, team.primary_model),
      [team.primary_agent, team.primary_model]
    );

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

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                자동 수신 최근 기준 (시간 · 1~168)
              </span>
              <input
                type="number"
                min={1}
                max={168}
                value={team.initial_lookback_hours}
                onChange={(e) =>
                  patchTeam({ initial_lookback_hours: Number(e.target.value) })
                }
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              `gh auth login` 토큰을 재사용하며 변경 없는 레포는 HTTP 304로 API 한도를 소모하지 않습니다. Fork 레포도 upstream 자동 감지됩니다.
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
              className="rounded-xl px-3 py-2 text-[11px] font-mono-code"
              style={{
                background: testResult.ok
                  ? "var(--ready-soft)"
                  : "var(--action-soft)",
                color: testResult.ok ? "var(--ready-fg)" : "var(--action-fg)",
              }}
            >
              {testResult.ok
                ? `OK · @${testResult.github_id ?? "unknown"} (${testResult.api_host}) · ${testResult.latency_ms}ms · 감시 레포 ${testResult.watched_repos_count}개${
                    testResult.rate_limit_remaining != null
                      ? ` · RateLimit ${testResult.rate_limit_remaining}`
                      : ""
                  }`
                : `FAIL · ${testResult.error}`}
            </div>
          )}
        </div>

        {/* Section 2: Ephemeral Worker AI / Model / Fallback & Concurrency Caps */}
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
                value={team.primary_agent}
                onChange={(e) => patchTeam({ primary_agent: e.target.value })}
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
                value={team.primary_model}
                onChange={(e) => patchTeam({ primary_model: e.target.value })}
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
                value={team.fallback_agent}
                onChange={(e) => patchTeam({ fallback_agent: e.target.value })}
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
                value={team.fallback_model}
                onChange={(e) => patchTeam({ fallback_model: e.target.value })}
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
                value={team.global_max_auto_review_workers}
                onChange={(e) =>
                  patchTeam({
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
                value={team.per_project_max_workers}
                onChange={(e) =>
                  patchTeam({ per_project_max_workers: Number(e.target.value) })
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
                value={team.ack_teardown_mode}
                onChange={(e) =>
                  patchTeam({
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

        {/* Section 3: Pre-defined Review Prompt */}
        <div
          className="rounded-2xl p-3.5 space-y-2.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <span
                className="font-bold text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                3. Pre-defined 자동 리뷰 프롬프트 (스킬 호출 포함)
              </span>
              <p
                className="text-[11px] mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                PR 코멘트 등록과 `{"{{review_report_path}}"}` 저장 지침을 포함하면
                완료 후 내장 Markdown 뷰어로 1클릭 열람할 수 있습니다.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                patchTeam({ review_prompt_template: DEFAULT_AUTO_REVIEW_PROMPT })
              }
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <RotateCcw className="w-3 h-3" />
              기본값 복원
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {REVIEW_PROMPT_VARIABLES.map((v) => (
              <button
                key={v.token}
                type="button"
                onClick={() => appendPromptToken(v.token)}
                title={`${v.desc} 삽입`}
                className="px-2 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer"
                style={{
                  background: "var(--pill-bg)",
                  color: "var(--accent)",
                  border: "1px solid var(--pill-border)",
                }}
              >
                {v.token}
              </button>
            ))}
          </div>

          <textarea
            rows={5}
            value={team.review_prompt_template}
            onChange={(e) =>
              patchTeam({ review_prompt_template: e.target.value })
            }
            className="jjdr-input w-full px-3 py-2 rounded-xl font-mono-code text-[11px] leading-relaxed resize-y"
          />
        </div>

        {/* Section 4: Layer-2 Local Reject Rules */}
        <div
          className="rounded-2xl p-3.5 space-y-3"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center gap-1.5">
            <ShieldAlert
              className="w-3.5 h-3.5"
              style={{ color: "var(--warn-fg)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              4. 자동 리뷰 제외 조건 (로컬 필터 정책)
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                제외 라벨 (콤마 구분)
              </span>
              <input
                type="text"
                value={labelsText}
                onChange={(e) => {
                  setLabelsText(e.target.value);
                  patchTeam({
                    reject_excluded_labels: parseCsvTokens(e.target.value),
                  });
                }}
                placeholder="wip, no-ai-review, chore"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                제외 브랜치 패턴 (콤마 구분)
              </span>
              <input
                type="text"
                value={branchesText}
                onChange={(e) => {
                  setBranchesText(e.target.value);
                  patchTeam({
                    reject_excluded_branches: parseCsvTokens(e.target.value),
                  });
                }}
                placeholder="release/*, dependabot/*"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                허용 작성자 화이트리스트 (비우면 전체 허용)
              </span>
              <input
                type="text"
                value={allowedText}
                onChange={(e) => {
                  setAllowedText(e.target.value);
                  patchTeam({
                    reject_allowed_authors: parseCsvTokens(e.target.value),
                  });
                }}
                placeholder="alice, bob (선택)"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <label className="space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                차단 작성자 목록 (콤마 구분)
              </span>
              <input
                type="text"
                value={blockedText}
                onChange={(e) => {
                  setBlockedText(e.target.value);
                  patchTeam({
                    reject_blocked_authors: parseCsvTokens(e.target.value),
                  });
                }}
                placeholder="bot-user (선택)"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-[11px]">
              <span style={{ color: "var(--text-secondary)" }}>
                로컬 대기 큐 상한 (1~20)
              </span>
              <input
                type="number"
                min={1}
                max={20}
                value={team.reject_max_queue_size}
                onChange={(e) =>
                  patchTeam({ reject_max_queue_size: Number(e.target.value) })
                }
                className="jjdr-input w-20 px-2.5 py-1 rounded-xl font-mono-code text-xs"
              />
            </label>

            {projects.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  제외 프로젝트:
                </span>
                {projects.map((p) => {
                  const disabled = team.reject_disabled_project_ids.includes(
                    p.id
                  );
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => toggleDisabledProject(p.id)}
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer"
                      style={{
                        background: disabled
                          ? "var(--action-soft)"
                          : "var(--pill-bg)",
                        color: disabled
                          ? "var(--action-fg)"
                          : "var(--text-secondary)",
                        border: "1px solid var(--pill-border)",
                      }}
                    >
                      {disabled ? `✕ ${p.name}` : p.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
