import { describe, expect, it } from "vitest";
import {
  appendHiddenPushPrompt,
  AUTO_REREQUEST_TTL_MS,
  buildManualPushFollowupPrompt,
  capPendingAutoRerequests,
  formatNotPushedDetail,
  hasNewPushedCommit,
  makeAutoRerequestKey,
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
});
