import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_ID,
  getThemePreset,
  normalizeThemeId,
  THEME_PRESETS,
} from "./themes";

describe("themes", () => {
  it("exposes 7 built-in themes including Midnight Slate default and 3 new themes", () => {
    expect(THEME_PRESETS).toHaveLength(7);
    const ids = THEME_PRESETS.map((t) => t.id);
    expect(ids).toEqual([
      "aurora",
      "lounge",
      "nordic",
      "botanical",
      "velvet_plum",
      "espresso_noir",
      "kyoto_paper",
    ]);
  });

  it("uses Midnight Slate palette for default aurora theme and light flag for kyoto_paper", () => {
    const aurora = getThemePreset("aurora");
    expect(aurora.name).toBe("Midnight Slate");
    expect(aurora.isLight).toBe(false);
    expect(aurora.swatches.shell).toBe("#0e1017");
    expect(aurora.swatches.accent).toBe("#7c8cf8");

    const paper = getThemePreset("kyoto_paper");
    expect(paper.isLight).toBe(true);
    expect(paper.swatches.stage).toBe("#f7f4ee");
  });

  it("normalizes valid theme ids and falls back to aurora on unknown values", () => {
    expect(normalizeThemeId("velvet_plum")).toBe("velvet_plum");
    expect(normalizeThemeId("espresso_noir")).toBe("espresso_noir");
    expect(normalizeThemeId("kyoto_paper")).toBe("kyoto_paper");
    expect(normalizeThemeId("unknown_theme")).toBe(DEFAULT_THEME_ID);
    expect(normalizeThemeId(null)).toBe(DEFAULT_THEME_ID);
  });
});
