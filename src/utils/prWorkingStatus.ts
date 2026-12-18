import type {
  AutoMissionInfo,
  AutoReviewJob,
  DashboardWorkerResult,
  EnrichedSession,
  MyAuthoredOpenPr,
  ProjectConfig,
  WorktreeCardMeta,
} from "../types/domain";
import { normalizePath } from "../workers/dashboardLogic";
import { normalizePrNumber, normalizePrUrl } from "./missionDetector";
import { matchProjectForRepo } from "./outgoingOpenPrs";
import { isAutoReviewWorktreePath } from "./radarAutoReview";
import { normalizeRepoKey } from "./teamReviews";
import { cardKeyForSession, isPlainShellSession } from "./worktreeSessions";

export type RunningPrMatchSource =
  | "manual"
  | "auto_branch"
  | "auto_prompt"
  | "branch_only";

export interface RunningPrWorkerEntry {
  session: EnrichedSession;
  cardKey: string;
  worktreePath: string;
  normWorktreePath: string;
  projectId: string | null;
  projectName: string;
  worktreeLabel: string;
  agentLabel: string;
  branch: string;
  isMain: boolean;
  prNumber: number | null;
  prUrl: string | null;
  repoKey: string | null;
  prBadgeHidden: boolean;
  source: RunningPrMatchSource | null;
}

export interface RunningPrWorktreeMatch {
  session: EnrichedSession;
  cardKey: string;
  worktreePath: string;
  normWorktreePath: string;
  projectId: string | null;
  worktreeLabel: string;
  agentLabel: string;
  branch: string;
  source: RunningPrMatchSource;
  count: number;
}

export interface RunningPrWorkerIndex {
  sig: string;
  workers: readonly RunningPrWorkerEntry[];
  projects: readonly ProjectConfig[];
  projectIdsByRepoPrKey: ReadonlyMap<string, ReadonlySet<string>>;
  projectIdsByRepoKey: ReadonlyMap<string, ReadonlySet<string>>;
  repoKeysByProjectId: ReadonlyMap<string, ReadonlySet<string>>;
  matchCache: Map<string, RunningPrWorktreeMatch | null>;
}

export interface RunningPrQuery {
  repoUrl: string;
  prNumber: number;
  headBranch?: string | null;
  projectIds?: readonly string[];
}

export interface BuildRunningPrWorkerIndexInput {
  allSessions: readonly EnrichedSession[];
  worktreeMeta: Record<string, WorktreeCardMeta>;
  myOpenPrs: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  projects: readonly ProjectConfig[];
}

export interface RunningPrStoreSlice {
  computed: DashboardWorkerResult;
  computedStructureToken: object;
  worktreeMeta: Record<string, WorktreeCardMeta>;
  myOpenPrs: readonly MyAuthoredOpenPr[];
  myOpenPrByProjectBranch: Record<string, MyAuthoredOpenPr>;
  autoMissionByWorktree: Record<string, AutoMissionInfo>;
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>;
  projects: readonly ProjectConfig[];
}

export const EMPTY_RUNNING_PR_WORKER_INDEX: RunningPrWorkerIndex = {
  sig: "",
  workers: [],
  projects: [],
  projectIdsByRepoPrKey: new Map(),
  projectIdsByRepoKey: new Map(),
  repoKeysByProjectId: new Map(),
  matchCache: new Map(),
};

const MAX_PR_WORKING_MATCH_CACHE = 256;

const SOURCE_PRIORITY: Record<RunningPrMatchSource, number> = {
  manual: 0,
  auto_branch: 1,
  auto_prompt: 2,
  branch_only: 3,
};

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) {
    set = new Set<string>();
    map.set(key, set);
  }
  set.add(value);
}

function putMatchCache(
  cache: Map<string, RunningPrWorktreeMatch | null>,
  key: string,
  val: RunningPrWorktreeMatch | null
): void {
  if (cache.size >= MAX_PR_WORKING_MATCH_CACHE && !cache.has(key)) {
    cache.clear();
  }
  cache.set(key, val);
}

const PR_URL_PATH_RE =
  /^(https?:\/\/[^\s<>"'`)\]]+?)\/(?:pull|pulls|merge_requests|pull-requests)\/\d{1,7}(?:[/#?].*)?$/i;

function basenameFromPath(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

/**
 * Extracts normalized `host/owner/repo` key from a PR URL (e.g. `https://github.com/org/repo/pull/123`).
 */
export function extractRepoKeyFromPrUrl(prUrl?: string | null): string | null {
  const clean = normalizePrUrl(prUrl);
  if (!clean) return null;
  const match = clean.match(PR_URL_PATH_RE);
  if (!match?.[1]) return null;
  const repoKey = normalizeRepoKey(match[1]);
  return repoKey || null;
}

function isAutoReviewSession(
  session: EnrichedSession,
  normWt: string,
  autoReviewJobsByWorktree: Record<string, AutoReviewJob>
): boolean {
  if (session.terminal.labels["jjdr.role"] === "auto_review") return true;
  if (isAutoReviewWorktreePath(session.worktreePath)) return true;
  if (Boolean(autoReviewJobsByWorktree[normWt])) return true;
  return false;
}

/**
 * Builds an immutable index of all currently running non-auto-review AI worktrees on this PC,
 * resolving each worktree's PR binding with the exact same priority as `worktreePrBadge.ts`.
 */
export function buildRunningPrWorkerIndex(
  input: BuildRunningPrWorkerIndexInput
): RunningPrWorkerIndex {
  const {
    allSessions,
    worktreeMeta,
    myOpenPrs,
    myOpenPrByProjectBranch,
    autoMissionByWorktree,
    autoReviewJobsByWorktree,
    projects,
  } = input;

  // Dedupe running AI sessions per normalized worktree path (pick highest-priority live running AI).
  const bestByWorktree = new Map<string, EnrichedSession>();
  for (const s of allSessions) {
    if (s.terminal.state !== "live" || s.bucket !== "running") continue;
    if (isPlainShellSession(s)) continue;
    const normWt = normalizePath(s.worktreePath);
    if (!normWt) continue;
    if (isAutoReviewSession(s, normWt, autoReviewJobsByWorktree)) continue;

    const existing = bestByWorktree.get(normWt);
    if (
      !existing ||
      s.priorityScore < existing.priorityScore ||
      (s.priorityScore === existing.priorityScore &&
        (s.terminal.created_ms ?? 0) < (existing.terminal.created_ms ?? 0))
    ) {
      bestByWorktree.set(normWt, s);
    }
  }

  if (bestByWorktree.size === 0) {
    return EMPTY_RUNNING_PR_WORKER_INDEX;
  }

  const projectIdsByRepoPrKey = new Map<string, Set<string>>();
  const projectIdsByRepoKey = new Map<string, Set<string>>();
  const repoKeysByProjectId = new Map<string, Set<string>>();
  for (const pr of myOpenPrs) {
    const repoKey = normalizeRepoKey(pr.repo_url);
    if (!repoKey) continue;
    const prKey = `${repoKey}#${pr.pr_number}`;
    for (const pid of pr.project_ids) {
      if (!pid) continue;
      addToMapSet(projectIdsByRepoPrKey, prKey, pid);
      addToMapSet(projectIdsByRepoKey, repoKey, pid);
      addToMapSet(repoKeysByProjectId, pid, repoKey);
    }
  }

  const workers: RunningPrWorkerEntry[] = [];
  for (const [normWt, session] of bestByWorktree.entries()) {
    const cardMeta = worktreeMeta[normWt];
    const isMain = Boolean(session.worktree?.is_main);
    const branch = session.branch || session.worktree?.branch || "";
    const worktreeLabel =
      cardMeta?.display_name?.trim() ||
      branch ||
      basenameFromPath(session.worktreePath) ||
      session.projectName;
    const agentLabel = session.agentLabel || "AI";

    let prNumber: number | null = null;
    let prUrl: string | null = null;
    let repoKey: string | null = null;
    let prBadgeHidden = false;
    let source: RunningPrMatchSource | null = null;

    // Priority 1: Explicit manual PR override (`worktreeMeta.pr_number`)
    const manualPr = normalizePrNumber(cardMeta?.pr_number);
    if (manualPr !== null) {
      prNumber = manualPr;
      const matchedOpen = session.projectId
        ? myOpenPrs.find(
            (p) =>
              p.pr_number === manualPr &&
              p.project_ids.includes(session.projectId!)
          )
        : undefined;
      prUrl =
        normalizePrUrl(cardMeta?.pr_url) ??
        normalizePrUrl(matchedOpen?.pr_url) ??
        null;
      repoKey =
        extractRepoKeyFromPrUrl(prUrl) ??
        (matchedOpen ? normalizeRepoKey(matchedOpen.repo_url) || null : null);
      source = "manual";
    } else if (cardMeta?.pr_badge_hidden) {
      // Priority 2: Explicit hide suppresses auto-detection
      prBadgeHidden = true;
    } else {
      // Priority 3: Auto-detected authored open PR by project + branch (non-main worktrees)
      const autoOpenPr =
        !isMain && session.projectId && branch
          ? myOpenPrByProjectBranch[`${session.projectId}::${branch}`]
          : undefined;
      const autoBranchPr = autoOpenPr
        ? normalizePrNumber(autoOpenPr.pr_number)
        : null;
      if (autoOpenPr && autoBranchPr !== null) {
        prNumber = autoBranchPr;
        prUrl = normalizePrUrl(autoOpenPr.pr_url);
        repoKey =
          normalizeRepoKey(autoOpenPr.repo_url) ||
          extractRepoKeyFromPrUrl(prUrl);
        source = "auto_branch";
      } else {
        // Priority 4: Prompt-derived PR mission (excluding review missions)
        const autoMission = autoMissionByWorktree[normWt];
        const promptPr =
          autoMission &&
          autoMission.source === "prompt" &&
          autoMission.kind !== "review"
            ? normalizePrNumber(autoMission.prNumber)
            : null;
        if (autoMission && promptPr !== null) {
          prNumber = promptPr;
          prUrl = normalizePrUrl(autoMission.prUrl);
          repoKey = extractRepoKeyFromPrUrl(prUrl);
          source = "auto_prompt";
        }
      }
    }

    // Skip unmatchable workers early (main worktrees without PR badge or hidden PR badge)
    if (prNumber === null && (isMain || prBadgeHidden)) continue;

    workers.push({
      session,
      cardKey: cardKeyForSession(session),
      worktreePath: session.worktreePath,
      normWorktreePath: normWt,
      projectId: session.projectId,
      projectName: session.projectName,
      worktreeLabel,
      agentLabel,
      branch,
      isMain,
      prNumber,
      prUrl,
      repoKey,
      prBadgeHidden,
      source,
    });
  }

  if (workers.length === 0) {
    return EMPTY_RUNNING_PR_WORKER_INDEX;
  }

  workers.sort((a, b) => a.normWorktreePath.localeCompare(b.normWorktreePath));

  const workerSig = workers
    .map(
      (w) =>
        `${w.normWorktreePath}|${w.session.address}|${w.projectId ?? ""}|${w.worktreeLabel}|${w.agentLabel}|${w.branch}|${w.prNumber ?? ""}|${w.repoKey ?? ""}|${w.source ?? ""}`
    )
    .join("\n");
  const repoLinkSig = Array.from(projectIdsByRepoKey.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([rk, pids]) => `${rk}=${Array.from(pids).sort().join(",")}`)
    .join(";");
  const sig = repoLinkSig ? `${workerSig}\n@${repoLinkSig}` : workerSig;

  return {
    sig,
    workers,
    projects,
    projectIdsByRepoPrKey,
    projectIdsByRepoKey,
    repoKeysByProjectId,
    matchCache: new Map(),
  };
}

/**
 * Resolves the highest-priority local running worktree currently modifying a target PR,
 * enforcing multi-repo isolation so identically numbered PRs in different repositories never collide.
 * Results are cached per immutable `RunningPrWorkerIndex` for stable `React.memo` references.
 */
export function findRunningWorkerForPr(
  index: RunningPrWorkerIndex,
  query: RunningPrQuery
): RunningPrWorktreeMatch | null {
  if (index.workers.length === 0) return null;
  const targetPr = normalizePrNumber(query.prNumber);
  if (targetPr === null) return null;

  const targetRepoKey = normalizeRepoKey(query.repoUrl);
  const normHeadBranch = (query.headBranch ?? "").trim().toLowerCase();
  const extraPids = query.projectIds ?? [];
  const cacheKey = `${targetRepoKey}#${targetPr}|${normHeadBranch}|${extraPids.join(",")}`;

  const cached = index.matchCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const targetProjectIds = new Set<string>();
  for (const pid of extraPids) {
    if (pid) targetProjectIds.add(pid);
  }
  if (targetRepoKey) {
    const indexedPids = index.projectIdsByRepoPrKey.get(
      `${targetRepoKey}#${targetPr}`
    );
    if (indexedPids) {
      for (const pid of indexedPids) targetProjectIds.add(pid);
    }
    const repoPids = index.projectIdsByRepoKey.get(targetRepoKey);
    if (repoPids) {
      for (const pid of repoPids) targetProjectIds.add(pid);
    }
  }
  const matchedProject = matchProjectForRepo(
    query.repoUrl,
    extraPids,
    index.projects
  );
  if (matchedProject?.id) {
    targetProjectIds.add(matchedProject.id);
  }

  const candidates: Array<{
    worker: RunningPrWorkerEntry;
    source: RunningPrMatchSource;
  }> = [];

  for (const w of index.workers) {
    // Repo safety guard A: explicit worker repoKey must match targetRepoKey
    if (w.repoKey && targetRepoKey && w.repoKey !== targetRepoKey) {
      continue;
    }

    // Repo safety guard B: when target repo resolves to local project(s), worker project must match
    if (targetProjectIds.size > 0 && w.projectId) {
      if (!targetProjectIds.has(w.projectId)) {
        continue;
      }
    }

    // Repo safety guard C: when target repo didn't resolve locally, reject workers whose project is known to belong exclusively to other repos
    if (targetProjectIds.size === 0 && w.projectId && targetRepoKey) {
      const knownRepos = index.repoKeysByProjectId.get(w.projectId);
      if (knownRepos && knownRepos.size > 0 && !knownRepos.has(targetRepoKey)) {
        continue;
      }
    }

    if (w.prNumber === targetPr) {
      candidates.push({
        worker: w,
        source: w.source ?? "manual",
      });
      continue;
    }

    // Priority 5: Fallback branch match when no explicit PR override/hide is set
    if (
      !w.prBadgeHidden &&
      w.prNumber === null &&
      !w.isMain &&
      normHeadBranch &&
      w.branch.trim().toLowerCase() === normHeadBranch &&
      (targetProjectIds.size > 0
        ? Boolean(w.projectId && targetProjectIds.has(w.projectId))
        : true)
    ) {
      candidates.push({
        worker: w,
        source: "branch_only",
      });
    }
  }

  if (candidates.length === 0) {
    putMatchCache(index.matchCache, cacheKey, null);
    return null;
  }

  candidates.sort((a, b) => {
    const pa = SOURCE_PRIORITY[a.source];
    const pb = SOURCE_PRIORITY[b.source];
    if (pa !== pb) return pa - pb;
    if (a.worker.session.priorityScore !== b.worker.session.priorityScore) {
      return a.worker.session.priorityScore - b.worker.session.priorityScore;
    }
    return a.worker.normWorktreePath.localeCompare(b.worker.normWorktreePath);
  });

  const best = candidates[0];
  const result: RunningPrWorktreeMatch = {
    session: best.worker.session,
    cardKey: best.worker.cardKey,
    worktreePath: best.worker.worktreePath,
    normWorktreePath: best.worker.normWorktreePath,
    projectId: best.worker.projectId,
    worktreeLabel: best.worker.worktreeLabel,
    agentLabel: best.worker.agentLabel,
    branch: best.worker.branch,
    source: best.source,
    count: candidates.length,
  };

  putMatchCache(index.matchCache, cacheKey, result);
  return result;
}

export {
  formatPrWorkingTooltip,
  getCachedRunningPrWorkerIndex,
  selectRunningPrWorkersSig,
} from "./prWorkingStatusCache";
