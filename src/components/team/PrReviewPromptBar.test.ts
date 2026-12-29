import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getPrReviewPromptKey,
  PR_REVIEW_PROMPT_AUTO_DISMISS_MS,
  schedulePrReviewPromptAutoDismiss,
} from "./PrReviewPromptBar";

describe("PrReviewPromptBar 10-minute auto-dismiss", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("auto-dismisses after exactly 10 minutes (600_000ms)", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const candidate = {
      repo_url: "https://github.com/org/repo",
      pr_number: 42,
      head_sha: "abc1234",
    };

    expect(PR_REVIEW_PROMPT_AUTO_DISMISS_MS).toBe(600_000);
    const cleanup = schedulePrReviewPromptAutoDismiss(candidate, onExpire);

    vi.advanceTimersByTime(599_999);
    expect(onExpire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onExpire).toHaveBeenCalledWith(candidate);
    cleanup();
  });

  it("cancels cleanly on unmount or candidate switch without firing stale dismissal", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const first = {
      repo_url: "https://github.com/org/repo",
      pr_number: 42,
      head_sha: "sha-1",
    };
    const second = {
      repo_url: "https://github.com/org/repo",
      pr_number: 43,
      head_sha: "sha-2",
    };

    expect(getPrReviewPromptKey(first)).not.toBe(getPrReviewPromptKey(second));
    const cleanupFirst = schedulePrReviewPromptAutoDismiss(first, onExpire);
    vi.advanceTimersByTime(300_000);
    cleanupFirst();

    const cleanupSecond = schedulePrReviewPromptAutoDismiss(second, onExpire);
    vi.advanceTimersByTime(400_000);
    expect(onExpire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200_000);
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onExpire).toHaveBeenCalledWith(second);
    cleanupSecond();
  });
});
