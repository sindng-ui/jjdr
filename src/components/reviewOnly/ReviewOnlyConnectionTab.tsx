import React, { useCallback, useEffect, useState } from "react";
import {
  FolderGit2,
  GitBranch,
  HardDrive,
  Loader2,
  PlugZap,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type {
  GithubTestResult,
  ProjectConfig,
  RepolessCacheStats,
  RepolessCheckoutMode,
  TeamOrchestrationSettings,
  TeamReviewRole,
} from "../../types/domain";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  deleteProject,
  detectTeamGithubId,
  testGithubAutoReviewConnection,
} from "../../services/tauriBridge";
import {
  clearRepolessRepoCache,
  getRepolessCacheStats,
} from "../../services/tauriReviewOnlyBridge";
import { formatCacheBytes } from "../../utils/reviewOnlyLayout";
import {
  applyTeamReviewRolePatch,
  POLL_INTERVAL_PRESETS,
  resolveTeamReviewRole,
} from "../../utils/teamSettings";
import { GithubPreflightResultBox } from "../team/GithubPreflightResultBox";
import { TeamReviewRoleControl } from "../team/TeamReviewRoleControl";

interface ReviewOnlyConnectionTabProps {
  team: TeamOrchestrationSettings;
  projects: ProjectConfig[];
  onPatchTeam: (patch: Partial<TeamOrchestrationSettings>) => void;
}

/**
 * Compact Connection, Watched Remote Repos, Zero-Project Strategy & Optional Local Repos tab.
 */
export const ReviewOnlyConnectionTab = React.memo(
  function ReviewOnlyConnectionTab({
    team,
    projects,
    onPatchTeam,
  }: ReviewOnlyConnectionTabProps) {
    const showToast = useUiStore((s) => s.showToast);
    const setProjectModalProject = useUiStore((s) => s.setProjectModalProject);
    const setProjects = useAppStore((s) => s.setProjects);
    const snapshot = useAppStore((s) => s.teamSnapshot);

    const [testing, setTesting] = useState(false);
    const [detecting, setDetecting] = useState(false);
    const [testResult, setTestResult] = useState<GithubTestResult | null>(null);
    const [repoDraft, setRepoDraft] = useState("");
    const [cacheStats, setCacheStats] = useState<RepolessCacheStats | null>(null);
    const [clearingCache, setClearingCache] = useState(false);

    const loadCacheStats = useCallback(async () => {
      const stats = await getRepolessCacheStats().catch(() => null);
      if (stats) setCacheStats(stats);
    }, []);

    useEffect(() => {
      void loadCacheStats();
    }, [loadCacheStats]);

    const handleSelectPreflightHost = useCallback(
      (host: string) => {
        onPatchTeam({ github_host_override: host });
      },
      [onPatchTeam]
    );

    const handleTest = async () => {
      setTesting(true);
      setTestResult(null);
      try {
        const res = await testGithubAutoReviewConnection(
          team.github_host_override
        );
        setTestResult(res);
        showToast(
          res.ok
            ? `GitHub 연결 성공 (@${res.github_id ?? "ok"} · ${res.latency_ms}ms)`
            : `연결 실패: ${res.error || "auth error"}`,
          res.ok ? "success" : "error"
        );
      } catch (err) {
        showToast(String(err), "error");
      } finally {
        setTesting(false);
      }
    };

    const handleDetectId = async () => {
      setDetecting(true);
      try {
        const id = await detectTeamGithubId(team.github_host_override);
        onPatchTeam({ github_id_override: id });
        showToast(`GitHub ID 감지됨: @${id}`, "success");
      } catch (err) {
        showToast(`ID 감지 실패: ${String(err)}`, "error");
      } finally {
        setDetecting(false);
      }
    };

    const watchedList = team.watched_repo_urls ?? [];

    const handleAddWatchedRepo = (e: React.FormEvent) => {
      e.preventDefault();
      const cleaned = repoDraft.trim();
      if (!cleaned) return;
      if (
        watchedList.some((r) => r.toLowerCase() === cleaned.toLowerCase())
      ) {
        setRepoDraft("");
        return;
      }
      onPatchTeam({
        watched_repo_urls: [...watchedList, cleaned].slice(0, 32),
      });
      setRepoDraft("");
    };

    const handleRemoveWatchedRepo = (target: string) => {
      onPatchTeam({
        watched_repo_urls: watchedList.filter((r) => r !== target),
      });
    };

    const handleClearCache = async () => {
      setClearingCache(true);
      try {
        const removed = await clearRepolessRepoCache();
        await loadCacheStats();
        showToast(
          removed > 0
            ? `유휴 리뷰 캐시 ${removed}개 삭제 완료`
            : "삭제할 유휴 캐시가 없습니다",
          "info",
          1800
        );
      } catch (err) {
        showToast(`캐시 정리 실패: ${String(err)}`, "error");
      } finally {
        setClearingCache(false);
      }
    };

    const handleDeleteProject = async (proj: ProjectConfig) => {
      try {
        const next = await deleteProject(proj.id);
        setProjects(next);
        showToast(`로컬 프로젝트 '${proj.name}' 제거됨`, "info", 1500);
      } catch (err) {
        showToast(`삭제 실패: ${String(err)}`, "error");
      }
    };

    const checkoutMode: RepolessCheckoutMode =
      team.repoless_checkout_mode === "gh_only" ? "gh_only" : "shallow_clone";
    const reviewRole = resolveTeamReviewRole(team);
    const pausedFlag = team.auto_review_paused;
    const enabledSinceMs = team.enabled_since_ms ?? null;
    const handleSelectRole = useCallback(
      (nextRole: TeamReviewRole) => {
        onPatchTeam(
          applyTeamReviewRolePatch(
            nextRole,
            { auto_review_paused: pausedFlag, enabled_since_ms: enabledSinceMs },
            Date.now()
          )
        );
      },
      [onPatchTeam, pausedFlag, enabledSinceMs]
    );

    return (
      <div className="space-y-3 text-xs">
        {/* 1. GitHub / GHE Connection */}
        <section
          className="rounded-2xl p-3.5 space-y-3"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-bold text-xs inline-flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <PlugZap className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              GitHub / GHE 연결
            </span>
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTest()}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              {testing ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <PlugZap className="w-3 h-3" />
              )}
              <span>연결 테스트</span>
            </button>
          </div>

          <div className="space-y-2">
            <label className="block space-y-1">
              <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                GitHub / GHE Host (비우면 자동 감지)
              </span>
              <input
                type="text"
                value={team.github_host_override}
                onChange={(e) =>
                  onPatchTeam({ github_host_override: e.target.value })
                }
                placeholder="예: github.sec.samsung.net"
                className="jjdr-input w-full px-3 py-1.5 rounded-xl font-mono-code text-xs"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    GitHub ID
                  </span>
                  <button
                    type="button"
                    disabled={detecting}
                    onClick={() => void handleDetectId()}
                    className="text-[10px] font-semibold hover:underline cursor-pointer"
                    style={{ color: "var(--accent)" }}
                  >
                    {detecting ? "감지 중..." : "gh 감지"}
                  </button>
                </div>
                <input
                  type="text"
                  value={team.github_id_override}
                  onChange={(e) =>
                    onPatchTeam({ github_id_override: e.target.value })
                  }
                  placeholder={snapshot?.github_id || "자동 감지"}
                  className="jjdr-input w-full px-2.5 py-1.5 rounded-xl font-mono-code text-xs"
                />
              </div>

              <div className="space-y-1">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  ETag 폴링 (30~600초)
                </span>
                <input
                  type="number"
                  min={30}
                  max={600}
                  step={10}
                  value={team.poll_interval_secs}
                  onChange={(e) =>
                    onPatchTeam({ poll_interval_secs: Number(e.target.value) })
                  }
                  className="jjdr-input w-full px-2.5 py-1.5 rounded-xl font-mono-code text-xs"
                />
                <div className="flex items-center gap-1 flex-wrap pt-0.5">
                  {POLL_INTERVAL_PRESETS.map((p) => (
                    <button
                      key={p.secs}
                      type="button"
                      onClick={() => onPatchTeam({ poll_interval_secs: p.secs })}
                      className="px-1.5 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer"
                      style={
                        team.poll_interval_secs === p.secs
                          ? {
                              background: "var(--accent-soft)",
                              border: "1px solid var(--accent-border)",
                              color: "var(--accent)",
                            }
                          : {
                              background: "var(--pill-bg)",
                              border: "1px solid var(--divider)",
                              color: "var(--text-muted)",
                            }
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {testResult && (
            <GithubPreflightResultBox
              result={testResult}
              suggestedHost={team.github_host_override.trim() || undefined}
              currentHostOverride={team.github_host_override}
              onSelectHost={handleSelectPreflightHost}
              compact
            />
          )}

          <div
            className="pt-2 space-y-1.5"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div
              className="text-[11px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              이 PC의 리뷰 역할 (2대 PC 분리 운용)
            </div>
            <TeamReviewRoleControl
              variant="cards"
              compact
              role={reviewRole}
              onSelectRole={handleSelectRole}
            />
          </div>
        </section>

        {/* 2. Zero-Project Remote Watched Repos + Checkout Strategy */}
        <section
          className="rounded-2xl p-3.5 space-y-2.5"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="space-y-0.5">
            <div
              className="font-bold text-xs inline-flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <GitBranch className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              루트 프로젝트 없이 감시할 GitHub 레포 (선택)
            </div>
            <p className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
              로컬 폴더가 없어도 GitHub 자동 탐색으로 PR이 감지되며, 자주 쓰는{" "}
              <code className="font-mono-code">owner/repo</code>를 추가하면 ETag 304로 더 빠르게 동기화됩니다.
            </p>
          </div>

          <form onSubmit={handleAddWatchedRepo} className="flex items-center gap-1.5">
            <input
              type="text"
              value={repoDraft}
              onChange={(e) => setRepoDraft(e.target.value)}
              placeholder="owner/repo 또는 https://github.com/owner/repo"
              className="jjdr-input flex-1 min-w-0 px-2.5 py-1.5 rounded-xl font-mono-code text-[11px]"
            />
            <button
              type="submit"
              disabled={!repoDraft.trim()}
              className="jjdr-primary-btn h-8 px-2.5 rounded-xl inline-flex items-center gap-1 text-[11px] font-bold cursor-pointer disabled:opacity-40 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>추가</span>
            </button>
          </form>

          {watchedList.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {watchedList.map((repo) => (
                <span
                  key={repo}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-mono-code"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--divider)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <span>{repo}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveWatchedRepo(repo)}
                    className="hover:opacity-100 opacity-70 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Zero-Project Checkout Mode */}
          <div
            className="pt-2 space-y-2"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            <div className="text-[11px] font-semibold" style={{ color: "var(--text-primary)" }}>
              로컬 프로젝트가 없을 때 자동 리뷰 방식
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  {
                    id: "shallow_clone",
                    title: "자동 얕은 클론 (권장)",
                    desc: "전체 코드 탐색 · 캐시 자동 관리",
                  },
                  {
                    id: "gh_only",
                    title: "클론 없이 gh 전용",
                    desc: "디스크 0 · gh pr diff 기반",
                  },
                ] as const
              ).map((opt) => {
                const active = checkoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onPatchTeam({ repoless_checkout_mode: opt.id })
                    }
                    className="text-left rounded-xl p-2 cursor-pointer transition-colors"
                    style={{
                      background: active ? "var(--accent-soft)" : "var(--card-bg)",
                      border: `1px solid ${
                        active ? "var(--accent)" : "var(--divider)"
                      }`,
                    }}
                  >
                    <div
                      className="text-[11px] font-bold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {opt.title}
                    </div>
                    <div
                      className="text-[10px] mt-0.5"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>

            {cacheStats && (
              <div className="flex items-center justify-between gap-2 text-[10.5px] pt-0.5">
                <span
                  className="inline-flex items-center gap-1 font-mono-code"
                  style={{ color: "var(--text-muted)" }}
                >
                  <HardDrive className="w-3 h-3" />
                  캐시 레포 {cacheStats.repo_count}개 ·{" "}
                  {formatCacheBytes(cacheStats.total_bytes)}
                </span>
                <button
                  type="button"
                  disabled={clearingCache || cacheStats.repo_count === 0}
                  onClick={() => void handleClearCache()}
                  className="jjdr-pill px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {clearingCache ? "정리 중..." : "캐시 비우기"}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* 3. Optional Local Root Projects */}
        <section
          className="rounded-2xl p-3.5 space-y-2"
          style={{
            background: "var(--input-bg)",
            border: "1px solid var(--input-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-bold text-xs inline-flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <FolderGit2 className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
              로컬 프로젝트 ({projects.length} · 선택)
            </span>
            <button
              type="button"
              onClick={() => setProjectModalProject("new")}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10.5px] font-semibold cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <Plus className="w-3 h-3" />
              <span>로컬 폴더 추가</span>
            </button>
          </div>
          {projects.length === 0 ? (
            <div className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
              등록된 로컬 프로젝트가 없습니다. 로컬 클론이 이미 있다면 추가 시 더 빠르게 워크트리를 생성합니다.
            </div>
          ) : (
            <div className="space-y-1">
              {projects.map((p) => (
                <div
                  key={p.id}
                  className="rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--divider)",
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ background: p.color }}
                      />
                      <span
                        className="text-[11px] font-semibold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {p.name}
                      </span>
                    </div>
                    <div
                      className="text-[10px] font-mono-code truncate"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {p.repo_path}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteProject(p)}
                    title="프로젝트 제거"
                    className="p-1 rounded-full hover:bg-black/15 cursor-pointer shrink-0"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }
);
