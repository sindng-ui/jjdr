import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoReviewJob, EnrichedSession } from "../types/domain";
import { useAppStore } from "../store/useAppStore";
import { acknowledgeReadySession } from "./sessionAck";

const mockAckAutoReviewJob = vi.fn().mockResolvedValue(undefined);
const mockAckGemini = vi.fn().mockResolvedValue(undefined);

vi.mock("../services/tauriBridge", () => ({
  ackAutoReviewJob: (...args: unknown[]) => mockAckAutoReviewJob(...args),
  acknowledgeGeminiSession: (...args: unknown[]) => mockAckGemini(...args),
}));

function makeJob(overrides: Partial<AutoReviewJob> = {}): AutoReviewJob {
  return {
    request_id: "req-1",
    repo_url: "github.com/org/repo",
    project_id: "p1",
    project_name: "repo",
    repo_path: "K:/repo",
    pr_number: 42,
    pr_url: "https://github.com/org/repo/pull/42",
    pr_title: "Fix bug",
    base_branch: "main",
    head_branch: "feat/fix",
    head_sha: "abc123",
    author_id: "alice",
    worktree_path: "K:/repo-rev-pr42-abc",
    report_path: "K:/repo-rev-pr42-abc/.jjdr-review/pr-42.md",
    terminal_address: "t-rev-1",
    agent_id: "claude",
    model: "",
    phase: "ready_for_ack",
    fallback_used: false,
    resume_attempts: 0,
    last_error: null,
    created_ms: 1000,
    updated_ms: 2000,
    ...overrides,
  };
}

function makeSession(overrides: Partial<EnrichedSession> = {}): EnrichedSession {
  return {
    address: "t-rev-1",
    terminal: {
      address: "t-rev-1",
      name: "rev-1",
      labels: {},
      argv: ["claude"],
      cwd: "K:/repo-rev-pr42-abc",
      state: "live",
      created_ms: 1000,
      finished_ms: null,
      exit_code: null,
      signal: null,
      screen: "",
      cols: 120,
      rows: 40,
      status: {
        state: "done",
        app: "claude",
        kind: null,
        msg: "Done",
        progress: null,
        title: null,
      },
      status_ms: 2000,
      turn: 1,
      title: "",
      template: null,
      keep: true,
      pid: 100,
      parent: null,
      reason: null,
      foreground: null,
    },
    bucket: "ready",
    priorityScore: 1_000_000,
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: true,
    projectId: "p1",
    projectName: "repo",
    projectColor: "#38bdf8",
    projectGroup: "Default",
    worktreePath: "K:/repo-rev-pr42-abc",
    branch: "pr-42",
    worktree: null,
    previewLines: ["Review done"],
    queuedCount: 0,
    agentLabel: "claude",
    elapsedMs: 1000,
    ...overrides,
  };
}

describe("acknowledgeReadySession auto-review 3-tier matching", () => {
  beforeEach(() => {
    mockAckAutoReviewJob.mockClear();
    mockAckGemini.mockClear();
    useAppStore.getState().setAutoReviewJobs([]);
  });

  it("matches by jjdr.request_id label even if worktreePath differs", () => {
    const job = makeJob({ request_id: "req-by-label", worktree_path: "K:/other-wt" });
    useAppStore.getState().setAutoReviewJobs([job]);
    const session = makeSession({
      worktreePath: "K:/mismatch-wt",
      terminal: {
        ...makeSession().terminal,
        labels: { "jjdr.request_id": "req-by-label" },
      },
    });
    const res = acknowledgeReadySession(session, {
      playSfx: false,
      incrementDailyCount: false,
    });
    expect(res.autoReviewAcked).toBe(true);
    expect(mockAckAutoReviewJob).toHaveBeenCalledWith("req-by-label");
  });

  it("falls back to terminal_address when worktreePath and label are missing", () => {
    const job = makeJob({
      request_id: "req-by-addr",
      worktree_path: null,
      terminal_address: "t-rev-99",
    });
    useAppStore.getState().setAutoReviewJobs([job]);
    const session = makeSession({
      address: "t-rev-99",
      worktreePath: "K:/unmatched",
    });
    const res = acknowledgeReadySession(session, {
      playSfx: false,
      incrementDailyCount: false,
    });
    expect(res.autoReviewAcked).toBe(true);
    expect(mockAckAutoReviewJob).toHaveBeenCalledWith("req-by-addr");
  });

  it("skips ackAutoReviewJob if matched job is already acked", () => {
    const job = makeJob({ request_id: "req-done", phase: "acked" });
    useAppStore.getState().setAutoReviewJobs([job]);
    const session = makeSession({
      terminal: {
        ...makeSession().terminal,
        labels: { "jjdr.request_id": "req-done" },
      },
    });
    const res = acknowledgeReadySession(session, {
      playSfx: false,
      incrementDailyCount: false,
    });
    expect(res.autoReviewAcked).toBe(false);
    expect(mockAckAutoReviewJob).not.toHaveBeenCalled();
  });
});
