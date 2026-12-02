import { describe, expect, it } from "vitest";
import {
  createDefaultTeamSettings,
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

    const clamped = normalizeTeamSettings({
      enabled: true,
      github_host_override: "github.sec.samsung.net",
      poll_interval_secs: 5,
      enabled_since_ms: 1764601200000,
      global_max_auto_review_workers: 99,
      per_project_max_workers: 0,
      reject_max_queue_size: 100,
    });
    expect(clamped.github_host_override).toBe("github.sec.samsung.net");
    expect(clamped.poll_interval_secs).toBe(30);
    expect(clamped.enabled_since_ms).toBe(1764601200000);
    expect(clamped.global_max_auto_review_workers).toBe(5);
    expect(clamped.per_project_max_workers).toBe(1);
    expect(clamped.reject_max_queue_size).toBe(20);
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
});
