import { describe, expect, it } from "vitest";
import {
  capRepoReviewerMap,
  collectCompletedCurrentShaReviewers,
  collectQuickSuggestReviewers,
  collectRepoHistoryReviewerHandlesKey,
  detectPrCreatedSignal,
  extractPrUrlHintFromInput,
  extractRepoUrlFromPrUrl,
  findAuthoredReviewForCard,
  MAX_REVIEWER_PREF_REPOS,
  formatAssignmentChip,
  formatAssignmentElapsedTooltip,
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
  resolveAssignmentDisplayMs,
  resolveAssignmentRequestedMs,
  resolvePrDisplayActivityMs,
  resolvePrLatestActivityMs,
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

    // S10: Waiting (`requested`) takes priority over `changes_requested` while keeping attention metadata
    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "changes_requested", updated_ms: 10 },
        { request_id: "r", reviewer_id: "b", status: "requested", updated_ms: 20 },
      ])
    ).toMatchObject({
      shortLabel: "대기 1/2",
      tone: "run",
      pendingCount: 1,
      hasChangesRequested: true,
      hasActionableComment: true,
    });

    // All responded with changes_requested -> action
    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "changes_requested", updated_ms: 10 },
        { request_id: "r", reviewer_id: "b", status: "approved", updated_ms: 20 },
      ])
    ).toMatchObject({ shortLabel: "수정요청", tone: "action", hasChangesRequested: true });

    // S11: Dismissed review surfaces as warn "해제됨" rather than "완료" or "미지정"
    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "dismissed", updated_ms: 10 },
      ])
    ).toMatchObject({ shortLabel: "해제됨", tone: "warn" });
    expect(
      summarizeOutgoingPrStatus([
        { request_id: "r", reviewer_id: "a", status: "dismissed", updated_ms: 10 },
        { request_id: "r", reviewer_id: "b", status: "approved", updated_ms: 20 },
      ])
    ).toMatchObject({ shortLabel: "해제됨", tone: "warn" });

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

  it("uses status-aware display timestamps (S1) and formats dual-timestamp turnaround tooltips", () => {
    const reqAt = 1_700_000_000_000;
    const commentedAt = reqAt + 6 * 60 * 60 * 1000 + 50 * 60 * 1000; // 6h 50m later
    const nowMs = commentedAt + 10 * 60 * 1000; // 10m after comment (7h after request)

    const commentedAssignment = {
      request_id: "r1",
      reviewer_id: "alice",
      status: "commented" as const,
      updated_ms: commentedAt,
      requested_at_ms: reqAt,
    };
    const requestedAssignment = {
      request_id: "r1",
      reviewer_id: "bob",
      status: "requested" as const,
      updated_ms: reqAt,
      requested_at_ms: reqAt,
    };

    // Completed assignment displays comment time (10m ago), requested displays request time (7h ago)
    expect(resolveAssignmentDisplayMs(commentedAssignment, reqAt)).toBe(commentedAt);
    expect(resolveAssignmentDisplayMs(requestedAssignment, reqAt)).toBe(reqAt);

    const prWithComment: ReviewRequestWithAssignments = {
      request: {
        request_id: "r1",
        repo_url: "github.com/org/app",
        pr_number: 10,
        pr_url: "https://github.com/org/app/pull/10",
        pr_title: "Test",
        base_branch: "main",
        head_branch: "feat/x",
        head_sha: "abc",
        author_id: "me",
        created_ms: reqAt,
        updated_ms: reqAt,
        requested_at_ms: reqAt,
      },
      assignments: [commentedAssignment, requestedAssignment],
    };
    expect(resolvePrLatestActivityMs(prWithComment)).toBe(commentedAt);
    expect(resolvePrDisplayActivityMs(prWithComment)).toBe(commentedAt);

    const tooltip = formatAssignmentElapsedTooltip(commentedAssignment, nowMs, reqAt);
    expect(tooltip).toContain("코멘트 10m 전");
    expect(tooltip).toContain("요청 7h 전");
    expect(tooltip).toContain("소요");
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

  it("extracts base repo URL from GitHub/GHE PR URLs and collects newest repo history reviewers excluding self", () => {
    expect(
      extractRepoUrlFromPrUrl("https://github.com/Org/Repo/pull/42/files")
    ).toBe("https://github.com/Org/Repo");
    expect(
      extractRepoUrlFromPrUrl("https://github.sec.samsung.net/team/app/pulls/108#top")
    ).toBe("https://github.sec.samsung.net/team/app");
    expect(
      extractRepoUrlFromPrUrl("https://git.corp.com/ghe/org/repo/pull/42/files")
    ).toBe("https://git.corp.com/ghe/org/repo");
    expect(extractRepoUrlFromPrUrl("https://github.com/pull/42")).toBe("");
    expect(extractRepoUrlFromPrUrl("https://github.com/Org/Repo/issues/5")).toBe("");
    expect(extractRepoUrlFromPrUrl(null)).toBe("");

    // collectCompletedCurrentShaReviewers picks latest created_ms, normalizes handles, and deduplicates
    const dupCompleted: ReviewRequestWithAssignments[] = [
      {
        request: {
          request_id: "older-dup",
          repo_url: "github.com/org/repo",
          pr_number: 7,
          pr_url: "https://github.com/org/repo/pull/7",
          pr_title: "PR 7",
          base_branch: "main",
          head_branch: "feat/x",
          head_sha: "abc999",
          author_id: "me",
          created_ms: 1000,
        },
        assignments: [
          { request_id: "older-dup", reviewer_id: "stale", status: "approved", updated_ms: 1100 },
        ],
      },
      {
        request: {
          request_id: "newer-dup",
          repo_url: "https://github.com/Org/Repo.git",
          pr_number: 7,
          pr_url: "https://github.com/org/repo/pull/7",
          pr_title: "PR 7",
          base_branch: "main",
          head_branch: "feat/x",
          head_sha: "abc999",
          author_id: "me",
          created_ms: 2000,
        },
        assignments: [
          { request_id: "newer-dup", reviewer_id: "@Bob", status: "commented", updated_ms: 2100 },
          { request_id: "newer-dup", reviewer_id: "bob", status: "approved", updated_ms: 2200 },
          { request_id: "newer-dup", reviewer_id: "alice", status: "requested", updated_ms: 2300 },
        ],
      },
    ];
    expect(
      collectCompletedCurrentShaReviewers(dupCompleted, "github.com/org/repo", 7, "abc999")
    ).toBe("bob");

    const authored: ReviewRequestWithAssignments[] = [
      {
        request: {
          request_id: "old",
          repo_url: "https://github.com/Org/Repo",
          pr_number: 1,
          pr_url: "https://github.com/Org/Repo/pull/1",
          pr_title: "Old PR",
          base_branch: "main",
          head_branch: "feat/old",
          head_sha: "111",
          author_id: "me",
          created_ms: 1000,
        },
        assignments: [
          { request_id: "old", reviewer_id: "carol", status: "approved", updated_ms: 1100 },
          { request_id: "old", reviewer_id: "ME", status: "commented", updated_ms: 1200 },
        ],
      },
      {
        request: {
          request_id: "newer",
          repo_url: "git@github.com:org/repo.git",
          pr_number: 2,
          pr_url: "https://github.com/Org/Repo/pull/2",
          pr_title: "New PR",
          base_branch: "main",
          head_branch: "feat/new",
          head_sha: "222",
          author_id: "me",
          created_ms: 2000,
        },
        assignments: [
          { request_id: "newer", reviewer_id: "Alice", status: "requested", updated_ms: 2100 },
          { request_id: "newer", reviewer_id: "bob", status: "commented", updated_ms: 2200 },
        ],
      },
      {
        request: {
          request_id: "other-repo",
          repo_url: "https://github.com/Org/Other",
          pr_number: 9,
          pr_url: "https://github.com/Org/Other/pull/9",
          pr_title: "Other repo",
          base_branch: "main",
          head_branch: "feat/other",
          head_sha: "999",
          author_id: "me",
          created_ms: 9000,
        },
        assignments: [
          { request_id: "other-repo", reviewer_id: "zoe", status: "approved", updated_ms: 9100 },
        ],
      },
    ];

    expect(
      collectRepoHistoryReviewerHandlesKey(authored, "https://github.com/Org/Repo", "me")
    ).toBe("alice,bob,carol");
    expect(
      collectRepoHistoryReviewerHandlesKey(authored, "https://github.com/Org/Repo", "me", 2)
    ).toBe("alice,bob");
  });

  it("prioritizes favorite -> recent -> history quick-suggest reviewers, deduplicates, caps at 4, and excludes self/author/assigned", () => {
    const picked = collectQuickSuggestReviewers({
      favoriteHandles: ["@Alice", "me"],
      recentHandles: ["alice", "Bob", "authorUser"],
      historyHandles: ["BOB", "carol", "dave", "erin", "frank"],
      myGithubId: "ME",
      prAuthorId: "@authoruser",
      alreadyAssignedIds: ["dave"],
      maxCount: 4,
    });
    expect(picked).toEqual([
      { handle: "alice", source: "favorite" },
      { handle: "bob", source: "recent" },
      { handle: "carol", source: "history" },
      { handle: "erin", source: "history" },
    ]);
  });

  it("caps per-repo reviewer preference maps at MAX_REVIEWER_PREF_REPOS using LRU order and prunes empty entries", () => {
    expect(MAX_REVIEWER_PREF_REPOS).toBe(100);
    const map: Record<string, string[]> = {
      "github.com/org/empty": [],
    };
    for (let i = 0; i < 105; i += 1) {
      map[`github.com/org/repo-${i}`] = ["alice"];
    }
    const capped = capRepoReviewerMap(map, "github.com/org/repo-0");
    const keys = Object.keys(capped);
    expect(keys.length).toBe(100);
    expect(capped["github.com/org/empty"]).toBeUndefined();
    // Touched key promoted to tail survives eviction while untouched oldest keys are dropped
    expect(capped["github.com/org/repo-0"]).toEqual(["alice"]);
    expect(capped["github.com/org/repo-1"]).toBeUndefined();
    expect(capped["github.com/org/repo-104"]).toEqual(["alice"]);
  });
});
