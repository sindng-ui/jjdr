import { describe, expect, it, vi, beforeEach } from "vitest";
import { mergeAndSortReviewerCandidates } from "../teamReviews";
import type { GithubReviewerCandidate } from "../../types/domain";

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

  it("P0 #5: dispatchQuickReply sends text AND follows up with enter key", async () => {
    await dispatchQuickReply("term-1", "PR #12 코멘트를 지금 등록해 주세요.");
    expect(sendTerminalText).toHaveBeenCalledWith(
      "term-1",
      "PR #12 코멘트를 지금 등록해 주세요.",
      true
    );
    expect(sendTerminalKeys).toHaveBeenCalledWith("term-1", ["enter"]);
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
});
