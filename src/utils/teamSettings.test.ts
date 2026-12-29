import { describe, expect, it } from "vitest";
import {
  analyzeModelTierWarnings,
  applyTeamReviewRolePatch,
  createDefaultTeamSettings,
  formatAutoReviewCommandPreview,
  formatCsvTokens,
  formatTierSummaryLabel,
  formatUnattendedAutoReviewSummary,
  getDefaultAutoReviewCliOptions,
  normalizeModelFlagValue,
  normalizeTeamSettings,
  parseCsvTokens,
  resolveTeamReviewRole,
  splitCliOptionTokens,
  validateTeamSettings,
} from "./teamSettings";

describe("teamSettings utilities", () => {
  it("normalizes partial settings with safe defaults (3/3 concurrency, 60s ETag poll, 3-tier models)", () => {
    const def = normalizeTeamSettings(undefined);
    expect(def.enabled).toBe(false);
    expect(def.github_host_override).toBe("");
    expect(def.poll_interval_secs).toBe(60);
    expect(def.enabled_since_ms).toBeNull();
    expect(def.model_tier_high).toEqual({ agent: "", model: "" });
    expect(def.model_tier_medium).toEqual({ agent: "", model: "" });
    expect(def.model_tier_low).toEqual({ agent: "", model: "" });
    expect(def.global_max_auto_review_workers).toBe(3);
    expect(def.per_project_max_workers).toBe(3);
    expect(def.ack_teardown_mode).toBe("on_ack");
    expect(def.reject_excluded_labels).toEqual(["wip", "no-ai-review"]);
    expect(def.auto_sparse_skip_large_dirs).toBe(true);
    expect(def.worktree_sparse_exclude_paths).toEqual([]);
    expect(def.rereview_prompt_template).toContain("{{review_round}}");
    expect(def.rereview_prompt_template).toContain("{{previous_reviewed_sha}}");
    expect(def.comment_fix_prompt_template).toContain("{{reviewer}}");

    const clamped = normalizeTeamSettings({
      enabled: true,
      github_host_override: "github.sec.samsung.net",
      poll_interval_secs: 5,
      enabled_since_ms: 1764601200000,
      global_max_auto_review_workers: 99,
      per_project_max_workers: 0,
      reject_max_queue_size: 100,
      auto_sparse_skip_large_dirs: false,
      worktree_sparse_exclude_paths: [" /subtrees\\big-sdk/ ", "subtrees/big-sdk", "vendor/assets/"],
      rereview_prompt_template: "",
      comment_fix_prompt_template: "PR #{{pr_number}} @{{reviewer}} 수정",
    });
    expect(clamped.github_host_override).toBe("github.sec.samsung.net");
    expect(clamped.poll_interval_secs).toBe(30);
    expect(clamped.enabled_since_ms).toBe(1764601200000);
    expect(clamped.global_max_auto_review_workers).toBe(6);
    expect(clamped.per_project_max_workers).toBe(1);
    expect(clamped.reject_max_queue_size).toBe(20);
    expect(clamped.auto_sparse_skip_large_dirs).toBe(false);
    expect(clamped.worktree_sparse_exclude_paths).toEqual([
      "subtrees/big-sdk",
      "vendor/assets",
    ]);
    expect(clamped.rereview_prompt_template).toBe("");
    expect(clamped.comment_fix_prompt_template).toBe(
      "PR #{{pr_number}} @{{reviewer}} 수정"
    );

    const maxPerProject = normalizeTeamSettings({
      global_max_auto_review_workers: 6,
      per_project_max_workers: 99,
    });
    expect(maxPerProject.global_max_auto_review_workers).toBe(6);
    expect(maxPerProject.per_project_max_workers).toBe(6);
  });

  it("migrates legacy primary/fallback fields into 3-tier settings when new tier fields are absent", () => {
    const migrated = normalizeTeamSettings({
      enabled: true,
      primary_agent: "claude",
      primary_model: "claude-opus-4-5",
      fallback_agent: "gemini",
      fallback_model: "gemini-2.5-flash",
    });
    expect(migrated.model_tier_high).toEqual({
      agent: "claude",
      model: "claude-opus-4-5",
    });
    expect(migrated.model_tier_medium).toEqual({
      agent: "claude",
      model: "claude-opus-4-5",
    });
    expect(migrated.model_tier_low).toEqual({
      agent: "gemini",
      model: "gemini-2.5-flash",
    });

    // Explicit 3-tier fields are never clobbered by legacy fields
    const explicit = normalizeTeamSettings({
      enabled: true,
      primary_agent: "ignored",
      model_tier_high: { agent: "claude", model: "claude-opus-4-5" },
      model_tier_medium: { agent: "", model: "" },
      model_tier_low: { agent: "gemini", model: "gemini-2.5-flash" },
    });
    expect(explicit.model_tier_medium).toEqual({ agent: "", model: "" });
  });

  it("analyzes 3-tier model warnings for identical fallback specs and empty tiers", () => {
    const allEmpty = analyzeModelTierWarnings({
      model_tier_high: { agent: "", model: "" },
      model_tier_medium: { agent: "", model: "" },
      model_tier_low: { agent: "", model: "" },
    });
    expect(allEmpty.map((w) => w.id)).toEqual(["all_tiers_empty"]);

    const sameAsLow = analyzeModelTierWarnings({
      model_tier_high: { agent: "gemini", model: "gemini-2.5-flash" },
      model_tier_medium: { agent: "gemini", model: "gemini-2.5-pro" },
      model_tier_low: { agent: "gemini.cmd", model: "--model GEMINI-2.5-FLASH" },
    });
    expect(sameAsLow).toHaveLength(1);
    expect(sameAsLow[0]).toMatchObject({
      id: "high_same_as_low",
      tier: "high",
      severity: "warn",
    });

    const distinct = analyzeModelTierWarnings({
      model_tier_high: { agent: "claude", model: "claude-opus-4-5" },
      model_tier_medium: { agent: "claude", model: "claude-sonnet-4-5" },
      model_tier_low: { agent: "gemini", model: "gemini-2.5-flash" },
    });
    expect(distinct).toEqual([]);
    expect(formatTierSummaryLabel({ agent: "", model: "gemini-2.5-flash" })).toBe(
      "프로젝트 기본 · gemini-2.5-flash"
    );
  });

  it("parses and formats CSV tokens with case-insensitive deduplication", () => {
    expect(parseCsvTokens(" wip, no-ai-review , WIP, chore \n release/* ")).toEqual([
      "wip",
      "no-ai-review",
      "chore",
      "release/*",
    ]);
    expect(formatCsvTokens(["wip", "chore"])).toBe("wip, chore");
    expect(formatCsvTokens([])).toBe("");
  });

  it("normalizes Gemini model flags and builds accurate CLI preview with GEMINI_MODEL env", () => {
    expect(normalizeModelFlagValue("gemini-3.1-pro-preview")).toBe(
      "gemini-3.1-pro-preview"
    );
    expect(normalizeModelFlagValue("--model gemini-3.1-pro-preview")).toBe(
      "gemini-3.1-pro-preview"
    );
    expect(normalizeModelFlagValue("-m 'gemini-3.1-pro-preview'")).toBe(
      "gemini-3.1-pro-preview"
    );

    const preview = formatAutoReviewCommandPreview(
      "gemini",
      "gemini-3.1-pro-preview"
    );
    expect(preview).toContain("GEMINI_MODEL=gemini-3.1-pro-preview");
    expect(preview).toContain("gemini --model gemini-3.1-pro-preview -y");
  });

  it("formats Claude auto-review CLI preview with --permission-mode auto and without bypass flags", () => {
    const preview = formatAutoReviewCommandPreview(
      "claude",
      "claude-sonnet-4-5"
    );
    expect(preview).toContain("claude --model claude-sonnet-4-5 --permission-mode auto");
    expect(preview).not.toContain("--dangerously-skip-permissions");
    expect(preview).not.toContain("bypassPermissions");
  });

  it("supports custom cli_options and default option lookup in command preview", () => {
    expect(getDefaultAutoReviewCliOptions("claude")).toEqual([
      "--permission-mode auto",
    ]);
    expect(getDefaultAutoReviewCliOptions("codex")).toEqual([
      "--no-daemon",
      "--no-alt-screen",
      "--approve-for-me",
    ]);
    expect(getDefaultAutoReviewCliOptions("gemini")).toEqual(["-y"]);
    expect(getDefaultAutoReviewCliOptions("")).toEqual([]);

    const codexNormalized = normalizeTeamSettings({
      model_tier_high: {
        agent: "codex",
        model: "gpt-5.4",
        cli_options: ["--no-daemon", "--dangerously-bypass-approvals-and-sandbox"],
      },
      model_tier_medium: {
        agent: "codex",
        model: "gpt-5.3-codex",
        cli_options: ["--dangerously-auto-approve"],
      },
      model_tier_low: {
        agent: "claude",
        model: "claude-haiku-4-5",
        cli_options: ["--dangerously-skip-permissions"],
      },
    });
    expect(codexNormalized.model_tier_high.cli_options).toEqual([
      "--no-daemon",
      "--no-alt-screen",
      "--approve-for-me",
    ]);
    expect(codexNormalized.model_tier_medium.cli_options).toEqual([
      "--no-daemon",
      "--no-alt-screen",
      "--approve-for-me",
    ]);
    expect(codexNormalized.model_tier_low.cli_options).toEqual([
      "--dangerously-skip-permissions",
    ]);
    expect(formatAutoReviewCommandPreview("codex", "gpt-5.4")).toBe(
      'codex --model gpt-5.4 --no-daemon --no-alt-screen --approve-for-me "Read .jjdr-review/prompt-<PR>.md ..."'
    );

    expect(
      splitCliOptionTokens(["--permission-mode acceptEdits", '--note "hello world"'])
    ).toEqual(["--permission-mode", "acceptEdits", "--note", "hello world"]);

    const customPreview = formatAutoReviewCommandPreview(
      "claude",
      "claude-opus-4-5",
      ["--permission-mode acceptEdits", "--max-turns 8"]
    );
    expect(customPreview).toBe(
      'claude --model claude-opus-4-5 --permission-mode acceptEdits --max-turns 8 "Read .jjdr-review/prompt-<PR>.md ..."'
    );

    const clearedPreview = formatAutoReviewCommandPreview(
      "gemini",
      "gemini-2.5-flash",
      []
    );
    expect(clearedPreview).toBe(
      'GEMINI_MODEL=gemini-2.5-flash gemini --model gemini-2.5-flash "Read .jjdr-review/prompt-<PR>.md ..."'
    );
  });

  it("validates enabled settings poll interval without requiring any relay fields", () => {
    const def = createDefaultTeamSettings();
    expect(validateTeamSettings(def)).toBeNull();
    expect(validateTeamSettings({ ...def, enabled: true })).toBeNull();
    expect(
      validateTeamSettings({ ...def, enabled: true, poll_interval_secs: 600 })
    ).toBeNull();
    expect(
      validateTeamSettings({ ...def, enabled: true, poll_interval_secs: 10 })
    ).not.toBeNull();
    expect(
      validateTeamSettings({ ...def, enabled: true, poll_interval_secs: 601 })
    ).not.toBeNull();
  });

  it("normalizes ack_teardown_mode across on_ack, immediate, manual, and unknown values", () => {
    expect(normalizeTeamSettings({ ack_teardown_mode: "on_ack" }).ack_teardown_mode).toBe("on_ack");
    expect(normalizeTeamSettings({ ack_teardown_mode: "immediate" }).ack_teardown_mode).toBe("immediate");
    expect(normalizeTeamSettings({ ack_teardown_mode: "manual" }).ack_teardown_mode).toBe("manual");
    expect(normalizeTeamSettings({ ack_teardown_mode: "legacy_unknown" }).ack_teardown_mode).toBe("on_ack");
  });

  it("resolves 3-way review roles, builds cutoff-safe role patches, and formats unattended summary", () => {
    // Legacy/default settings default to `both` (`track_outgoing_prs: true`)
    const def = normalizeTeamSettings(undefined);
    expect(def.track_outgoing_prs).toBe(true);
    expect(resolveTeamReviewRole(def)).toBe("both");

    expect(
      resolveTeamReviewRole({ auto_review_paused: true, track_outgoing_prs: true })
    ).toBe("outgoing_only");
    expect(
      resolveTeamReviewRole({ auto_review_paused: false, track_outgoing_prs: false })
    ).toBe("receiving_only");
    expect(normalizeTeamSettings({ track_outgoing_prs: false }).track_outgoing_prs).toBe(false);

    // OutgoingOnly -> ReceivingOnly advances enabled_since_ms to now
    expect(
      applyTeamReviewRolePatch(
        "receiving_only",
        { auto_review_paused: true, enabled_since_ms: 1_000 },
        9_000
      )
    ).toEqual({
      track_outgoing_prs: false,
      auto_review_paused: false,
      enabled_since_ms: 9_000,
    });

    // Both -> ReceivingOnly preserves existing enabled_since_ms monotonically
    expect(
      applyTeamReviewRolePatch(
        "receiving_only",
        { auto_review_paused: false, enabled_since_ms: 1_000 },
        9_000
      )
    ).toEqual({
      track_outgoing_prs: false,
      auto_review_paused: false,
      enabled_since_ms: 1_000,
    });

    // Unattended 1-line summary formatting
    expect(formatUnattendedAutoReviewSummary(true, "on_ack").line).toBe(
      "수신 전용 · 자동승인 ON · 완료 10분 자동정리"
    );
    expect(formatUnattendedAutoReviewSummary(false, "immediate").line).toBe(
      "수신 전용 · 자동승인 OFF · 완료 즉시 정리"
    );
    expect(formatUnattendedAutoReviewSummary(true, "manual").line).toBe(
      "수신 전용 · 자동승인 ON · 완료 수동 정리"
    );
  });
});
