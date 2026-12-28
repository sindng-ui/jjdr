import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReviewAssignmentView } from "../types/domain";
import {
  buildRerequestReviewerCandidates,
  FLOW_QUICK_REVIEW_TIER_STORAGE_KEY,
  MAX_QUICK_SELECT_REVIEWERS,
  pruneSubmittedQuickReviewers,
  readLastFlowReviewTier,
  readStoredFlowReviewTier,
  reconcileQuickSelectedReviewers,
  resolveDefaultRerequestSelection,
  resolveInitialRerequestTier,
  resolveQuickSuggestLimit,
  toggleAllQuickSelectedReviewers,
  toggleQuickSelectedReviewer,
  writeLastFlowReviewTier,
} from "./flowQuickReviewers";

function mkAssignment(
  overrides: Partial<ReviewAssignmentView> & { reviewer_id: string }
): ReviewAssignmentView {
  return {
    request_id: "req-1",
    status: "requested",
    updated_ms: 1_000,
    ...overrides,
  };
}

describe("flowQuickReviewers", () => {
  const store = new Map<string, string>();
  const originalWindow = globalThis.window;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, val: string) => {
            store.set(key, val);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
          clear: () => store.clear(),
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
  });

  it("persists and restores the last selected Flow review model tier with safe fallback", () => {
    expect(readStoredFlowReviewTier()).toBeNull();
    expect(readLastFlowReviewTier()).toBe("medium");

    writeLastFlowReviewTier("high");
    expect(store.get(FLOW_QUICK_REVIEW_TIER_STORAGE_KEY)).toBe("high");
    expect(readStoredFlowReviewTier()).toBe("high");
    expect(readLastFlowReviewTier()).toBe("high");

    writeLastFlowReviewTier("low");
    expect(readLastFlowReviewTier()).toBe("low");

    store.set(FLOW_QUICK_REVIEW_TIER_STORAGE_KEY, "invalid-tier");
    expect(readStoredFlowReviewTier()).toBeNull();
    expect(readLastFlowReviewTier()).toBe("medium");
  });

  it("computes quick-suggest limit so 5..8 favorites are never truncated while <=4 stays at 4", () => {
    expect(resolveQuickSuggestLimit(0)).toBe(4);
    expect(resolveQuickSuggestLimit(2)).toBe(4);
    expect(resolveQuickSuggestLimit(4)).toBe(4);
    expect(resolveQuickSuggestLimit(5)).toBe(5);
    expect(resolveQuickSuggestLimit(8)).toBe(8);
    expect(resolveQuickSuggestLimit(12)).toBe(8);
    expect(resolveQuickSuggestLimit(-3)).toBe(4);
  });

  it("toggles single reviewers with case-insensitive normalization and enforces the 4-reviewer cap", () => {
    expect(MAX_QUICK_SELECT_REVIEWERS).toBe(4);
    let sel: string[] = [];
    sel = toggleQuickSelectedReviewer(sel, "@Alice");
    sel = toggleQuickSelectedReviewer(sel, "bob");
    sel = toggleQuickSelectedReviewer(sel, "Carol");
    sel = toggleQuickSelectedReviewer(sel, "dave");
    expect(sel).toEqual(["alice", "bob", "carol", "dave"]);

    // 5th addition is ignored at cap
    expect(toggleQuickSelectedReviewer(sel, "erin")).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);

    // Existing handle deselects cleanly regardless of casing/@ prefix
    sel = toggleQuickSelectedReviewer(sel, "@BOB");
    expect(sel).toEqual(["alice", "carol", "dave"]);
  });

  it("toggles all available reviewers up to cap and clears when all target handles are already selected", () => {
    const avail = ["alice", "bob", "carol", "dave", "erin"];
    expect(toggleAllQuickSelectedReviewers([], avail)).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
    expect(toggleAllQuickSelectedReviewers(["alice"], avail)).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
    expect(
      toggleAllQuickSelectedReviewers(
        ["dave", "carol", "bob", "alice"],
        avail
      )
    ).toEqual([]);
  });

  it("reconciles stale selections against active candidates and prunes submitted handles without dropping failed ones", () => {
    expect(
      reconcileQuickSelectedReviewers(
        ["@Alice", "removed", "bob", "ALICE", "carol"],
        ["bob", "alice", "dave"],
        4
      )
    ).toEqual(["alice", "bob"]);

    expect(
      pruneSubmittedQuickReviewers(["alice", "bob", "carol"], ["@BOB", "dave"])
    ).toEqual(["alice", "carol"]);
  });

  it("builds re-request candidates with all assigned reviewers first followed by non-assigned favorites/recent/history", () => {
    const assignments: ReviewAssignmentView[] = [
      mkAssignment({
        reviewer_id: "Alice",
        status: "changes_requested",
        requested_tier: "high",
      }),
      mkAssignment({
        reviewer_id: "bob",
        status: "approved",
        requested_tier: "medium",
      }),
    ];

    const candidates = buildRerequestReviewerCandidates({
      assignments,
      favoriteHandles: ["@alice", "carol", "me"],
      recentHandles: ["bob", "dave", "authorUser"],
      historyHandles: ["erin"],
      myGithubId: "ME",
      prAuthorId: "@authoruser",
    });

    expect(candidates).toEqual([
      {
        handle: "alice",
        isAssigned: true,
        isFavorite: true,
        status: "changes_requested",
        requestedTier: "high",
      },
      {
        handle: "bob",
        isAssigned: true,
        isFavorite: false,
        status: "approved",
        requestedTier: "medium",
      },
      {
        handle: "carol",
        isAssigned: false,
        isFavorite: true,
      },
      {
        handle: "dave",
        isAssigned: false,
        isFavorite: false,
      },
      {
        handle: "erin",
        isAssigned: false,
        isFavorite: false,
      },
    ]);
  });

  it("resolves default re-request selection and initial model tier (remembered -> assigned -> default)", () => {
    const assignments: ReviewAssignmentView[] = [
      mkAssignment({
        reviewer_id: "alice",
        status: "changes_requested",
        requested_tier: "high",
      }),
      mkAssignment({
        reviewer_id: "bob",
        status: "approved",
        requested_tier: "low",
      }),
    ];

    expect(resolveDefaultRerequestSelection(assignments, ["Alice"])).toEqual([
      "alice",
    ]);
    expect(resolveDefaultRerequestSelection(assignments, [])).toEqual([
      "alice",
      "bob",
    ]);

    // Remembered tier takes priority
    expect(resolveInitialRerequestTier("low", assignments, ["alice"])).toBe(
      "low"
    );
    // Falls back to first selected assignment's requested_tier when no stored tier
    expect(resolveInitialRerequestTier(null, assignments, ["alice"])).toBe(
      "high"
    );
    // Falls back to default ("medium") when neither stored nor assigned tier exists
    expect(
      resolveInitialRerequestTier(
        null,
        [mkAssignment({ reviewer_id: "carol" })],
        ["carol"]
      )
    ).toBe("medium");
  });
});
