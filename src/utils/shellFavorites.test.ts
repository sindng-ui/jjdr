import { describe, expect, it } from "vitest";
import {
  addShellFavorite,
  deriveDefaultFavoriteLabel,
  isSameFavoritePath,
  MAX_SHELL_FAVORITES,
  normalizeFavoritePathKey,
  normalizeShellFavorites,
  removeShellFavorite,
  updateShellFavorite,
} from "./shellFavorites";

describe("shellFavorites", () => {
  it("normalizes path keys and derives default labels cleanly", () => {
    expect(normalizeFavoritePathKey("C:\\Workspace\\jjdr\\")).toBe(
      "c:/workspace/jjdr"
    );
    expect(normalizeFavoritePathKey("D:\\")).toBe("d:/");
    expect(deriveDefaultFavoriteLabel("C:\\Workspace\\my-scripts\\")).toBe(
      "my-scripts"
    );
    expect(deriveDefaultFavoriteLabel("C:\\")).toBe("C:\\");
    expect(isSameFavoritePath("C:\\Work\\app", "c:/work/app/")).toBe(true);
  });

  it("deduplicates paths case-insensitively and enforces 50-item cap", () => {
    const raw = [
      { id: "1", label: "", path: "C:\\Tools\\Scripts\\" },
      { id: "2", label: "dup", path: "c:/tools/scripts" },
      ...Array.from({ length: 60 }, (_, idx) => ({
        id: `p-${idx}`,
        label: `Dir ${idx}`,
        path: `C:\\Dir\\item-${idx}`,
      })),
    ];
    const normalized = normalizeShellFavorites(raw);
    expect(normalized.length).toBe(MAX_SHELL_FAVORITES);
    expect(normalized[0].label).toBe("Scripts");
    expect(normalized.filter((f) => normalizeFavoritePathKey(f.path) === "c:/tools/scripts").length).toBe(1);
  });

  it("supports add, update with duplicate guard, and remove", () => {
    const first = addShellFavorite([], { path: "C:\\Scripts\\ops", label: "Ops" });
    expect(first.duplicate).toBe(false);
    expect(first.added?.label).toBe("Ops");

    const dup = addShellFavorite(first.next, { path: "c:/scripts/ops/" });
    expect(dup.duplicate).toBe(true);
    expect(dup.added).toBeNull();

    const second = addShellFavorite(first.next, { path: "D:\\Work" });
    expect(second.next.length).toBe(2);

    const dupEdit = updateShellFavorite(second.next, second.next[1].id, {
      path: "C:\\Scripts\\ops",
      label: "Dup",
    });
    expect(dupEdit.duplicate).toBe(true);

    const okEdit = updateShellFavorite(second.next, second.next[1].id, {
      path: "D:\\Work2",
      label: "",
    });
    expect(okEdit.duplicate).toBe(false);
    expect(okEdit.next[1].label).toBe("Work2");

    const afterRemove = removeShellFavorite(okEdit.next, first.added!.id);
    expect(afterRemove.length).toBe(1);
    expect(afterRemove[0].path).toBe("D:\\Work2");
  });
});
