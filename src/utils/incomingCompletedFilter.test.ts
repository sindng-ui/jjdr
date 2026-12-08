import { describe, expect, it } from "vitest";
import type { AutoReviewJob } from "../types/domain";
import {
  createDefaultCompletedFilter,
  filterCompletedJobs,
  formatCompletedReviewsMarkdown,
  formatReviewDurationShort,
  getJobDurationMs,
  groupCompletedByCategory,
  groupCompletedByPr,
  summarizeCompletedJobs,
} from "./incomingCompletedFilter";

const NOW = new Date(2026, 11, 8, 14, 0, 0).getTime();

function mkJob(overrides: Partial<AutoReviewJob>): AutoReviewJob {
  const pr = overrides.pr_number ?? 10;
  return {
    request_id: overrides.request_id ?? `req-${pr}-${Math.random()}`,
    repo_url: overrides.repo_url ?? "github.com/team/jjdr",
    project_id: overrides.project_id ?? "p1",
    project_name: overrides.project_name ?? "jjdr",
    repo_path: "C:/repos/jjdr",
    pr_number: pr,
    pr_url: `https://github.com/team/jjdr/pull/${pr}`,
    pr_title: overrides.pr_title ?? `PR #${pr} feature`,
    base_branch: "main",
    head_branch: `feat/pr-${pr}`,
    head_sha: "abc1234",
    author_id: overrides.author_id ?? "alice",
    agent_id: overrides.agent_id ?? "claude",
    model: overrides.model ?? "sonnet-4",
    phase: "acked",
    fallback_used: overrides.fallback_used ?? false,
    resume_attempts: 0,
    created_ms: NOW - 120_000,
    updated_ms: NOW - 30_000,
    requested_tier: overrides.requested_tier ?? "medium",
    actual_tier: overrides.actual_tier ?? "medium",
    ...overrides,
  };
}

describe("incomingCompletedFilter", () => {
  const sampleJobs: AutoReviewJob[] = [
    mkJob({
      request_id: "j1",
      pr_number: 42,
      pr_title: "Fix search modal 0px collapse",
      author_id: "alice",
      requested_tier: "high",
      actual_tier: "high",
      agent_id: "claude",
      model: "opus-4",
      review_duration_ms: 90_000,
      updated_ms: NOW - 60_000,
    }),
    mkJob({
      request_id: "j2",
      pr_number: 42,
      pr_title: "Fix search modal 0px collapse",
      author_id: "alice",
      requested_tier: "high",
      actual_tier: "low",
      fallback_used: true,
      is_rereview: true,
      review_round: 2,
      agent_id: "gemini",
      model: "gemini-2.5-flash",
      review_duration_ms: 45_000,
      updated_ms: NOW - 30_000,
    }),
    mkJob({
      request_id: "j3",
      pr_number: 42,
      pr_title: "Fix search modal 0px collapse",
      author_id: "alice",
      requested_tier: "medium",
      actual_tier: "medium",
      is_rereview: true,
      review_round: 3,
      agent_id: "codex",
      model: "gpt-5",
      review_duration_ms: 60_000,
      updated_ms: NOW - 10_000,
    }),
    mkJob({
      request_id: "j4",
      pr_number: 99,
      pr_title: "Add living pill telemetry",
      author_id: "bob",
      project_name: "herdr",
      repo_url: "github.com/team/herdr",
      requested_tier: "medium",
      actual_tier: "low",
      fallback_used: true,
      completion_evidence: "md_only",
      agent_id: "codex",
      model: "gpt-5-mini",
      review_duration_ms: 30_000,
      updated_ms: NOW - 2 * 24 * 60 * 60 * 1000,
    }),
    mkJob({
      request_id: "j5",
      pr_number: 105,
      pr_title: "Legacy cleanup",
      author_id: "charlie",
      requested_tier: "low",
      actual_tier: "low",
      agent_id: "gemini",
      review_duration_ms: 20_000,
      updated_ms: NOW - 10 * 24 * 60 * 60 * 1000,
    }),
  ];

  it("summarizes unique PRs, tier counts, fallback patterns, and periods in one pass", () => {
    const summary = summarizeCompletedJobs(sampleJobs, NOW);
    expect(summary.totalCount).toBe(5);
    expect(summary.uniquePrCount).toBe(3);
    expect(summary.tierCounts).toEqual({ high: 1, medium: 1, low: 3 });
    expect(summary.fallbackCount).toBe(2);
    expect(summary.fallbackByRequestedTier).toEqual({
      high: 1,
      medium: 1,
      low: 0,
    });
    expect(summary.fallbackByAgent).toEqual({ gemini: 1, codex: 1 });
    expect(summary.rereviewCount).toBe(3);
    expect(summary.todayCount).toBe(3);
    expect(summary.weekCount).toBe(4);
    expect(summary.mdOnlyCount).toBe(1);
    expect(summary.prCountsByKey.get("github.com/team/jjdr#42")).toBe(3);
  });

  it("filters by PR number (#42 / 42), multi-token text, fallback, period, and mdOnly", () => {
    const summary = summarizeCompletedJobs(sampleJobs, NOW);
    const base = createDefaultCompletedFilter();

    const byPrHash = filterCompletedJobs(
      sampleJobs,
      { ...base, query: "#42" },
      summary.prCountsByKey,
      NOW
    );
    expect(byPrHash).toHaveLength(3);

    const byMultiToken = filterCompletedJobs(
      sampleJobs,
      { ...base, query: "jjdr @alice 고급" },
      summary.prCountsByKey,
      NOW
    );
    expect(byMultiToken.map((j) => j.request_id)).toEqual(["j1", "j2"]);

    const byFallbackAndToday = filterCompletedJobs(
      sampleJobs,
      { ...base, fallbackOnly: true, period: "today" },
      summary.prCountsByKey,
      NOW
    );
    expect(byFallbackAndToday.map((j) => j.request_id)).toEqual(["j2"]);

    const byWeekAndMdOnly = filterCompletedJobs(
      sampleJobs,
      { ...base, period: "week", mdOnly: true },
      summary.prCountsByKey,
      NOW
    );
    expect(byWeekAndMdOnly.map((j) => j.request_id)).toEqual(["j4"]);
  });

  it("groups by PR with count/recent sort, Hot PR badge, and average duration", () => {
    const byCount = groupCompletedByPr(sampleJobs, "count");
    expect(byCount).toHaveLength(3);
    expect(byCount[0].prNumber).toBe(42);
    expect(byCount[0].count).toBe(3);
    expect(byCount[0].isHotPr).toBe(true);
    expect(byCount[0].avgDurationMs).toBe(65_000);
    expect(formatReviewDurationShort(byCount[0].avgDurationMs)).toBe("1m 5s");
    expect(byCount[0].fallbackCount).toBe(1);

    const tierGroups = groupCompletedByCategory(sampleJobs, "tier");
    expect(tierGroups.map((g) => g.key)).toEqual(["high", "medium", "low"]);
    expect(tierGroups[2].count).toBe(3);
    expect(tierGroups[2].percentOfTotal).toBe(60);

    const authorGroups = groupCompletedByCategory(sampleJobs, "author");
    expect(authorGroups[0].key).toBe("alice");
    expect(authorGroups[0].count).toBe(3);
    expect(authorGroups[0].uniquePrCount).toBe(1);
  });

  it("formats markdown summary table cleanly and computes duration fallback", () => {
    const md = formatCompletedReviewsMarkdown(sampleJobs, "최근 7일");
    expect(md).toContain("PR 3개 · 총 5회");
    expect(md).toContain("[jjdr #42](https://github.com/team/jjdr/pull/42)");
    expect(md).toContain("3회");
    expect(md).toContain("1m 5s");

    const inferred = mkJob({
      review_duration_ms: null,
      review_started_ms: NOW - 150_000,
      updated_ms: NOW,
    });
    expect(getJobDurationMs(inferred)).toBe(150_000);
    expect(formatReviewDurationShort(150_000)).toBe("2m 30s");
  });
});
