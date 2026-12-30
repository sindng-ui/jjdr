import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  formatReviewRequestOutcomeToast,
  mergeAndSortReviewerCandidates,
} from "../teamReviews";
import { resolveFavoriteQuickPicks } from "../reviewerPicker";
import { isSameAuthoredReviews } from "../../store/appStoreHelpers";
import type {
  GithubReviewerCandidate,
  ReviewRequestWithAssignments,
} from "../../types/domain";

vi.mock("../../services/tauriBridge", () => ({
  sendTerminalText: vi.fn().mockResolvedValue(undefined),
  sendTerminalKeys: vi.fn().mockResolvedValue(undefined),
}));

import {
  sendTerminalKeys,
  sendTerminalText,
} from "../../services/tauriBridge";
import { dispatchQuickReply } from "../quickReply";

describe("reviewHardening regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("P0 #5: dispatchQuickReply submits via sendTerminalText(submit=true) without duplicate enter key", async () => {
    await dispatchQuickReply("term-1", "PR #12 코멘트를 지금 등록해 주세요.");
    expect(sendTerminalText).toHaveBeenCalledWith(
      "term-1",
      "PR #12 코멘트를 지금 등록해 주세요.",
      true
    );
    expect(sendTerminalKeys).not.toHaveBeenCalled();
  });

  it("P0 #6 & P1 #8: reviewer candidate filtering excludes effective github_id_override and PR author", () => {
    const repoList: GithubReviewerCandidate[] = [
      { login: "alice", source: "collaborator", already_requested: false },
      { login: "bob", source: "collaborator", already_requested: false },
      { login: "override-me", source: "collaborator", already_requested: false },
    ];
    // Simulate ReviewerPickerModal excluding overrideGithubId (`override-me`) AND PR author (`alice`)
    const effectiveMe = "override-me";
    const prAuthor = "alice";
    const filtered = mergeAndSortReviewerCandidates(
      repoList,
      [],
      [],
      effectiveMe,
      []
    ).filter((c) => c.login.toLowerCase() !== prAuthor);

    expect(filtered.map((c) => c.login)).toEqual(["bob"]);
  });

  it("R1 & R3: formatReviewRequestOutcomeToast surfaces force hint, failed reviewers, and GitHub warnings", () => {
    const skippedForce = formatReviewRequestOutcomeToast(42, [], ["bob"], {
      headShaShort: "abc1234",
      isRerequest: true,
      canForceHint: true,
    });
    expect(skippedForce.tone).toBe("info");
    expect(skippedForce.message).toContain("강제 재요청");

    const warned = formatReviewRequestOutcomeToast(42, ["bob"], [], {
      isRerequest: true,
      warning: "@bob이(가) GitHub 요청 목록에 반영되지 않았습니다",
    });
    expect(warned.tone).toBe("info");
    expect(warned.message).toContain("주의:");
    expect(warned.message).toContain("@bob");

    const partialFailed = formatReviewRequestOutcomeToast(42, ["bob"], [], {
      isRerequest: true,
      failedIds: ["outsider"],
    });
    expect(partialFailed.tone).toBe("success");
    expect(partialFailed.message).toContain("@outsider 지정 실패");
  });

  it("R5: isSameAuthoredReviews detects requested_at_ms and detail changes", () => {
    const base: ReviewRequestWithAssignments = {
      request: {
        request_id: "gh:github.com/org/repo#42@abc",
        repo_url: "github.com/org/repo",
        pr_number: 42,
        pr_url: "https://github.com/org/repo/pull/42",
        pr_title: "PR 42",
        base_branch: "main",
        head_branch: "feat/x",
        head_sha: "abc",
        author_id: "alice",
        created_ms: 1000,
        updated_ms: 2000,
        requested_at_ms: 2000,
      },
      assignments: [
        {
          request_id: "gh:github.com/org/repo#42@abc",
          reviewer_id: "bob",
          status: "requested",
          detail: "GitHub 요청 목록에서 확인되지 않음",
          updated_ms: 2000,
          requested_at_ms: 2000,
          requested_tier: "medium",
        },
      ],
    };

    const updatedReqTs: ReviewRequestWithAssignments = {
      ...base,
      request: { ...base.request, requested_at_ms: 5000 },
      assignments: [{ ...base.assignments[0], requested_at_ms: 5000 }],
    };
    expect(isSameAuthoredReviews([base], [updatedReqTs])).toBe(false);

    const clearedDetail: ReviewRequestWithAssignments = {
      ...base,
      assignments: [{ ...base.assignments[0], detail: null }],
    };
    expect(isSameAuthoredReviews([base], [clearedDetail])).toBe(false);

    const newCommitFlag: ReviewRequestWithAssignments = {
      ...base,
      request: { ...base.request, has_unrequested_new_commit: true },
    };
    expect(isSameAuthoredReviews([base], [newCommitFlag])).toBe(false);
  });

  it("ReviewerPickerModal favorites regression guard: keeps favorites visible, defaults full directory collapsed, and shows English Requested only for jjdr-requested reviewers", () => {
    const teamDir = path.resolve(__dirname, "../../components/team");
    const pickerSource = fs.readFileSync(
      path.join(teamDir, "ReviewerPickerModal.tsx"),
      "utf8"
    );
    const stripSource = fs.readFileSync(
      path.join(teamDir, "FavoriteReviewersStrip.tsx"),
      "utf8"
    );
    const rowSource = fs.readFileSync(
      path.join(teamDir, "ReviewerCandidateRow.tsx"),
      "utf8"
    );
    const manualModalSource = fs.readFileSync(
      path.join(teamDir, "ManualPrReviewModal.tsx"),
      "utf8"
    );

    expect(pickerSource).toContain("resolveFavoriteQuickPicks");
    expect(pickerSource).toContain("FavoriteReviewersStrip");
    expect(pickerSource).toContain("shouldShowAllReviewersPanel");
    expect(pickerSource).toContain("shouldLazyFetchRepoReviewers");
    expect(pickerSource).toContain("isTargetSynced");
    expect(pickerSource).toContain("EMPTY_CANDIDATES");
    expect(pickerSource).toContain("collectJjdrRequestedReviewers");
    expect(pickerSource).toContain("jjdrRequestedSet");
    expect(pickerSource).toContain("s.authoredReviewsByPr[");
    // Guard against v0.9.3 regression that hid favorite chips or showed raw GitHub default reviewers
    expect(pickerSource).not.toContain("alreadyRequestedSet");
    expect(pickerSource).not.toContain("!alreadyRequestedSet.has");

    // FavoriteReviewersStrip: English Requested only for jjdr-requested, never Korean '요청됨' or raw GitHub alreadyRequestedSet
    expect(stripSource).toContain("jjdrRequestedSet");
    expect(stripSource).toContain("Requested");
    expect(stripSource).not.toContain("alreadyRequestedSet");
    expect(stripSource).not.toContain("요청됨");

    // ReviewerCandidateRow: English Requested only for jjdr-requested, never raw GitHub item.already_requested
    expect(rowSource).toContain("jjdrRequested");
    expect(rowSource).toContain("Requested");
    expect(rowSource).not.toContain("item.already_requested");
    expect(rowSource).not.toContain("Already requested");

    // ManualPrReviewModal: English Requested: only for jjdr-requested, never raw GitHub pr.already_requested_reviewers
    expect(manualModalSource).toContain("buildJjdrRequestedByPrMap");
    expect(manualModalSource).toContain("Requested:");
    expect(manualModalSource).toContain("mountedRef");
    expect(manualModalSource).not.toContain("요청됨:");
    expect(manualModalSource).not.toContain("pr.already_requested_reviewers");

    expect(resolveFavoriteQuickPicks(["alice", "bob"], "me", "me")).toEqual([
      "alice",
      "bob",
    ]);
  });
});
