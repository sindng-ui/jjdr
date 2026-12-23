import { describe, expect, it } from "vitest";
import type { TeamDiagnosticEvent } from "../types/domain";
import {
  extractDistinctWatchedHosts,
  formatDiagnosticsClipboardText,
  resolveDiagnosticHint,
  resolveLiveErrorHint,
} from "./reviewDiagnosticsHint";

describe("reviewDiagnosticsHint", () => {
  it("extracts deduplicated watched hosts preserving first-seen order", () => {
    expect(
      extractDistinctWatchedHosts([
        "github.sec.samsung.net/team/app-a",
        "code.sec.samsung.net/team/app-b",
        "GITHUB.SEC.SAMSUNG.NET/team/app-c",
        "",
      ])
    ).toEqual(["github.sec.samsung.net", "code.sec.samsung.net"]);
  });

  it("explains multi-host timeout on github_id_detect_failed clearly", () => {
    const hint = resolveDiagnosticHint({
      kind: "failed",
      reason: "github_id_detect_failed",
      repo_url: "github",
      detail:
        "host=code.sec.samsung.net | tried=code.sec.samsung.net,github.sec.samsung.net | gh_hosts=code.sec.samsung.net,github.sec.samsung.net | cause=gh api user timed out (12s)",
    });
    expect(hint?.tone).toBe("error");
    expect(hint?.title).toContain("다중 호스트 2개");
    expect(hint?.guide).toContain("code.sec.samsung.net");
    expect(hint?.guide).toContain("github.sec.samsung.net");
  });

  it("distinguishes invalid email-style id_override, missing gh login, IP 60/h rate limit, and auth 401", () => {
    const invalidId = resolveDiagnosticHint({
      kind: "failed",
      reason: "github_id_detect_failed",
      repo_url: "github",
      detail: "invalid_id_override=alice@samsung.com | host=github.sec.samsung.net | cause=timeout",
    });
    expect(invalidId?.title).toContain("입력 형식 오류");

    const notLoggedIn = resolveDiagnosticHint({
      kind: "failed",
      reason: "github_id_detect_failed",
      repo_url: "github",
      detail: "host=github.com | gh_hosts=none | cause=No GitHub auth token found",
    });
    expect(notLoggedIn?.title).toContain("미로그인");

    const ipRateLimit = resolveDiagnosticHint({
      kind: "failed",
      reason: "github_id_detect_failed",
      repo_url: "github",
      detail:
        "host=github.com | gh_hosts=github.sec.samsung.net | cause=API rate limit exceeded for 112.106.20.5",
    });
    expect(ipRateLimit?.title).toContain("60회");

    const auth401 = resolveDiagnosticHint({
      kind: "failed",
      reason: "github_id_detect_failed",
      repo_url: "github",
      detail: "host=github.sec.samsung.net | gh_hosts=github.sec.samsung.net | cause=GitHub HTTP 401: Bad credentials",
    });
    expect(auth401?.title).toContain("토큰 누락 또는 만료");
  });

  it("explains host fallback and recovery events cleanly", () => {
    const fb = resolveDiagnosticHint({
      kind: "fallback",
      reason: "github_host_fallback",
      repo_url: "github.sec.samsung.net",
      detail: "primary=code.sec.samsung.net failed (timeout) -> recovered via github.sec.samsung.net",
    });
    expect(fb?.tone).toBe("warn");
    expect(fb?.title).toContain("폴백");

    const rec = resolveDiagnosticHint({
      kind: "completed",
      reason: "github_id_recovered",
      repo_url: "github.sec.samsung.net",
      detail: "@alice via github.sec.samsung.net (api_user)",
    });
    expect(rec?.tone).toBe("ok");
    expect(rec?.guide).toContain("과거 이력");
  });

  it("derives live error hint and formats token-free clipboard diagnostics bundle", () => {
    const liveHint = resolveLiveErrorHint(
      "GitHub ID detection failed: host=github.sec.samsung.net | gh_hosts=github.sec.samsung.net | cause=gh api user timed out (12s)"
    );
    expect(liveHint?.title).toContain("github.sec.samsung.net");

    const events: TeamDiagnosticEvent[] = [
      {
        ts_ms: 1_766_500_000_000,
        source: "poller",
        kind: "fallback",
        repo_url: "github.sec.samsung.net",
        pr_number: 0,
        reason: "github_host_fallback",
        detail: "primary=code.sec.samsung.net -> github.sec.samsung.net",
      },
    ];
    const clip = formatDiagnosticsClipboardText(
      {
        enabled: true,
        state: "active",
        githubId: "alice",
        hostOverride: "github.sec.samsung.net",
        idOverride: "",
        watchedRepos: [
          "github.sec.samsung.net/org/repo1",
          "code.sec.samsung.net/org/repo2",
        ],
        rateLimitRemaining: 4885,
        etagHits: 12,
        lastError: null,
      },
      events,
      1_766_500_060_000
    );

    expect(clip).toContain("=== JJDR Auto-Review Diagnostics ===");
    expect(clip).toContain("GitHub ID: @alice [auto]");
    expect(clip).toContain("Host Override: github.sec.samsung.net");
    expect(clip).toContain("Watched Hosts (2): github.sec.samsung.net, code.sec.samsung.net");
    expect(clip).toContain("RateLimit Remaining: 4885");
    expect(clip).toContain("github_host_fallback");
  });

  it("explains worktree_fetch checkout timeout, fetch timeout, git auth failure, and index.lock", () => {
    const wtTimeout = resolveDiagnosticHint({
      kind: "failed",
      reason: "worktree_fetch",
      repo_url: "github.sec.samsung.net/bigscreen-smartthings/smartthingstv",
      detail: "git worktree add PR #614 failed: git command timed out (180s)",
    });
    expect(wtTimeout?.title).toContain("체크아웃 시간 초과");
    expect(wtTimeout?.guide).toContain("백신/DRM");

    const fetchTimeout = resolveDiagnosticHint({
      kind: "failed",
      reason: "worktree_fetch",
      repo_url: "github.sec.samsung.net/org/repo",
      detail: "git fetch PR #614 from origin failed: git command timed out (90s)",
    });
    expect(fetchTimeout?.title).toContain("Git Fetch");

    const gitAuth = resolveDiagnosticHint({
      kind: "failed",
      reason: "worktree_fetch",
      repo_url: "github.sec.samsung.net/org/repo",
      detail: "fatal: could not read Username: terminal prompts disabled",
    });
    expect(gitAuth?.tone).toBe("error");
    expect(gitAuth?.title).toContain("인증 실패");

    const lockErr = resolveDiagnosticHint({
      kind: "failed",
      reason: "worktree_fetch",
      repo_url: "github.sec.samsung.net/org/repo",
      detail: "fatal: Unable to create '.git/index.lock': File exists.",
    });
    expect(lockErr?.title).toContain("index.lock");

    const sparseApplied = resolveDiagnosticHint({
      kind: "system",
      reason: "sparse_checkout_applied",
      repo_url: "github.sec.samsung.net/org/repo",
      detail: "omitted=subtrees/big-sdk",
    });
    expect(sparseApplied?.tone).toBe("info");
    expect(sparseApplied?.title).toContain("Sparse Checkout");
  });
});
