import { describe, expect, it } from "vitest";
import {
  buildPrCompletionClipboardSummary,
  formatCodeReviewAgeLabel,
  suggestPrArchiveFolderName,
} from "./flowCleanupSummary";

describe("flowCleanupSummary", () => {
  it("suggests clean PR-scoped folder names with PR number or date fallback", () => {
    expect(
      suggestPrArchiveFolderName({
        pr_number: 42,
        branch: "feat/OAuth Refresh Token!!",
        created_ms: Date.UTC(2026, 11, 25),
      })
    ).toBe("PR-42_feat-oauth-refresh-token");

    const noPr = suggestPrArchiveFolderName({
      pr_number: null,
      branch: "fix/memory-leak",
      created_ms: new Date(2026, 11, 25, 10, 0, 0).getTime(),
    });
    expect(noPr).toBe("2026-12-25_fix-memory-leak");
  });

  it("builds concise markdown completion summaries including review metrics when present", () => {
    const summary = buildPrCompletionClipboardSummary(
      {
        pr_number: 88,
        pr_url: "https://github.com/org/repo/pull/88",
        branch: "feat/code-review-stage",
        goal: "6단계 코드리뷰 및 정리 단계 도입",
        review_tracker: {
          current_round: 3,
          request_count: 3,
          feedback_count: 2,
          fix_count: 2,
          events: [],
        },
      },
      { isMerged: true }
    );
    expect(summary).toContain("[PR #88] 6단계 코드리뷰 및 정리 단계 도입");
    expect(summary).toContain("https://github.com/org/repo/pull/88");
    expect(summary).toContain("`feat/code-review-stage` (Merged)");
    expect(summary).toContain("Round 3 (요청 3회 · 피드백 2건 · 반영 2회)");

    const noTracker = buildPrCompletionClipboardSummary({
      pr_number: null,
      pr_url: null,
      branch: "chore/cleanup",
      goal: "",
    });
    expect(noTracker).toContain("[chore/cleanup] chore/cleanup");
    expect(noTracker).not.toContain("Code Review:");
  });

  it("formats long-running Stage 5 durations cleanly from minutes to hours to multi-day", () => {
    const base = 1_700_000_000_000;
    expect(formatCodeReviewAgeLabel(null, base)).toBe("방금 시작");
    expect(formatCodeReviewAgeLabel(base - 20_000, base)).toBe("방금 시작");
    expect(formatCodeReviewAgeLabel(base - 15 * 60_000, base)).toBe("15분 경과");
    expect(formatCodeReviewAgeLabel(base - 5 * 3600_000, base)).toBe("5시간 경과");
    expect(formatCodeReviewAgeLabel(base - 26 * 3600_000, base)).toBe("2일차");
    expect(formatCodeReviewAgeLabel(base - 75 * 3600_000, base)).toBe("4일차");
  });
});
