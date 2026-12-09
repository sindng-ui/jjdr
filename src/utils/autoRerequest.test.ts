import { describe, expect, it } from "vitest";
import {
  appendHiddenPushPrompt,
  AUTO_REREQUEST_TTL_MS,
  buildManualPushFollowupPrompt,
  capPendingAutoRerequests,
  formatNotPushedDetail,
  groupPendingAutoRerequestsByPr,
  hasNewPushedCommit,
  makeAutoRerequestKey,
  normalizeReviewFixCandidates,
  removePendingAutoRerequestsMap,
  updatePendingAutoRerequestsMap,
  upsertPendingAutoRerequestsMap,
  MAX_PENDING_AUTO_REREQUESTS,
  type PendingAutoRerequest,
} from "./autoRerequest";

describe("autoRerequest utils", () => {
  it("normalizes deterministic auto-rerequest key across URL slashes and @ prefix", () => {
    const k1 = makeAutoRerequestKey("https://github.com/Org/Repo/", 42, "@Alice");
    const k2 = makeAutoRerequestKey("https://github.com/org/repo", 42, "alice");
    expect(k1).toBe("https://github.com/org/repo#42:alice");
    expect(k1).toBe(k2);
  });

  it("appends hidden commit & push instructions cleanly to user prompt", () => {
    const out = appendHiddenPushPrompt("리뷰 코멘트 반영해줘", "feat/login");
    expect(out).toContain("리뷰 코멘트 반영해줘");
    expect(out).toContain("git commit");
    expect(out).toContain("git push");
    expect(out).toContain("feat/login");
  });

  it("detects pushed commits only when both SHAs are non-empty and different", () => {
    expect(hasNewPushedCommit("abc123", "def456")).toBe(true);
    expect(hasNewPushedCommit("ABC123", "abc123")).toBe(false);
    expect(hasNewPushedCommit("", "def456")).toBe(false);
    expect(hasNewPushedCommit("abc123", "")).toBe(false);
  });

  it("formats push-pending diagnostics and manual follow-up prompt clearly", () => {
    expect(
      formatNotPushedDetail({
        dirty_count: 2,
        ahead_count: 1,
        local_head_sha: "a",
        remote_pr_head_sha: "b",
        pushed: false,
      })
    ).toBe("미커밋 2건 · 미push 커밋 1건");

    expect(
      formatNotPushedDetail({
        dirty_count: 0,
        ahead_count: 0,
        local_head_sha: "a",
        remote_pr_head_sha: "a",
        pushed: false,
      })
    ).toBe("변경사항 또는 push된 새 커밋 없음");

    const followup = buildManualPushFollowupPrompt("fix/auth", 88);
    expect(followup).toContain("PR #88");
    expect(followup).toContain("fix/auth");
    expect(followup).toContain("git push");
  });

  it("prunes expired entries and enforces max entry cap", () => {
    const now = 10_000_000_000;
    const map: Record<string, PendingAutoRerequest> = {
      expired: {
        id: "expired",
        repoUrl: "https://github.com/o/r",
        prNumber: 1,
        prUrl: "https://github.com/o/r/pull/1",
        headBranch: "b1",
        baseHeadSha: "sha1",
        reviewerId: "rev",
        createdAtMs: now - AUTO_REREQUEST_TTL_MS - 10,
        state: "waiting",
      },
    };
    for (let i = 0; i < MAX_PENDING_AUTO_REREQUESTS + 5; i++) {
      map[`item-${i}`] = {
        id: `item-${i}`,
        repoUrl: "https://github.com/o/r",
        prNumber: i + 10,
        prUrl: `https://github.com/o/r/pull/${i + 10}`,
        headBranch: `b-${i}`,
        baseHeadSha: "sha1",
        reviewerId: "rev",
        createdAtMs: now - (MAX_PENDING_AUTO_REREQUESTS + 5 - i) * 1000,
        state: "waiting",
      };
    }
    const capped = capPendingAutoRerequests(map, now);
    expect(capped.expired).toBeUndefined();
    expect(Object.keys(capped).length).toBe(MAX_PENDING_AUTO_REREQUESTS);
    expect(capped["item-0"]).toBeUndefined();
    expect(capped[`item-${MAX_PENDING_AUTO_REREQUESTS + 4}`]).toBeDefined();
  });

  it("normalizes multi-reviewer candidates and groups pending items by PR", () => {
    const normalized = normalizeReviewFixCandidates({
      repoUrl: "https://github.com/o/r",
      prNumber: 42,
      prUrl: "https://github.com/o/r/pull/42",
      headBranch: "feat/x",
      baseHeadSha: "sha1",
      reviewerId: "alice",
      candidates: [
        { reviewerId: "@Alice", status: "changes_requested", modelTier: "high" },
        { reviewerId: "bob", status: "commented", modelTier: "medium" },
        { reviewerId: "alice", status: "requested" },
      ],
    });
    expect(normalized.map((c) => c.reviewerId)).toEqual(["Alice", "bob"]);

    const groups = groupPendingAutoRerequestsByPr([
      {
        id: "k1",
        repoUrl: "https://github.com/O/R/",
        prNumber: 42,
        prUrl: "https://github.com/o/r/pull/42",
        headBranch: "feat/x",
        baseHeadSha: "sha1",
        reviewerId: "alice",
        createdAtMs: 1,
        state: "waiting",
      },
      {
        id: "k2",
        repoUrl: "https://github.com/o/r",
        prNumber: 42,
        prUrl: "https://github.com/o/r/pull/42",
        headBranch: "feat/x",
        baseHeadSha: "sha1",
        reviewerId: "bob",
        createdAtMs: 2,
        state: "waiting",
      },
      {
        id: "k3",
        repoUrl: "https://github.com/o/r",
        prNumber: 99,
        prUrl: "https://github.com/o/r/pull/99",
        headBranch: "feat/y",
        baseHeadSha: "sha2",
        reviewerId: "carol",
        createdAtMs: 3,
        state: "waiting",
      },
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].map((g) => g.reviewerId)).toEqual(["alice", "bob"]);
  });

  it("batch map helpers preserve reference on no-op and update multiple entries in one pass", () => {
    const empty: Record<string, PendingAutoRerequest> = {};
    expect(upsertPendingAutoRerequestsMap(empty, [])).toBe(empty);
    expect(updatePendingAutoRerequestsMap(empty, [], { state: "requesting" })).toBe(empty);
    expect(removePendingAutoRerequestsMap(empty, ["missing"])).toBe(empty);

    const now = Date.now();
    const a: PendingAutoRerequest = {
      id: "repo#1:alice",
      repoUrl: "https://github.com/o/r",
      prNumber: 1,
      prUrl: "https://github.com/o/r/pull/1",
      headBranch: "feat/x",
      baseHeadSha: "sha1",
      reviewerId: "alice",
      terminalAddress: "t1",
      worktreePath: "/wt1",
      state: "waiting",
      createdAtMs: now,
    };
    const b: PendingAutoRerequest = { ...a, id: "repo#1:bob", reviewerId: "bob" };
    const afterUpsert = upsertPendingAutoRerequestsMap(empty, [a, b]);
    expect(Object.keys(afterUpsert)).toEqual(["repo#1:alice", "repo#1:bob"]);

    const afterUpdate = updatePendingAutoRerequestsMap(
      afterUpsert,
      ["repo#1:alice", "repo#1:bob"],
      { state: "requesting" }
    );
    expect(afterUpdate["repo#1:alice"].state).toBe("requesting");
    expect(afterUpdate["repo#1:bob"].state).toBe("requesting");

    const afterRemove = removePendingAutoRerequestsMap(afterUpdate, ["repo#1:alice"]);
    expect(Object.keys(afterRemove)).toEqual(["repo#1:bob"]);
  });
});
