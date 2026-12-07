import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  archiveOldPlans,
  isPlanMarkdownFile,
  parsePlanDateMs,
} from "./archive-old-plans.mjs";

describe("archive-old-plans", () => {
  it("identifies only plan markdown files and parses YYYY-MM-DD dates", () => {
    expect(isPlanMarkdownFile("perf_optimization_plan_2026-12-01.md")).toBe(true);
    expect(isPlanMarkdownFile("IMPLEMENTATION_PLAN_ISSUES_FIX.md")).toBe(true);
    expect(isPlanMarkdownFile("PERFORMANCE_GUIDELINES.md")).toBe(false);
    expect(isPlanMarkdownFile("test_results_2026-12-01.txt")).toBe(false);

    const parsed = parsePlanDateMs("foo_plan_2026-11-30.md", 0);
    expect(parsed).toBe(Date.parse("2026-11-30T00:00:00Z"));
  });

  it("moves only plan docs strictly older than 7 days and supports dry-run", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jjdr-archive-test-"));
    try {
      const docsDir = path.join(tmp, "docs");
      fs.mkdirSync(docsDir, { recursive: true });
      fs.writeFileSync(path.join(docsDir, "old_plan_2026-11-28.md"), "# old");
      fs.writeFileSync(path.join(docsDir, "recent_plan_2026-12-05.md"), "# recent");
      fs.writeFileSync(path.join(docsDir, "guide_2026-11-20.md"), "# guide");

      const nowMs = Date.parse("2026-12-08T12:00:00Z");

      const dry = archiveOldPlans({ docsDir, nowMs, maxAgeDays: 7, dryRun: true });
      expect(dry.moved.map((m) => m.name)).toEqual(["old_plan_2026-11-28.md"]);
      expect(fs.existsSync(path.join(docsDir, "old_plan_2026-11-28.md"))).toBe(true);

      const real = archiveOldPlans({ docsDir, nowMs, maxAgeDays: 7, dryRun: false });
      expect(real.moved.map((m) => m.name)).toEqual(["old_plan_2026-11-28.md"]);
      expect(fs.existsSync(path.join(docsDir, "old_plan_2026-11-28.md"))).toBe(false);
      expect(
        fs.existsSync(path.join(docsDir, "history", "old_plan_2026-11-28.md"))
      ).toBe(true);
      expect(fs.existsSync(path.join(docsDir, "recent_plan_2026-12-05.md"))).toBe(true);
      expect(fs.existsSync(path.join(docsDir, "guide_2026-11-20.md"))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
