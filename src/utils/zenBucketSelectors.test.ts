import { describe, expect, it } from "vitest";
import type { DashboardWorkerResult, EnrichedSession } from "../types/domain";
import { EMPTY_COMPUTED } from "../store/appStoreHelpers";
import {
  selectSessionByAddressInBucket,
  selectSessionLiveDigest,
  selectSessionLiveDigestStage,
  selectStructuralBucket,
} from "./zenBucketSelectors";

function makeSession(
  address: string,
  liveDigest?: string | null,
  liveDigestStage?: EnrichedSession["liveDigestStage"]
): EnrichedSession {
  return {
    address,
    bucket: "running",
    liveDigest,
    liveDigestStage,
  } as unknown as EnrichedSession;
}

function makeComputed(running: EnrichedSession[]): DashboardWorkerResult {
  return {
    ...EMPTY_COMPUTED,
    byBucket: {
      ...EMPTY_COMPUTED.byBucket,
      running,
    },
  };
}

describe("zenBucketSelectors", () => {
  it("keeps structural bucket reference stable across preview_delta mutations on same token", () => {
    const tokenA = {};
    const firstList = [makeSession("a1", "Reading file", "reading")];
    const secondList = [makeSession("a1", "Running tests", "running")];

    const r1 = selectStructuralBucket(
      { computed: makeComputed(firstList), computedStructureToken: tokenA },
      "running"
    );
    const r2 = selectStructuralBucket(
      { computed: makeComputed(secondList), computedStructureToken: tokenA },
      "running"
    );
    expect(r1).toBe(firstList);
    expect(r2).toBe(firstList);

    const tokenB = {};
    const r3 = selectStructuralBucket(
      { computed: makeComputed(secondList), computedStructureToken: tokenB },
      "running"
    );
    expect(r3).toBe(secondList);
  });

  it("extracts atomic primitive liveDigest and stage while preserving empty strings", () => {
    const list = [
      makeSession("a1", "Editing attach.rs", "editing"),
      makeSession("a2", "", null),
      makeSession("a3", undefined, undefined),
    ];

    expect(selectSessionByAddressInBucket(list, "a1")?.address).toBe("a1");
    expect(selectSessionLiveDigest(list, "a1")).toBe("Editing attach.rs");
    expect(selectSessionLiveDigestStage(list, "a1")).toBe("editing");
    expect(selectSessionLiveDigest(list, "a2")).toBe("");
    expect(selectSessionLiveDigest(list, "a3")).toBeUndefined();
    expect(selectSessionLiveDigest(list, "missing")).toBeUndefined();
  });
});
