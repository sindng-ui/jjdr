import React from "react";
import { AlertTriangle, CheckCircle2, Clock, Server, Terminal, XCircle } from "lucide-react";
import type { GithubTestResult } from "../../types/domain";

interface GithubPreflightResultBoxProps {
  result: GithubTestResult;
  suggestedHost?: string;
  currentHostOverride?: string;
  onSelectHost?: (host: string) => void;
  compact?: boolean;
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

const TIER_LABELS: Record<string, string> = {
  high: "고급",
  medium: "중급",
  low: "하급",
};

/**
 * Shared Zero-Blur pre-flight diagnostics card rendered after `[Test GitHub Auth]` / `[연결 테스트]`
 * in both Full Settings and Review-Only Connection Tab.
 * Surfaces GitHub auth, server clock skew, 3-Tier CLI availability, and Zero-Project cache health.
 */
export const GithubPreflightResultBox = React.memo(
  function GithubPreflightResultBox({
    result,
    suggestedHost,
    currentHostOverride,
    onSelectHost,
    compact = false,
  }: GithubPreflightResultBoxProps) {
    const skewSecs = result.server_clock_skew_secs ?? null;
    const hasSignificantSkew = skewSecs !== null && Math.abs(skewSecs) >= 5;
    const cliChecks = result.cli_checks ?? [];
    const missingCliCount = cliChecks.filter((c) => !c.available).length;
    const originIssues = result.repoless_cache_origin_issues ?? 0;
    const authHosts = result.authenticated_hosts ?? [];
    const hasMultiHosts = authHosts.length >= 2;
    const normalizedOverride = currentHostOverride?.trim().toLowerCase() ?? "";

    return (
      <div
        className={`rounded-xl ${
          compact ? "px-2.5 py-2 text-[10.5px]" : "px-3 py-2.5 text-[11px]"
        } font-mono-code space-y-2`}
        style={{
          background: result.ok ? "var(--ready-soft)" : "var(--action-soft)",
          color: result.ok ? "var(--ready-fg)" : "var(--action-fg)",
        }}
      >
        <div>
          {result.ok
            ? `OK · @${result.github_id ?? "unknown"} (${result.api_host ?? "github.com"}) · ${result.latency_ms}ms · 감시 레포 ${result.watched_repos_count}개${
                result.rate_limit_remaining != null
                  ? ` · RateLimit ${result.rate_limit_remaining}`
                  : ""
              }`
            : `FAIL (${result.api_host ?? "unknown"}) · ${result.error}`}
        </div>

        {!result.ok && suggestedHost && isAuthTokenError(result.error) && (
          <div className="text-[10.5px] opacity-90">
            팁: 사내 GHE를 사용 중이라면 위 Host에{" "}
            <span className="underline">{suggestedHost}</span>를 입력하거나,
            터미널에서 <code>gh auth login --hostname {suggestedHost}</code>를
            실행해 주세요.
          </div>
        )}

        {/* Pre-flight: Multi-Host Detection + Clock Skew + 3-Tier CLI Availability + Zero-Project Cache Health */}
        {(hasMultiHosts || skewSecs !== null || cliChecks.length > 0 || originIssues > 0) && (
          <div
            className="pt-1.5 space-y-1.5 font-sans"
            style={{ borderTop: "1px solid var(--divider)" }}
          >
            {hasMultiHosts && (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className="inline-flex items-center gap-1 text-[10px] font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Server className="w-3 h-3 shrink-0" />
                    감지된 gh 호스트({authHosts.length}):
                  </span>
                  {authHosts.map((host) => {
                    const isCurrent =
                      result.api_host?.toLowerCase() === host.toLowerCase();
                    const isOverridden =
                      normalizedOverride === host.toLowerCase();
                    return onSelectHost ? (
                      <button
                        key={host}
                        type="button"
                        onClick={() => onSelectHost(host)}
                        title={`클릭하여 대표 GitHub Host를 ${host}로 지정`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-code font-semibold cursor-pointer"
                        style={
                          isCurrent || isOverridden
                            ? {
                                background: "var(--card-bg)",
                                border: "1px solid var(--accent-border)",
                                color: "var(--accent)",
                              }
                            : {
                                background: "var(--card-bg)",
                                border: "1px solid var(--divider)",
                                color: "var(--text-secondary)",
                              }
                        }
                      >
                        <span>{host}</span>
                        {isCurrent && <span>(연결됨)</span>}
                      </button>
                    ) : (
                      <span
                        key={host}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono-code font-semibold"
                        style={{
                          background: "var(--card-bg)",
                          border: "1px solid var(--divider)",
                          color: isCurrent
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {host}
                      </span>
                    );
                  })}
                </div>
                <div
                  className="text-[10px] leading-snug"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {normalizedOverride
                    ? "대표 Host가 수동 고정되었습니다. 등록된 로컬 프로젝트 레포는 각 레포의 호스트별로 양쪽 모두 자동 리뷰됩니다."
                    : "호스트가 2개 이상 로그인되어 있습니다. 다른 호스트를 기본으로 쓰려면 위 호스트 칩을 클릭 후 저장하세요. (등록된 프로젝트는 양쪽 호스트 모두 동시 리뷰됩니다)"}
                </div>
              </div>
            )}
            {skewSecs !== null && (
              <div
                className="flex items-center gap-1.5 text-[10.5px]"
                style={{
                  color: hasSignificantSkew
                    ? "var(--warn-fg)"
                    : "var(--text-secondary)",
                }}
              >
                <Clock className="w-3 h-3 shrink-0" />
                <span>
                  {hasSignificantSkew
                    ? `PC 시계 오차 ${skewSecs > 0 ? `+${skewSecs}` : skewSecs}초 감지 (서버 시계 자동 보정 적용 중)`
                    : `GitHub 서버 시계 동기화 정상 (${skewSecs === 0 ? "0초" : `${skewSecs > 0 ? "+" : ""}${skewSecs}초`})`}
                </span>
              </div>
            )}

            {cliChecks.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-semibold"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Terminal className="w-3 h-3" />
                  AI CLI:
                </span>
                {cliChecks.map((item) => (
                  <span
                    key={`${item.tier}-${item.agent}`}
                    title={item.detail ?? item.agent}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-mono-code font-semibold"
                    style={
                      item.available
                        ? {
                            background: "var(--card-bg)",
                            border: "1px solid var(--ready-border)",
                            color: "var(--ready-fg)",
                          }
                        : {
                            background: "var(--action-soft)",
                            border: "1px solid var(--action-border)",
                            color: "var(--action-fg)",
                          }
                    }
                  >
                    {item.available ? (
                      <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                    ) : (
                      <XCircle className="w-2.5 h-2.5 shrink-0" />
                    )}
                    <span>
                      {TIER_LABELS[item.tier] ?? item.tier}:{item.agent}
                    </span>
                  </span>
                ))}
                {missingCliCount > 0 && (
                  <span
                    className="text-[10px] font-medium"
                    style={{ color: "var(--action-fg)" }}
                  >
                    (PATH에 없는 CLI {missingCliCount}개 — 모델 설정 확인 필요)
                  </span>
                )}
              </div>
            )}

            {originIssues > 0 && (
              <div
                className="flex items-center gap-1.5 text-[10.5px]"
                style={{ color: "var(--warn-fg)" }}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>
                  Zero-Project 캐시 {originIssues}개에 origin 리모트 누락 감지
                  (다음 자동 리뷰 실행 시 자동 복구됩니다)
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
