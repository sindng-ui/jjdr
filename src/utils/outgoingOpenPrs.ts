import type {
  MyAuthoredOpenPr,
  ProjectConfig,
  ReviewRequestWithAssignments,
} from "../types/domain";
import { normalizeRepoKey, resolvePrLatestActivityMs } from "./teamReviews";
import { sortOutgoingReviews } from "./zenReviews";

export type OutgoingPrScope = "requested" | "all";

export type OutgoingRepoSortMode =
  | "recent"
  | "review_first"
  | "unrequested_first"
  | "count"
  | "name"
  | "custom";

export type MergedOutgoingPrItem =
  | {
      kind: "jjdr";
      prKey: string;
      repoKey: string;
      repoUrl: string;
      prNumber: number;
      updatedMs: number;
      review: ReviewRequestWithAssignments;
      projectIds?: string[];
    }
  | {
      kind: "unrequested";
      prKey: string;
      repoKey: string;
      repoUrl: string;
      prNumber: number;
      updatedMs: number;
      openPr: MyAuthoredOpenPr;
    };

export interface OutgoingRepoGroup {
  repoKey: string;
  repoUrl: string;
  displayName: string;
  ownerRepo: string;
  projectColor: string | null;
  items: MergedOutgoingPrItem[];
  jjdrCount: number;
  unrequestedCount: number;
  latestUpdatedMs: number;
}

export interface OutgoingPrsViewPrefs {
  repoSort: OutgoingRepoSortMode;
  manualRepoOrder: string[];
  collapsedRepos: Record<string, true>;
}

export const OUTGOING_PRS_VIEW_PREFS_KEY = "jjdr.outgoing_prs_view.v1";
export const MAX_PERSISTED_REPO_ORDER = 100;
export const MAX_COLLAPSED_REPOS = 100;

export const OUTGOING_REPO_SORT_OPTIONS: ReadonlyArray<{
  value: OutgoingRepoSortMode;
  label: string;
}> = [
  { value: "recent", label: "최근 활동순" },
  { value: "review_first", label: "리뷰중 우선" },
  { value: "unrequested_first", label: "미요청 많은순" },
  { value: "count", label: "PR 많은순" },
  { value: "name", label: "이름순 (A-Z)" },
  { value: "custom", label: "수동 순서" },
];

const VALID_SORT_MODES = new Set<OutgoingRepoSortMode>([
  "recent",
  "review_first",
  "unrequested_first",
  "count",
  "name",
  "custom",
]);

export function makeOutgoingPrKey(repoUrl: string, prNumber: number): string {
  return `${normalizeRepoKey(repoUrl)}#${prNumber}`;
}

export function extractOwnerRepoLabel(repoUrl: string): {
  repoName: string;
  ownerRepo: string;
} {
  const norm = normalizeRepoKey(repoUrl);
  const parts = norm.split("/").filter(Boolean);
  if (parts.length === 0) {
    return { repoName: repoUrl, ownerRepo: repoUrl };
  }
  const repoName = parts[parts.length - 1];
  const ownerRepo =
    parts.length >= 2 ? `${parts[parts.length - 2]}/${repoName}` : repoName;
  return { repoName, ownerRepo };
}

export function matchProjectForRepo(
  repoUrl: string,
  projectIds: readonly string[],
  projects: readonly ProjectConfig[]
): ProjectConfig | null {
  if (projectIds.length > 0) {
    const idSet = new Set(projectIds);
    const byId = projects.find((p) => idSet.has(p.id));
    if (byId) return byId;
  }
  const normRepo = normalizeRepoKey(repoUrl);
  const repoLeaf = normRepo.split("/").pop() ?? "";
  if (!repoLeaf) return null;
  return (
    projects.find((p) => {
      const lowerPath = p.repo_path.toLowerCase();
      return (
        p.name.toLowerCase() === repoLeaf ||
        lowerPath.endsWith(`/${repoLeaf}`) ||
        lowerPath.endsWith(`\\${repoLeaf}`)
      );
    }) ?? null
  );
}

/**
 * Merges jjdr-tracked authored reviews and all open PRs authored by me.
 * Matches against full `allAuthoredReviews` so dismissed cards are never misclassified as unrequested.
 */
export function mergeOutgoingAndOpenPrs(
  allAuthoredReviews: readonly ReviewRequestWithAssignments[],
  myOpenPrs: readonly MyAuthoredOpenPr[]
): MergedOutgoingPrItem[] {
  const byKey = new Map<string, MergedOutgoingPrItem>();

  for (const review of allAuthoredReviews) {
    const repoKey = normalizeRepoKey(review.request.repo_url);
    const prKey = `${repoKey}#${review.request.pr_number}`;
    byKey.set(prKey, {
      kind: "jjdr",
      prKey,
      repoKey,
      repoUrl: review.request.repo_url,
      prNumber: review.request.pr_number,
      updatedMs: resolvePrLatestActivityMs(review),
      review,
    });
  }

  for (const openPr of myOpenPrs) {
    const repoKey = normalizeRepoKey(openPr.repo_url);
    const prKey = `${repoKey}#${openPr.pr_number}`;
    const existing = byKey.get(prKey);
    if (!existing) {
      byKey.set(prKey, {
        kind: "unrequested",
        prKey,
        repoKey,
        repoUrl: openPr.repo_url,
        prNumber: openPr.pr_number,
        updatedMs: openPr.updated_ms ?? 0,
        openPr,
      });
    } else if (existing.kind === "jjdr" && openPr.project_ids.length > 0) {
      existing.projectIds = existing.projectIds
        ? Array.from(new Set([...existing.projectIds, ...openPr.project_ids]))
        : [...openPr.project_ids];
    }
  }

  return Array.from(byKey.values());
}

/**
 * Lightweight O(N) unique PR counter used by the header toggle pill even in default mode.
 */
export function countMergedAllOpenPrs(
  allAuthoredReviews: readonly ReviewRequestWithAssignments[],
  myOpenPrs: readonly MyAuthoredOpenPr[]
): number {
  const keys = new Set<string>();
  for (const review of allAuthoredReviews) {
    keys.add(makeOutgoingPrKey(review.request.repo_url, review.request.pr_number));
  }
  for (const openPr of myOpenPrs) {
    keys.add(makeOutgoingPrKey(openPr.repo_url, openPr.pr_number));
  }
  return keys.size;
}

function sortItemsWithinRepo(
  items: readonly MergedOutgoingPrItem[]
): MergedOutgoingPrItem[] {
  const jjdrItems: Array<Extract<MergedOutgoingPrItem, { kind: "jjdr" }>> = [];
  const unrequestedItems: Array<
    Extract<MergedOutgoingPrItem, { kind: "unrequested" }>
  > = [];

  for (const item of items) {
    if (item.kind === "jjdr") {
      jjdrItems.push(item);
    } else {
      unrequestedItems.push(item);
    }
  }

  const jjdrById = new Map(jjdrItems.map((i) => [i.review.request.request_id, i]));
  const sortedJjdr = sortOutgoingReviews(jjdrItems.map((i) => i.review))
    .map((r) => jjdrById.get(r.request.request_id))
    .filter((i): i is Extract<MergedOutgoingPrItem, { kind: "jjdr" }> => Boolean(i));

  const sortedUnrequested = [...unrequestedItems].sort((a, b) => {
    if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
    return b.prNumber - a.prNumber;
  });

  return [...sortedJjdr, ...sortedUnrequested];
}

export function groupOutgoingPrsByRepo(
  items: readonly MergedOutgoingPrItem[],
  projects: readonly ProjectConfig[]
): OutgoingRepoGroup[] {
  const bucketMap = new Map<
    string,
    {
      repoUrl: string;
      projectIds: Set<string>;
      items: MergedOutgoingPrItem[];
    }
  >();

  for (const item of items) {
    let bucket = bucketMap.get(item.repoKey);
    if (!bucket) {
      bucket = {
        repoUrl: item.repoUrl,
        projectIds: new Set<string>(),
        items: [],
      };
      bucketMap.set(item.repoKey, bucket);
    }
    bucket.items.push(item);
    const pids =
      item.kind === "unrequested" ? item.openPr.project_ids : item.projectIds;
    if (pids && pids.length > 0) {
      for (const pid of pids) {
        bucket.projectIds.add(pid);
      }
    }
  }

  const groups: OutgoingRepoGroup[] = [];
  for (const [repoKey, bucket] of bucketMap.entries()) {
    const matchedProject = matchProjectForRepo(
      bucket.repoUrl,
      Array.from(bucket.projectIds),
      projects
    );
    const { repoName, ownerRepo } = extractOwnerRepoLabel(bucket.repoUrl);
    const sortedItems = sortItemsWithinRepo(bucket.items);

    let jjdrCount = 0;
    let unrequestedCount = 0;
    let latestUpdatedMs = 0;
    for (const item of sortedItems) {
      if (item.kind === "jjdr") jjdrCount++;
      else unrequestedCount++;
      if (item.updatedMs > latestUpdatedMs) {
        latestUpdatedMs = item.updatedMs;
      }
    }

    groups.push({
      repoKey,
      repoUrl: bucket.repoUrl,
      displayName: matchedProject?.name || repoName,
      ownerRepo,
      projectColor: matchedProject?.color ?? null,
      items: sortedItems,
      jjdrCount,
      unrequestedCount,
      latestUpdatedMs,
    });
  }

  return groups;
}

export function sortOutgoingRepoGroups(
  groups: readonly OutgoingRepoGroup[],
  sortMode: OutgoingRepoSortMode,
  manualRepoOrder: readonly string[]
): OutgoingRepoGroup[] {
  const list = [...groups];

  if (sortMode === "custom") {
    const orderIndex = new Map<string, number>();
    manualRepoOrder.forEach((key, idx) => {
      if (!orderIndex.has(key)) orderIndex.set(key, idx);
    });
    return list.sort((a, b) => {
      const ia = orderIndex.get(a.repoKey);
      const ib = orderIndex.get(b.repoKey);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      if (b.latestUpdatedMs !== a.latestUpdatedMs) {
        return b.latestUpdatedMs - a.latestUpdatedMs;
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }

  if (sortMode === "name") {
    return list.sort((a, b) => {
      const cmp = a.displayName.localeCompare(b.displayName);
      if (cmp !== 0) return cmp;
      return a.repoKey.localeCompare(b.repoKey);
    });
  }

  if (sortMode === "count") {
    return list.sort((a, b) => {
      if (b.items.length !== a.items.length) return b.items.length - a.items.length;
      if (b.latestUpdatedMs !== a.latestUpdatedMs) {
        return b.latestUpdatedMs - a.latestUpdatedMs;
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }

  if (sortMode === "review_first") {
    return list.sort((a, b) => {
      const aHas = a.jjdrCount > 0 ? 1 : 0;
      const bHas = b.jjdrCount > 0 ? 1 : 0;
      if (bHas !== aHas) return bHas - aHas;
      if (b.jjdrCount !== a.jjdrCount) return b.jjdrCount - a.jjdrCount;
      if (b.latestUpdatedMs !== a.latestUpdatedMs) {
        return b.latestUpdatedMs - a.latestUpdatedMs;
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }

  if (sortMode === "unrequested_first") {
    return list.sort((a, b) => {
      if (b.unrequestedCount !== a.unrequestedCount) {
        return b.unrequestedCount - a.unrequestedCount;
      }
      if (b.latestUpdatedMs !== a.latestUpdatedMs) {
        return b.latestUpdatedMs - a.latestUpdatedMs;
      }
      return a.displayName.localeCompare(b.displayName);
    });
  }

  // Default: "recent"
  return list.sort((a, b) => {
    if (b.latestUpdatedMs !== a.latestUpdatedMs) {
      return b.latestUpdatedMs - a.latestUpdatedMs;
    }
    return a.displayName.localeCompare(b.displayName);
  });
}

export function moveRepoInOrder(
  visibleKeys: readonly string[],
  repoKey: string,
  direction: "up" | "down"
): string[] {
  const idx = visibleKeys.indexOf(repoKey);
  if (idx === -1) return [...visibleKeys];
  const targetIdx = direction === "up" ? idx - 1 : idx + 1;
  if (targetIdx < 0 || targetIdx >= visibleKeys.length) {
    return [...visibleKeys];
  }
  const next = [...visibleKeys];
  const tmp = next[idx];
  next[idx] = next[targetIdx];
  next[targetIdx] = tmp;
  return next;
}

export function mergeManualRepoOrder(
  nextVisibleKeys: readonly string[],
  prevManualOrder: readonly string[]
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const key of nextVisibleKeys) {
    if (key && !seen.has(key)) {
      seen.add(key);
      merged.push(key);
    }
  }
  for (const key of prevManualOrder) {
    if (key && !seen.has(key)) {
      seen.add(key);
      merged.push(key);
    }
  }
  return merged.slice(0, MAX_PERSISTED_REPO_ORDER);
}

export function capCollapsedRepos(
  collapsed: Record<string, true>
): Record<string, true> {
  const keys = Object.keys(collapsed);
  if (keys.length <= MAX_COLLAPSED_REPOS) return collapsed;
  const trimmed: Record<string, true> = {};
  for (const key of keys.slice(keys.length - MAX_COLLAPSED_REPOS)) {
    trimmed[key] = true;
  }
  return trimmed;
}

function defaultViewPrefs(): OutgoingPrsViewPrefs {
  return {
    repoSort: "recent",
    manualRepoOrder: [],
    collapsedRepos: {},
  };
}

export function readOutgoingPrsViewPrefs(): OutgoingPrsViewPrefs {
  if (typeof window === "undefined") return defaultViewPrefs();
  try {
    const raw = window.localStorage.getItem(OUTGOING_PRS_VIEW_PREFS_KEY);
    if (!raw) return defaultViewPrefs();
    const parsed = JSON.parse(raw) as Partial<OutgoingPrsViewPrefs>;
    const repoSort: OutgoingRepoSortMode =
      parsed.repoSort && VALID_SORT_MODES.has(parsed.repoSort)
        ? parsed.repoSort
        : "recent";
    const manualRepoOrder = Array.isArray(parsed.manualRepoOrder)
      ? mergeManualRepoOrder(
          parsed.manualRepoOrder.filter((x): x is string => typeof x === "string"),
          []
        )
      : [];
    const collapsedRaw: Record<string, true> = {};
    if (parsed.collapsedRepos && typeof parsed.collapsedRepos === "object") {
      for (const [k, v] of Object.entries(parsed.collapsedRepos)) {
        if (k && v === true) collapsedRaw[k] = true;
      }
    }
    return {
      repoSort,
      manualRepoOrder,
      collapsedRepos: capCollapsedRepos(collapsedRaw),
    };
  } catch {
    return defaultViewPrefs();
  }
}

export function writeOutgoingPrsViewPrefs(prefs: OutgoingPrsViewPrefs): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: OutgoingPrsViewPrefs = {
      repoSort: VALID_SORT_MODES.has(prefs.repoSort) ? prefs.repoSort : "recent",
      manualRepoOrder: mergeManualRepoOrder(prefs.manualRepoOrder, []),
      collapsedRepos: capCollapsedRepos(prefs.collapsedRepos),
    };
    window.localStorage.setItem(
      OUTGOING_PRS_VIEW_PREFS_KEY,
      JSON.stringify(normalized)
    );
  } catch {
    // ignore storage quota/unavailable errors
  }
}
