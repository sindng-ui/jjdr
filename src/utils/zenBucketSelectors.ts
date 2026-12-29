import type { DashboardWorkerResult, EnrichedSession } from "../types/domain";
import type { LiveActivityStage } from "./liveDigest";

export type ZenStructuralBucketKey = "needs_you" | "ready" | "running";

const structuralBucketCaches: Record<
  ZenStructuralBucketKey,
  WeakMap<object, EnrichedSession[]>
> = {
  needs_you: new WeakMap<object, EnrichedSession[]>(),
  ready: new WeakMap<object, EnrichedSession[]>(),
  running: new WeakMap<object, EnrichedSession[]>(),
};

/**
 * Returns a WeakMap-cached bucket array keyed on `computedStructureToken`.
 * Guarantees 100% referential stability across 280ms `preview_delta` and 30s
 * `elapsed_delta` ticks so `ZenModeView` and its container tree skip re-renders
 * unless sessions actually enter, leave, or change structural state.
 */
export function selectStructuralBucket(
  state: {
    computed: DashboardWorkerResult;
    computedStructureToken: object;
  },
  bucket: ZenStructuralBucketKey
): EnrichedSession[] {
  const cache = structuralBucketCaches[bucket];
  const cached = cache.get(state.computedStructureToken);
  if (cached !== undefined) return cached;
  const list = state.computed.byBucket[bucket];
  cache.set(state.computedStructureToken, list);
  return list;
}

export function selectSessionByAddressInBucket(
  list: readonly EnrichedSession[],
  address: string
): EnrichedSession | undefined {
  for (let i = 0; i < list.length; i++) {
    if (list[i].address === address) return list[i];
  }
  return undefined;
}

/**
 * Primitive atomic selector for a single session's Worker-precomputed `liveDigest`.
 * Preserves `""` vs `undefined` strictly so callers never fall back on empty digests.
 */
export function selectSessionLiveDigest(
  list: readonly EnrichedSession[],
  address: string
): string | null | undefined {
  const s = selectSessionByAddressInBucket(list, address);
  return s ? s.liveDigest : undefined;
}

export function selectSessionLiveDigestStage(
  list: readonly EnrichedSession[],
  address: string
): LiveActivityStage | null | undefined {
  const s = selectSessionByAddressInBucket(list, address);
  return s ? s.liveDigestStage : undefined;
}

/**
 * Resolves a session's Worker-precomputed `liveDigest` from the target bucket first,
 * falling back to `allSessions` so secondary/filtered Flow workers still receive 280ms
 * live activity digests without breaking O(1) primitive selector isolation.
 */
export function selectSessionLiveDigestFromState(
  computed: DashboardWorkerResult,
  bucket: ZenStructuralBucketKey,
  address: string
): string | null | undefined {
  const primary = selectSessionByAddressInBucket(
    computed.byBucket[bucket],
    address
  );
  if (primary) return primary.liveDigest;
  const fallback = selectSessionByAddressInBucket(
    computed.allSessions,
    address
  );
  return fallback ? fallback.liveDigest : undefined;
}

export function selectSessionLiveDigestStageFromState(
  computed: DashboardWorkerResult,
  bucket: ZenStructuralBucketKey,
  address: string
): LiveActivityStage | null | undefined {
  const primary = selectSessionByAddressInBucket(
    computed.byBucket[bucket],
    address
  );
  if (primary) return primary.liveDigestStage;
  const fallback = selectSessionByAddressInBucket(
    computed.allSessions,
    address
  );
  return fallback ? fallback.liveDigestStage : undefined;
}
