import { describe, expect, it } from "vitest";
import { assignDistinctWorkerPersonas, getWorkerPersona } from "./workerPersona";

describe("workerPersona", () => {
  it("produces deterministic monster persona for the same worktree seed", () => {
    const a = getWorkerPersona("c:/repos/happytext-wt-333");
    const b = getWorkerPersona("C:/Repos/happytext-wt-333 ");
    expect(a).toEqual(b);
    expect(a.name.length).toBeGreaterThan(0);
    expect(a.role.length).toBeGreaterThan(0);
  });

  it("assigns distinct personas across different worktrees", () => {
    const seeds = [
      "c:/repos/app-wt-1",
      "c:/repos/app-wt-2",
      "c:/repos/app-wt-3",
      "c:/repos/app-wt-4",
      "c:/repos/app-wt-5",
    ];
    const names = new Set(seeds.map((s) => getWorkerPersona(s).name));
    expect(names.size).toBeGreaterThanOrEqual(4);
  });

  it("eliminates body, palette, and name overlaps across active working sets up to 48 workers", () => {
    const seeds6 = Array.from({ length: 6 }, (_, i) => `c:/repos/wt-${i}`);
    const map6 = assignDistinctWorkerPersonas(seeds6);
    const personas6 = seeds6.map((s) => map6.get(s)!);
    expect(new Set(personas6.map((p) => p.bodyType)).size).toBe(6);
    expect(new Set(personas6.map((p) => p.palette.body)).size).toBe(6);
    expect(new Set(personas6.map((p) => p.name)).size).toBe(6);

    const seeds48 = Array.from({ length: 48 }, (_, i) => `c:/repos/wt-${i}`);
    const map48 = assignDistinctWorkerPersonas(seeds48);
    const personas48 = seeds48.map((s) => map48.get(s)!);
    expect(
      new Set(personas48.map((p) => `${p.bodyType}:${p.palette.body}`)).size
    ).toBe(48);
    expect(new Set(personas48.map((p) => p.name)).size).toBe(48);

    // Deterministic for the same seed sequence
    const map48Again = assignDistinctWorkerPersonas(seeds48);
    expect(map48Again.get(seeds48[10])).toEqual(map48.get(seeds48[10]));
  });
});
