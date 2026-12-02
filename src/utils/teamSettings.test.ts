import { describe, expect, it } from "vitest";
import {
  buildReviewRoundTierSummary,
  createDefaultTeamSettings,
  describeTierRowRange,
  formatAutoReviewCommandPreview,
  formatCsvTokens,
  normalizeModelFlagValue,
  normalizeTeamSettings,
  parseCsvTokens,
  validateTeamSettings,
} from "./teamSettings";

describe("teamSettings utilities", () => {
  it("normalizes partial/legacy settings with safe defaults (3/3 concurrency & 60s ETag poll)", () => {
    const def = normalizeTeamSettings(undefined);
    expect(def.enabled).toBe(false);
    expect(def.github_host_override).toBe("");
    expect(def.poll_interval_secs).toBe(60);
    expect(def.enabled_since_ms).toBeNull();
    expect(def.global_max_auto_review_workers).toBe(3);
    expect(def.per_project_max_workers).toBe(3);
    expect(def.ack_teardown_mode).toBe("on_ack");
    expect(def.reject_excluded_labels).toEqual(["wip", "no-ai-review"]);
    expect(def.rereview_prompt_template).toContain("{{review_round}}");
    expect(def.rereview_prompt_template).toContain("{{previous_reviewed_sha}}");

    const clamped = normalizeTeamSettings({
      enabled: true,
      github_host_override: "github.sec.samsung.net",
      poll_interval_secs: 5,
      enabled_since_ms: 1764601200000,
      global_max_auto_review_workers: 99,
      per_project_max_workers: 0,
      reject_max_queue_size: 100,
      rereview_prompt_template: "",
    });
    expect(clamped.github_host_override).toBe("github.sec.samsung.net");
    expect(clamped.poll_interval_secs).toBe(30);
    expect(clamped.enabled_since_ms).toBe(1764601200000);
    expect(clamped.global_max_auto_review_workers).toBe(5);
    expect(clamped.per_project_max_workers).toBe(1);
    expect(clamped.reject_max_queue_size).toBe(20);
    // Explicitly cleared re-review prompt stays empty so backend falls back to 1st-review prompt
    expect(clamped.rereview_prompt_template).toBe("");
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

  it("validates enabled settings poll interval without requiring any relay fields", () => {
    const def = createDefaultTeamSettings();
    expect(validateTeamSettings(def)).toBeNull();
    expect(validateTeamSettings({ ...def, enabled: true })).toBeNull();
    expect(
      validateTeamSettings({ ...def, enabled: true, poll_interval_secs: 10 })
    ).not.toBeNull();
  });

  it("builds round-based re-review model tier summaries and range labels", () => {
    const tiers = [
      { min_round: 2, agent: "", model: "claude-sonnet-4-5" },
      { min_round: 4, agent: "gemini", model: "gemini-2.5-flash" },
    ];
    const summary = buildReviewRoundTierSummary(
      "claude",
      "claude-opus-4-5",
      tiers
    );
    expect(summary.map((s) => s.label)).toEqual(["1차", "2~3차", "4차+"]);
    expect(summary[0]).toMatchObject({
      agentLabel: "claude",
      modelLabel: "claude-opus-4-5",
      isPrimary: true,
    });
    expect(summary[1]).toMatchObject({
      agentLabel: "claude",
      modelLabel: "claude-sonnet-4-5",
      isPrimary: false,
    });
    expect(summary[2]).toMatchObject({
      agentLabel: "gemini",
      modelLabel: "gemini-2.5-flash",
      isPrimary: false,
    });

    expect(describeTierRowRange(tiers, 0)).toEqual({
      label: "2~3차",
      isDuplicate: false,
    });
    expect(describeTierRowRange(tiers, 1)).toEqual({
      label: "4차 이후",
      isDuplicate: false,
    });
  });
});
