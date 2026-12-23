import type { TeamDiagnosticEvent } from "../types/domain";

export type DiagnosticHintTone = "error" | "warn" | "info" | "ok";

export interface DiagnosticHint {
  title: string;
  guide: string;
  tone: DiagnosticHintTone;
}

export interface DiagnosticsSummaryContext {
  enabled: boolean;
  state: string | null;
  githubId: string | null;
  hostOverride: string;
  idOverride: string;
  watchedRepos: string[];
  rateLimitRemaining: number | null;
  etagHits: number;
  lastError: string | null;
}

const UNATHENTICATED_IP_RL_RE =
  /rate limit exceeded for \d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|limit\s*[:=]\s*60/i;
const HOST_TAG_RE = /(?:^|[:|\[\s])host=([^\s|\]]+)/i;
const GH_HOSTS_TAG_RE = /(?:^|[:|\s])gh_hosts=([^\s|]+)/i;

/**
 * Extract unique hostnames from normalized `host/owner/repo` entries while preserving order.
 */
export function extractDistinctWatchedHosts(watchedRepos: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const repo of watchedRepos) {
    const slashIdx = repo.indexOf("/");
    const rawHost = (slashIdx > 0 ? repo.slice(0, slashIdx) : repo).trim().toLowerCase();
    if (!rawHost || seen.has(rawHost)) continue;
    seen.add(rawHost);
    out.push(rawHost);
  }
  return out;
}

function extractHostFromDetail(detail: string): string | null {
  const m = HOST_TAG_RE.exec(detail);
  return m?.[1]?.trim() || null;
}

function extractGhHostsFromDetail(detail: string): string[] {
  const m = GH_HOSTS_TAG_RE.exec(detail);
  if (!m?.[1]) return [];
  const raw = m[1].trim();
  if (!raw || raw.toLowerCase() === "none") return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Translate raw backend diagnostic reason/detail into an actionable Korean cause & fix hint.
 */
export function resolveDiagnosticHint(
  ev: Pick<TeamDiagnosticEvent, "kind" | "reason" | "detail" | "repo_url">
): DiagnosticHint | null {
  const reason = (ev.reason || "").toLowerCase();
  const detail = ev.detail || "";
  const low = detail.toLowerCase();

  if (reason === "github_id_recovered") {
    return {
      title: "GitHub ID 감지 복구 완료",
      guide: "현재 정상 연결되었습니다. 아래 이전 실패 로그는 과거 이력입니다.",
      tone: "ok",
    };
  }

  if (reason === "github_host_fallback") {
    return {
      title: "멀티 호스트 자동 폴백 전환",
      guide:
        "1순위 호스트가 응답하지 않아 다른 로그인 호스트로 자동 복구되었습니다. 설정에서 대표 GitHub Host를 지정해 두면 재시도 지연을 없앨 수 있습니다.",
      tone: "warn",
    };
  }

  if (reason === "github_id_detect_failed") {
    const host = extractHostFromDetail(detail);
    const ghHosts = extractGhHostsFromDetail(detail);

    if (low.includes("invalid_id_override=")) {
      return {
        title: "GitHub ID 입력 형식 오류",
        guide:
          "이메일(@ 포함)이나 공백 대신 순수 GitHub 로그인 ID(영문·숫자·-·_·.)만 입력하고 저장해 주세요.",
        tone: "error",
      };
    }

    if (low.includes("gh_hosts=none")) {
      return {
        title: "gh CLI 미로그인 상태",
        guide:
          "PowerShell에서 `gh auth login --hostname <사내GHE호스트>`로 로그인한 뒤 설정에서 연결 테스트를 실행해 주세요.",
        tone: "error",
      };
    }

    if (UNATHENTICATED_IP_RL_RE.test(detail)) {
      return {
        title: "비인증 공용 IP API 한도 초과 (시간당 60회)",
        guide:
          "토큰 없이 공용 IP로 요청되어 60회 제한에 걸렸습니다. `gh auth login --hostname <호스트>` 및 설정의 GitHub Host를 확인해 주세요.",
        tone: "error",
      };
    }

    if (low.includes("rate limit")) {
      return {
        title: "GitHub API Rate Limit 초과",
        guide:
          "계정 API 한도가 소진되어 자동 백오프 대기 중입니다. 설정에 GitHub ID를 직접 입력해 두면 ID 감지 호출을 생략합니다.",
        tone: "warn",
      };
    }

    if (low.includes("timed out") || low.includes("timeout")) {
      if (ghHosts.length >= 2) {
        return {
          title: `GitHub ID 감지 시간 초과 (다중 호스트 ${ghHosts.length}개 감지)`,
          guide: `감지된 호스트(${ghHosts.join(", ")}) 중 응답 지연이 발생했습니다. 설정에서 대표 GitHub Host와 ID를 직접 지정 후 저장해 주세요.`,
          tone: "error",
        };
      }
      return {
        title: host ? `GitHub ID 감지 시간 초과 (${host})` : "GitHub ID 감지 시간 초과",
        guide:
          "선택된 호스트의 응답이 느리거나 사내망/VPN/방화벽에서 지연되었습니다. 설정에서 사내 GHE Host와 ID를 직접 지정 후 저장해 주세요.",
        tone: "error",
      };
    }

    if (
      low.includes("401") ||
      low.includes("bad credentials") ||
      low.includes("no github auth token") ||
      low.includes("non-zero status")
    ) {
      const hostHint = host || "<사내GHE호스트>";
      return {
        title: "GitHub 인증 토큰 누락 또는 만료",
        guide: `터미널에서 \`gh auth login --hostname ${hostHint}\` 실행 후 설정에서 연결 테스트를 진행해 주세요.`,
        tone: "error",
      };
    }

    return {
      title: host ? `GitHub ID 감지 실패 (${host})` : "GitHub ID 감지 실패",
      guide:
        "설정에서 GitHub Host 및 ID를 직접 입력·저장하고 [Test GitHub Auth]로 인증 상태를 확인해 주세요.",
      tone: "error",
    };
  }

  if (reason === "open_pulls_fetch_failed") {
    if (UNATHENTICATED_IP_RL_RE.test(detail)) {
      return {
        title: "비인증 공용 IP 한도 초과 (60회/시간)",
        guide:
          "해당 레포 호스트에 토큰이 적용되지 않았습니다. `gh auth login --hostname <호스트>` 상태를 확인해 주세요.",
        tone: "error",
      };
    }
    if (low.includes("rate limit")) {
      return {
        title: "GitHub API Rate Limit 대기 중",
        guide: "할당량이 복구될 때까지 자동으로 폴링 주기를 늘려 대기합니다.",
        tone: "warn",
      };
    }
    if (
      low.includes("401") ||
      low.includes("bad credentials") ||
      low.includes("auth failed") ||
      low.includes("no github auth token")
    ) {
      return {
        title: "레포 호스트 인증 실패",
        guide:
          "이 레포의 호스트에 유효한 `gh` 토큰이 없습니다. `gh auth login --hostname <호스트>`로 로그인해 주세요.",
        tone: "error",
      };
    }
    if (low.includes("timed out") || low.includes("timeout")) {
      return {
        title: "GitHub API 응답 시간 초과",
        guide: "네트워크/VPN 또는 GHE 응답 지연입니다. 다음 폴링 주기에 자동 재시도합니다.",
        tone: "warn",
      };
    }
  }

  if (reason === "sparse_checkout_applied") {
    return {
      title: "대형 폴더 Sparse Checkout 자동 제외 적용",
      guide:
        "리뷰 워크트리 체크아웃 속도를 위해 대용량/지정 서브트리 폴더를 제외하고 생성했습니다. (메인 프로젝트 폴더에는 영향 없음)",
      tone: "info",
    };
  }

  if (reason === "worktree_fetch") {
    if (low.includes("timed out") || low.includes("timeout")) {
      if (low.includes("git fetch") || low.includes("shallow fetch")) {
        return {
          title: "PR Git Fetch 네트워크 시간 초과",
          guide:
            "원격 저장소에서 PR 커밋을 가져오는 중 네트워크/VPN 지연이 발생했습니다. 자동으로 지수 백오프 재시도합니다.",
          tone: "warn",
        };
      }
      return {
        title: "대형 레포 임시 워크트리 체크아웃 시간 초과",
        guide:
          "파일 수가 많은 레포에서 체크아웃 중 Windows 백신/DRM 실시간 검사 또는 디스크 I/O 지연이 발생했습니다. 자동 재시도되며, 반복 시 백신 예외 폴더 설정을 권장합니다.",
        tone: "warn",
      };
    }
    if (
      low.includes("authentication failed") ||
      low.includes("terminal prompts disabled") ||
      low.includes("could not read username") ||
      low.includes("could not read password")
    ) {
      return {
        title: "로컬 Git 원격 저장소 인증 실패",
        guide:
          "Git 자격증명이 만료되었거나 대화형 로그인을 요구했습니다. 터미널에서 해당 프로젝트의 `git fetch`를 1회 실행해 인증을 갱신해 주세요.",
        tone: "error",
      };
    }
    if (low.includes("index.lock") || low.includes("another git process")) {
      return {
        title: "로컬 Git 락 충돌 (index.lock)",
        guide:
          "다른 Git 작업(IDE/터미널)과 일시 충돌했습니다. 잠시 후 자동으로 재시도합니다.",
        tone: "warn",
      };
    }
  }

  return null;
}

/**
 * Derive an actionable hint from the live `teamSnapshot.last_error` string.
 */
export function resolveLiveErrorHint(
  lastError: string | null | undefined
): DiagnosticHint | null {
  const trimmed = lastError?.trim();
  if (!trimmed) return null;
  const low = trimmed.toLowerCase();
  const reason = low.includes("github id detection failed")
    ? "github_id_detect_failed"
    : "open_pulls_fetch_failed";
  return resolveDiagnosticHint({
    kind: "failed",
    reason,
    detail: trimmed,
    repo_url: "github",
  });
}

/**
 * Build a clean, token-free diagnostic text bundle for 1-click clipboard sharing.
 */
export function formatDiagnosticsClipboardText(
  summary: DiagnosticsSummaryContext,
  events: TeamDiagnosticEvent[],
  nowMs: number = Date.now()
): string {
  const watchedHosts = extractDistinctWatchedHosts(summary.watchedRepos);
  const idSource = summary.idOverride.trim() ? "manual(override)" : "auto";
  const lines: string[] = [
    "=== JJDR Auto-Review Diagnostics ===",
    `Captured: ${new Date(nowMs).toISOString()}`,
    `Status: ${summary.state ?? (summary.enabled ? "active" : "disabled")} (enabled=${summary.enabled})`,
    `GitHub ID: ${summary.githubId ? `@${summary.githubId}` : "(none)"} [${idSource}]`,
    `Host Override: ${summary.hostOverride.trim() || "(auto)"}`,
    `Watched Hosts (${watchedHosts.length}): ${watchedHosts.length > 0 ? watchedHosts.join(", ") : "(none)"}`,
    `Watched Repos: ${summary.watchedRepos.length} | ETag 304: ${summary.etagHits} | RateLimit Remaining: ${summary.rateLimitRemaining ?? "n/a"}`,
  ];

  if (summary.lastError?.trim()) {
    lines.push(`Last Error: ${summary.lastError.trim()}`);
  }

  lines.push("");
  lines.push(`Recent Events (${Math.min(events.length, 20)} / ${events.length}):`);
  if (events.length === 0) {
    lines.push("  (no diagnostic events recorded)");
  } else {
    for (const ev of events.slice(0, 20)) {
      const ts = new Date(ev.ts_ms).toISOString();
      const target = ev.pr_number > 0 ? `${ev.repo_url}#${ev.pr_number}` : ev.repo_url;
      const detailPart = ev.detail ? ` — ${ev.detail}` : "";
      lines.push(`- [${ts}] ${ev.kind} [${ev.source}] ${target} ${ev.reason}${detailPart}`);
    }
  }
  return lines.join("\n");
}
