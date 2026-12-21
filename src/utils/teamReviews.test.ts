import { describe, expect, it } from "vitest";
import {
  collectCompletedCurrentShaReviewers,
  detectPrCreatedSignal,
  extractPrUrlHintFromInput,
  findAuthoredReviewForCard,
  formatAssignmentChip,
  formatAutoAckCountdown,
  formatCompletionEvidenceBadge,
  formatReviewRequestOutcomeToast,
  formatRetryCountdown,
  isAutoAckCandidate,
  isRequestedAssignmentStale,
  mergeAndSortReviewerCandidates,
  normalizeRepoKey,
  READY_FOR_ACK_AUTO_ACK_DELAY_MS,
  REQUESTED_STALE_WARN_MS,
  resolveAssignmentRequestedMs,
  resolveReviewerTiersPayload,
  summarizeOutgoingPrStatus,
} from "./teamReviews";
import type {
  GithubReviewerCandidate,
  ReviewRequestWithAssignments,
} from "../types/domain";

function makeCandidate(
  login: string,
  source: "collaborator" | "assignee" | "search" = "collaborator",
  already_requested = false
): GithubReviewerCandidate {
  return {
    login,
    name: login,
    avatar_url: null,
    source,
    already_requested,
  };
}

describe("teamReviews utilities", () => {
  it("detects gh pr create URLs while ignoring read-only gh pr view output", () => {
    const created = detectPrCreatedSignal([
      "$ gh pr create --fill",
      "Creating pull request for feat/etag into main in team/jjdr",
      "https://github.corp.com/team/jjdr/pull/412",
    ]);
    expect(created).toEqual({
      prNumber: 412,
      prUrl: "https://github.corp.com/team/jjdr/pull/412",
    });

    const bare = detectPrCreatedSignal([
      "https://github.corp.com/team/jjdr/pull/518",
    ]);
    expect(bare).toEqual({
      prNumber: 518,
      prUrl: "https://github.corp.com/team/jjdr/pull/518",
    });

    const readonlyView = detectPrCreatedSignal([
      "$ gh pr view 412",
      "https://github.corp.com/team/jjdr/pull/412",
    ]);
    expect(readonlyView).toBeNull();
  });

  it("merges and sorts GitHub reviewers pinning favorites then recent picks first, excluding self, and deduplicating", () => {
    const repoList = [
      makeCandidate("alice"),
      makeCandidate("dave"),
      makeCandidate("bob"),
      makeCandidate("erin"),
    ];
    const searchList = [
      makeCandidate("bob", "search"),
      makeCandidate("charlie", "search"),
    ];
    const sorted = mergeAndSortReviewerCandidates(
      repoList,
      searchList,
      ["dave"],
      "alice",
      ["erin"]
    );
    expect(sorted.map((x) => x.login)).toEqual(["erin", "dave", "bob", "charlie"]);
    expect(sorted[0].isFavorite).toBe(true);
    expect(sorted[1].isRecent).toBe(true);
    expect(sorted[2].source).toBe("collaborator");
    expect(sorted[3].source).toBe("search");
  });

  it("formats GitHub review status chips accurately", () => {
    const req = formatAssignmentChip({
      request_id: "r1",
      reviewer_id: "minsu",
      status: "requested",
      updated_ms: 100,
      requested_tier: "high",
    });
    expect(req.tone).toBe("run");
    expect(req.requestedTier).toBe("high");
    expect(req.tooltip).toContain("고급");
    expect(req.canReplace).toBe(true);
    expect(req.canCancel).toBe(true);

    const reqWithDetail = formatAssignmentChip({
      request_id: "r1",
      reviewer_id: "minsu",
      status: "requested",
      detail: "본문 마커 유실로 로컬 추적 메타 복원됨 · Re-req 시 마커 자동 재부착",
      updated_ms: 100,
      requested_tier: "medium",
    });
    expect(reqWithDetail.tooltip).toContain("본문 마커 유실로 로컬 추적 메타 복원됨");
    expect(reqWithDetail.tooltip).toContain("중급");

    const approved = formatAssignmentChip({
      request_id: "r1",
      reviewer_id: "younghee",
      status: "approved",
      updated_ms: 200,
    });
    expect(approved.tone).toBe("ready");
    expect(approved.canCancel).toBe(false);

    const changes = formatAssignmentChip({
      request_id: "r1",
      reviewer_id: "bob",
      status: "changes_requested",
      updated_ms: 300,
    });
    expect(changes.tone).toBe("action");
    expect(changes.shortLabel).toBe("Changes");
    expect(changes.canRerequest).toBe(true);
    expect(req.canRerequest).toBe(true);
    expect(approved.canRerequest).toBe(true);
  });

  it("formats verified completion evidence badges for GH Posted vs Local MD", () => {
    expect(formatCompletionEvidenceBadge("gh_and_md")).toMatchObject({
      label: "GH Posted",
      tone: "ready",
    });
    expect(formatCompletionEvidenceBadge("gh_only")).toMatchObject({
      label: "GH Posted",
      tone: "ready",
    });
    expect(formatCompletionEvidenceBadge("md_only")).toMatchObject({
      label: "Local MD",
      tone: "warn",
    });
    expect(formatCompletionEvidenceBadge(null)).toBeNull();
    expect(formatCompletionEvidenceBadge(undefined)).toBeNull();
  });

  it("matches authored review by PR number or branch and normalizes repo URLs", () => {
    expect(normalizeRepoKey("git@github.corp.com:Team/App.git")).toBe(
      "github.corp.com/team/app"
    );

    const items: ReviewRequestWithAssignments[] = [
      {
        request: {
          request_id: "req-1",
          repo_url: "github.corp.com/team/app",
          pr_number: 42,
          pr_url: "https://github.corp.com/team/app/pull/42",
          pr_title: "Add ETag",
          base_branch: "main",
          head_branch: "feat/etag",
          head_sha: "abc123",
          author_id: "alice",
          created_ms: 100,
        },
        assignments: [],
      },
    ];
    expect(findAuthoredReviewForCard(items, { prNumber: 42 })?.request.request_id).toBe(
      "req-1"
    );
    expect(
      findAuthoredReviewForCard(items, { prNumber: null, branch: "feat/etag" })?.request
        .request_id
    ).toBe("req-1");
  });

  it("resolves reviewer tiers using defaultTier unless explicitly overridden per reviewer", () => {
    expect(
      resolveReviewerTiersPayload(
        ["alice", "bob", "carol"],
        { bob: "low" },
        "high"
      )
    ).toEqual({
      alice: "high",
      bob: "low",
      carol: "high",
    });
  });

  it("summarizes outgoing PR status and resolves assignment request timestamps", () => {
    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "requested", updated_ms: 10 },
        { request_id: "r", reviewer_id: "b", status: "commented", updated_ms: 20 },
      ])
    ).toMatchObject({ shortLabel: "대기 1/2", tone: "run", hasActionableComment: true });

    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "changes_requested", updated_ms: 10 },
        { request_id: "r", reviewer_id: "b", status: "requested", updated_ms: 20 },
      ])
    ).toMatchObject({ shortLabel: "수정요청", tone: "action", hasChangesRequested: true });

    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "commented", updated_ms: 10 },
      ])
    ).toMatchObject({ shortLabel: "완료", tone: "ready", hasActionableComment: true });

    expect(
      resolveAssignmentRequestedMs(
        {
          request_id: "r",
          reviewer_id: "a",
          status: "commented",
          updated_ms: 500,
          requested_at_ms: 300,
        },
        100
      )
    ).toBe(300);
  });

  it("formats gh_missing completion evidence as an action warning badge", () => {
    expect(formatCompletionEvidenceBadge("gh_missing")).toMatchObject({
      label: "GH 미등록",
      tone: "action",
    });
    expect(formatCompletionEvidenceBadge("gh_and_md")).toMatchObject({
      label: "GH Posted",
      tone: "ready",
    });
  });

  it("detects stale unanswered Requested assignments at 60m+ (not 20m/59m) and formats backoff retry countdowns", () => {
    const base = 1_700_000_000_000;
    const req = {
      request_id: "r1",
      reviewer_id: "bob",
      status: "requested" as const,
      updated_ms: base,
      requested_at_ms: base,
    };
    expect(REQUESTED_STALE_WARN_MS).toBe(60 * 60 * 1000);
    expect(isRequestedAssignmentStale(req, base + 20 * 60 * 1000)).toBe(false);
    expect(isRequestedAssignmentStale(req, base + 59 * 60 * 1000)).toBe(false);
    expect(
      isRequestedAssignmentStale(req, base + REQUESTED_STALE_WARN_MS - 1)
    ).toBe(false);
    expect(
      isRequestedAssignmentStale(req, base + REQUESTED_STALE_WARN_MS)
    ).toBe(true);
    expect(
      isRequestedAssignmentStale(
        { ...req, status: "commented" },
        base + REQUESTED_STALE_WARN_MS * 3
      )
    ).toBe(false);

    expect(formatRetryCountdown(base + 10_000, base)).toBe("곧 자동 재시도");
    expect(formatRetryCountdown(base + 55_000, base)).toBe("약 1분 후 자동 재시도");
    expect(formatRetryCountdown(base + 180_000, base)).toBe("약 3분 후 자동 재시도");
    expect(formatRetryCountdown(base + 600_000, base)).toBe("약 10분 후 자동 재시도");
  });

  it("formats duplicate-guard review request outcome toasts for all-sent, partial, and all-skipped", () => {
    const allSkipped = formatReviewRequestOutcomeToast(42, [], ["bob"], {
      headShaShort: "abc1234",
      isRerequest: true,
    });
    expect(allSkipped.tone).toBe("info");
    expect(allSkipped.message).toContain("@bob");
    expect(allSkipped.message).toContain("abc1234");
    expect(allSkipped.message).toContain("새 커밋 push");

    const partial = formatReviewRequestOutcomeToast(42, ["carol"], ["bob"], {
      isRerequest: false,
    });
    expect(partial.tone).toBe("success");
    expect(partial.message).toContain("@carol");
    expect(partial.message).toContain("@bob");
    expect(partial.message).toContain("스킵");

    const allSent = formatReviewRequestOutcomeToast(42, ["carol"], [], {
      isRerequest: true,
    });
    expect(allSent.tone).toBe("success");
    expect(allSent.message).toContain("PR #42");
    expect(allSent.message).not.toContain("스킵");
  });

  it("collects only current-SHA completed reviewers and excludes older-commit verdicts", () => {
    const authored: ReviewRequestWithAssignments[] = [
      {
        request: {
          request_id: "r1",
          repo_url: "github.corp.com/org/app",
          pr_number: 77,
          pr_url: "https://github.corp.com/org/app/pull/77",
          pr_title: "Fix",
          base_branch: "main",
          head_branch: "feat/fix",
          head_sha: "sha_new",
          author_id: "alice",
          created_ms: 1000,
          updated_ms: 2000,
        },
        assignments: [
          {
            request_id: "r1",
            reviewer_id: "bob",
            status: "commented",
            updated_ms: 1500,
            detail: "Reviewed older commit",
          },
          {
            request_id: "r1",
            reviewer_id: "carol",
            status: "approved",
            updated_ms: 1900,
          },
          {
            request_id: "r1",
            reviewer_id: "dave",
            status: "requested",
            updated_ms: 1950,
          },
        ],
      },
    ];
    expect(
      collectCompletedCurrentShaReviewers(
        authored,
        "https://github.corp.com/org/app.git",
        77,
        "sha_new"
      )
    ).toBe("carol");
    expect(
      collectCompletedCurrentShaReviewers(
        authored,
        "github.corp.com/org/app",
        77,
        "sha_newer_not_polled_yet"
      )
    ).toBe("");
  });

  it("extracts full PR URL hints including protocol-less enterprise URLs", () => {
    expect(
      extractPrUrlHintFromInput("https://github.com/org/repo/pull/12")
    ).toBe("https://github.com/org/repo/pull/12");
    expect(
      extractPrUrlHintFromInput("github.sec.samsung.net/mobile/jjdr/pull/343")
    ).toBe("https://github.sec.samsung.net/mobile/jjdr/pull/343");
    expect(extractPrUrlHintFromInput("343")).toBeNull();
    expect(extractPrUrlHintFromInput("#343")).toBeNull();
  });

  it("identifies verified GH auto-ack candidates and formats 10-minute countdown", () => {
    expect(
      isAutoAckCandidate({
        phase: "ready_for_ack",
        review_verified: true,
        completion_evidence: "gh_and_md",
        cleanup_stage: null,
      })
    ).toBe(true);
    expect(
      isAutoAckCandidate({
        phase: "ready_for_ack",
        review_verified: true,
        completion_evidence: "gh_only",
        cleanup_stage: null,
      })
    ).toBe(true);
    expect(
      isAutoAckCandidate({
        phase: "ready_for_ack",
        review_verified: true,
        completion_evidence: "md_only",
        cleanup_stage: null,
      })
    ).toBe(false);
    expect(
      isAutoAckCandidate({
        phase: "failed",
        review_verified: false,
        completion_evidence: "gh_missing",
        cleanup_stage: null,
      })
    ).toBe(false);
    expect(
      isAutoAckCandidate({
        phase: "ready_for_ack",
        review_verified: true,
        completion_evidence: "gh_and_md",
        cleanup_stage: "deleting_worktree",
      })
    ).toBe(false);

    const start = 1_000_000;
    expect(formatAutoAckCountdown(start, start + 120_000)).toBe("약 8분 후 자동 확인");
    expect(formatAutoAckCountdown(start, start + READY_FOR_ACK_AUTO_ACK_DELAY_MS - 30_000)).toBe("1분 이내 자동 확인");
    expect(formatAutoAckCountdown(start, start + READY_FOR_ACK_AUTO_ACK_DELAY_MS)).toBe("곧 자동 확인");
  });
});
