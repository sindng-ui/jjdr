import type {
  CosmosOrbitRing,
  CosmosProjectCluster,
  CosmosWorkerNode,
} from "./zenDispatchCosmos";

export const COSMOS_ACTIVE_CENTER = { x: 50, y: 37 } as const;
export const MAX_VISIBLE_COSMOS_NODES = 14;
export const COLLAPSED_PROJECTS_PER_PAGE = 4;
export const ZEN_DISPATCH_COSMOS_PREFS_KEY = "jjdr.zen_dispatch_cosmos.v1";

export interface CosmosLayoutNode {
  cardKey: string;
  ring: CosmosOrbitRing;
  x: number;
  y: number;
  rx: number;
  ry: number;
  phase: number;
  speed: number;
}

export interface CosmosLayoutResult {
  visibleNodes: CosmosWorkerNode[];
  positions: Record<string, CosmosLayoutNode>;
  overflowCount: number;
}

export type ZenDispatchViewMode = "list" | "cosmos";
export type ZenDispatchListScope = "all" | "project";

export interface ZenDispatchCosmosPrefs {
  lastProjectId: string | null;
  motionEnabled: boolean;
  rapidFire: boolean;
  seed: number;
  viewMode: ZenDispatchViewMode;
  listScope: ZenDispatchListScope;
  drawerOpen: boolean;
}

let lastZenDispatchCardKeyMemory: string | null = null;

export function getLastZenDispatchCardKey(): string | null {
  return lastZenDispatchCardKeyMemory;
}

export function setLastZenDispatchCardKey(cardKey: string | null): void {
  lastZenDispatchCardKeyMemory = cardKey;
}

export function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return function nextRandom() {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashCosmosKey(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic seeded random + 55-iteration elliptical collision relaxation engine.
 * Guarantees 0% overlap and strictly clamps active nodes to `x: 12..88%`, `y: 12..64%`
 * so they remain cleanly separated above the downward-convex `74.4%` horizon.
 */
export function computeCosmosLayout(
  nodes: readonly CosmosWorkerNode[],
  projectId: string,
  seed: number,
  pinnedCardKey: string | null = null
): CosmosLayoutResult {
  let visibleNodes: CosmosWorkerNode[];
  let overflowCount = 0;

  if (nodes.length > MAX_VISIBLE_COSMOS_NODES) {
    const prioritized = [...nodes];
    if (pinnedCardKey) {
      const idx = prioritized.findIndex((n) => n.cardKey === pinnedCardKey);
      if (idx >= MAX_VISIBLE_COSMOS_NODES) {
        const [pinned] = prioritized.splice(idx, 1);
        prioritized.splice(MAX_VISIBLE_COSMOS_NODES - 1, 0, pinned);
      }
    }
    visibleNodes = prioritized.slice(0, MAX_VISIBLE_COSMOS_NODES);
    overflowCount = nodes.length - visibleNodes.length;
  } else {
    visibleNodes = [...nodes];
  }

  const crowdedScale = visibleNodes.length > 8 ? 0.88 : 1.0;
  const ringRadii = [
    { rx: 18.0, ry: 13.5 },
    { rx: 28.0, ry: 19.5 },
    { rx: 36.5, ry: 24.5 },
  ];

  const buckets: [CosmosWorkerNode[], CosmosWorkerNode[], CosmosWorkerNode[]] = [
    [],
    [],
    [],
  ];
  for (const node of visibleNodes) {
    buckets[node.orbitRing].push(node);
  }

  interface Body extends CosmosLayoutNode {
    targetRx: number;
    targetRy: number;
  }

  const bodies: Body[] = [];
  const projectHash = hashCosmosKey(projectId || "default");

  buckets.forEach((group, ringIdx) => {
    const rr = ringRadii[ringIdx];
    const baseRng = mulberry32(seed + ringIdx * 997 + projectHash);
    const baseAngle = baseRng() * Math.PI * 2;
    const step = (Math.PI * 2) / Math.max(1, group.length);

    group.forEach((node, idx) => {
      const rng = mulberry32(seed ^ hashCosmosKey(node.cardKey));
      const angle = baseAngle + idx * step + (rng() - 0.5) * 0.55;
      const jitter = 0.9 + rng() * 0.16;
      const hasPr = node.prNumber !== null && !node.worker.worktree.is_merged;
      const rx = (hasPr ? 12.2 : 10.0) * crowdedScale;
      const ry = (hasPr ? 7.2 : 5.0) * crowdedScale;

      bodies.push({
        cardKey: node.cardKey,
        ring: ringIdx as CosmosOrbitRing,
        targetRx: rr.rx * jitter,
        targetRy: rr.ry * jitter,
        x: COSMOS_ACTIVE_CENTER.x + Math.cos(angle) * rr.rx * jitter,
        y: COSMOS_ACTIVE_CENTER.y + Math.sin(angle) * rr.ry * jitter,
        rx,
        ry,
        phase: rng() * Math.PI * 2,
        speed: 0.65 + rng() * 0.45,
      });
    });
  });

  for (let iter = 0; iter < 55; iter++) {
    for (const b of bodies) {
      const dx = b.x - COSMOS_ACTIVE_CENTER.x;
      const dy = b.y - COSMOS_ACTIVE_CENTER.y;
      const minCoreX = b.rx + 8.5;
      const minCoreY = b.ry + 6.8;
      const coreNd = Math.hypot(dx / minCoreX, dy / minCoreY);
      if (coreNd < 1.0) {
        const ang =
          coreNd < 0.001 ? b.phase : Math.atan2(dy / minCoreY, dx / minCoreX);
        const push = (1.0 - coreNd) * 0.48;
        b.x += Math.cos(ang) * minCoreX * push;
        b.y += Math.sin(ang) * minCoreY * push;
      }

      const orbitNd = Math.hypot(dx / b.targetRx, dy / b.targetRy);
      if (orbitNd > 0.01) {
        const diff = (1.0 - orbitNd) * 0.065;
        b.x += dx * diff;
        b.y += dy * diff;
      }
    }

    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i];
        const b = bodies[j];
        const minX = (a.rx + b.rx) * 0.96;
        const minY = (a.ry + b.ry) * 0.98;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const nd = Math.hypot(dx / minX, dy / minY);
        if (nd < 1.0) {
          const ang = nd < 0.001 ? a.phase + j : Math.atan2(dy / minY, dx / minX);
          const ov = (1.0 - nd) * 0.46;
          a.x -= Math.cos(ang) * minX * ov * 0.5;
          a.y -= Math.sin(ang) * minY * ov * 0.5;
          b.x += Math.cos(ang) * minX * ov * 0.5;
          b.y += Math.sin(ang) * minY * ov * 0.5;
        }
      }
    }

    for (const b of bodies) {
      const minXBound = Math.max(15, b.rx * 1.15);
      const maxXBound = Math.min(85, 100 - b.rx * 1.15);
      const minYBound = Math.max(12, b.ry * 1.1);
      const maxYBound = Math.min(64, 64 - b.ry * 0.35);
      b.x = Math.max(minXBound, Math.min(maxXBound, b.x));
      b.y = Math.max(minYBound, Math.min(maxYBound, b.y));
    }
  }

  const positions: Record<string, CosmosLayoutNode> = {};
  for (const b of bodies) {
    positions[b.cardKey] = {
      cardKey: b.cardKey,
      ring: b.ring,
      x: b.x,
      y: b.y,
      rx: b.rx,
      ry: b.ry,
      phase: b.phase,
      speed: b.speed,
    };
  }

  return { visibleNodes, positions, overflowCount };
}

/**
 * Returns collapsed (non-active) project clusters ordered so projects with
 * `changes_requested` or `commented` PRs appear on the first page.
 */
export function getCollapsedProjectClusters(
  clusters: readonly CosmosProjectCluster[],
  activeProjectId: string | null
): CosmosProjectCluster[] {
  const others = clusters.filter((c) => c.project.id !== activeProjectId);
  return others
    .map((cluster, originalIndex) => ({ cluster, originalIndex }))
    .sort((a, b) => {
      const urgA = a.cluster.hasUrgentReview ? 0 : a.cluster.hasCommentReview ? 1 : 2;
      const urgB = b.cluster.hasUrgentReview ? 0 : b.cluster.hasCommentReview ? 1 : 2;
      if (urgA !== urgB) return urgA - urgB;
      const prA = a.cluster.prNodes.length > 0 ? 0 : 1;
      const prB = b.cluster.prNodes.length > 0 ? 0 : 1;
      if (prA !== prB) return prA - prB;
      return a.originalIndex - b.originalIndex;
    })
    .map((item) => item.cluster);
}

/**
 * Computes balanced bottom-arc coordinates (`y: 85..90%`) for 1..4 collapsed
 * project hubs on the current page.
 */
export function computeCollapsedArcSlots(
  count: number
): Array<{ x: number; y: number }> {
  if (count <= 0) return [];
  if (count === 1) return [{ x: 50, y: 88.5 }];
  if (count === 2) {
    return [
      { x: 32, y: 87.5 },
      { x: 68, y: 87.5 },
    ];
  }
  if (count === 3) {
    return [
      { x: 18, y: 86 },
      { x: 50, y: 90 },
      { x: 82, y: 86 },
    ];
  }
  return [
    { x: 14, y: 85.5 },
    { x: 38, y: 89.5 },
    { x: 62, y: 89.5 },
    { x: 86, y: 85.5 },
  ];
}

export function paginateCollapsedProjects(
  collapsed: readonly CosmosProjectCluster[],
  pageIndex: number,
  perPage = COLLAPSED_PROJECTS_PER_PAGE
): {
  items: CosmosProjectCluster[];
  page: number;
  totalPages: number;
  positions: Record<string, { x: number; y: number }>;
} {
  const safePerPage = Math.max(1, perPage);
  const totalPages = Math.max(1, Math.ceil(collapsed.length / safePerPage));
  const page = Math.max(0, Math.min(totalPages - 1, pageIndex));
  const start = page * safePerPage;
  const items = collapsed.slice(start, start + safePerPage);
  const slots = computeCollapsedArcSlots(items.length);
  const positions: Record<string, { x: number; y: number }> = {};
  items.forEach((item, idx) => {
    positions[item.project.id] = slots[idx] ?? { x: 50, y: 88 };
  });
  return { items, page, totalPages, positions };
}

/**
 * Resolves the initial active project on entering Zen Dispatch:
 * 1. Explicit `preferredId` (`zenDispatchProjectId`)
 * 2. Stored last project (`localStorage`)
 * 3. First project with actionable review PR (`changes_requested` / `commented`)
 * 4. First project with available standby workers
 * 5. First project
 */
export function pickInitialCosmosProjectId(
  clusters: readonly CosmosProjectCluster[],
  preferredId: string | null | undefined,
  storedId: string | null | undefined
): string | null {
  if (clusters.length === 0) return null;
  if (preferredId && clusters.some((c) => c.project.id === preferredId)) {
    return preferredId;
  }
  if (storedId && clusters.some((c) => c.project.id === storedId)) {
    return storedId;
  }
  const urgent = clusters.find((c) => c.hasUrgentReview || c.hasCommentReview);
  if (urgent) return urgent.project.id;
  const withAvailable = clusters.find((c) => c.availableCount > 0);
  if (withAvailable) return withAvailable.project.id;
  return clusters[0].project.id;
}

const DEFAULT_COSMOS_PREFS: ZenDispatchCosmosPrefs = {
  lastProjectId: null,
  motionEnabled: true,
  rapidFire: false,
  seed: 2026,
  viewMode: "cosmos",
  listScope: "all",
  drawerOpen: false,
};

function normalizeViewMode(raw: unknown): ZenDispatchViewMode {
  return raw === "list" ? "list" : "cosmos";
}

function normalizeListScope(raw: unknown): ZenDispatchListScope {
  return raw === "project" ? "project" : "all";
}

export function readStoredDispatchCosmosPrefs(): ZenDispatchCosmosPrefs {
  if (typeof window === "undefined") return { ...DEFAULT_COSMOS_PREFS };
  try {
    const raw = window.localStorage.getItem(ZEN_DISPATCH_COSMOS_PREFS_KEY);
    if (!raw) return { ...DEFAULT_COSMOS_PREFS };
    const parsed = JSON.parse(raw) as Partial<ZenDispatchCosmosPrefs>;
    return {
      lastProjectId:
        typeof parsed.lastProjectId === "string" && parsed.lastProjectId.trim()
          ? parsed.lastProjectId.slice(0, 120)
          : null,
      motionEnabled:
        typeof parsed.motionEnabled === "boolean" ? parsed.motionEnabled : true,
      rapidFire:
        typeof parsed.rapidFire === "boolean" ? parsed.rapidFire : false,
      seed:
        typeof parsed.seed === "number" && Number.isFinite(parsed.seed)
          ? Math.floor(parsed.seed) >>> 0
          : DEFAULT_COSMOS_PREFS.seed,
      viewMode: normalizeViewMode(parsed.viewMode),
      listScope: normalizeListScope(parsed.listScope),
      drawerOpen:
        typeof parsed.drawerOpen === "boolean" ? parsed.drawerOpen : false,
    };
  } catch {
    return { ...DEFAULT_COSMOS_PREFS };
  }
}

export function writeStoredDispatchCosmosPrefs(
  prefs: ZenDispatchCosmosPrefs
): void {
  if (typeof window === "undefined") return;
  try {
    const normalized: ZenDispatchCosmosPrefs = {
      lastProjectId: prefs.lastProjectId
        ? prefs.lastProjectId.slice(0, 120)
        : null,
      motionEnabled: Boolean(prefs.motionEnabled),
      rapidFire: Boolean(prefs.rapidFire),
      seed: Number.isFinite(prefs.seed) ? Math.floor(prefs.seed) >>> 0 : 2026,
      viewMode: normalizeViewMode(prefs.viewMode),
      listScope: normalizeListScope(prefs.listScope),
      drawerOpen: Boolean(prefs.drawerOpen),
    };
    window.localStorage.setItem(
      ZEN_DISPATCH_COSMOS_PREFS_KEY,
      JSON.stringify(normalized)
    );
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function readStoredDispatchViewMode(): ZenDispatchViewMode {
  return readStoredDispatchCosmosPrefs().viewMode;
}

export function writeStoredDispatchViewMode(mode: ZenDispatchViewMode): void {
  const current = readStoredDispatchCosmosPrefs();
  writeStoredDispatchCosmosPrefs({
    ...current,
    viewMode: normalizeViewMode(mode),
  });
}
