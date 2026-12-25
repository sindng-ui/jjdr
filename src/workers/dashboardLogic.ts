import type {
  AckedSessionSnapshot,
  AttentionBucket,
  AutoApproveScope,
  DashboardCounts,
  DashboardWorkerResult,
  EnrichedSession,
  MatrixProjectLane,
  ProjectConfig,
  TerminalInfo,
  TerminalPreview,
  WorktreeCardMeta,
  WorktreeInfo,
} from "../types/domain";
import { extractLiveActivityDetail } from "../utils/liveDigest";

export interface DashboardComputeInput {
  terminals: TerminalInfo[];
  previews: Record<string, TerminalPreview>;
  projects: ProjectConfig[];
  worktreesByProject: Record<string, WorktreeInfo[]>;
  ackTurns: Record<string, number>;
  ackedSnapshots?: Record<string, AckedSessionSnapshot>;
  queuedPrompts: Record<string, string[]>;
  worktreeMeta?: Record<string, WorktreeCardMeta>;
  worktreeOrderByProject?: Record<string, string[]>;
  stuckMinutesThreshold: number;
  searchQuery: string;
  activeGroup: string;
  selectedProjectId?: string | null;
  nowMs: number;
}

const BUCKET_RANK: Record<AttentionBucket, number> = {
  needs_you: 0,
  ready: 1,
  running: 2,
  idle: 3,
};

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

const SYSTEM_PATH_PREFIXES = [
  "c:/windows",
  "c:/program files",
  "c:/program files (x86)",
  "c:/programdata",
  "c:/system volume information",
  "c:/system32",
  "c:/syswow64",
  "c:/system",
  "c:/recovery",
];

/**
 * Returns true if the normalized path is an OS/system directory that should never
 * surface as an unassigned Mission Control card (e.g. failed helper commands in C:\Windows\System32).
 */
export function isSystemPath(path: string): boolean {
  const norm = normalizePath(path);
  if (!norm) return false;
  return SYSTEM_PATH_PREFIXES.some(
    (prefix) => norm === prefix || norm.startsWith(`${prefix}/`)
  );
}

/**
 * True only when herdr-core explicitly reports a live permission-approval prompt.
 * Prevents showing false "승인" buttons for Stuck (long working), Error, or general Question states.
 */
export function isPermissionApprovalPending(t: TerminalInfo | null | undefined): boolean {
  if (!t || t.state !== "live") return false;
  const st = (t.status?.state ?? "").trim().toLowerCase();
  if (st !== "blocked") return false;
  const kind = (t.status?.kind ?? "").trim().toLowerCase();
  return kind === "permission" || kind === "approval" || kind === "confirm";
}

const AUTO_REVIEW_WORKTREE_DIR_PATTERN = /-rev-pr\d+-[a-z0-9]+$/i;

/**
 * Mirrors Rust `herdr::auto_approve::is_auto_review_terminal`: matches sessions tagged with
 * `jjdr.role=auto_review`, non-empty `jjdr.request_id`, or ephemeral `*-rev-pr<digits>-<alnum>` paths.
 */
export function isAutoReviewTerminal(t: TerminalInfo | null | undefined): boolean {
  if (!t) return false;
  if (t.labels?.["jjdr.role"] === "auto_review") return true;
  if ((t.labels?.["jjdr.request_id"] ?? "").trim().length > 0) return true;
  const candidates = [t.labels?.["jjdr.worktree"], t.cwd];
  for (const raw of candidates) {
    if (!raw) continue;
    const base = raw.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";
    if (AUTO_REVIEW_WORKTREE_DIR_PATTERN.test(base)) return true;
  }
  return false;
}

/**
 * Scope-aware permission approval check matching backend `AutoApproveScope`.
 */
export function isPermissionApprovalPendingForScope(
  t: TerminalInfo | null | undefined,
  scope: AutoApproveScope
): boolean {
  if (!isPermissionApprovalPending(t)) return false;
  return scope === "all" ? true : isAutoReviewTerminal(t);
}

const PLAIN_SHELL_NAMES = new Set([
  "shell",
  "pwsh",
  "powershell",
  "cmd",
  "bash",
  "zsh",
  "sh",
  "fish",
]);

function normalizeBinName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? raw;
  return base.replace(/\.exe$/i, "").trim().toLowerCase();
}

/**
 * True when a terminal is just a plain interactive shell (pwsh/cmd/bash)
 * with no AI CLI currently active in `status.app` or `foreground.name`.
 */
export function isPlainShellTerminal(t: TerminalInfo): boolean {
  const statusApp = t.status?.app ? normalizeBinName(t.status.app) : "";
  if (statusApp && !PLAIN_SHELL_NAMES.has(statusApp)) {
    return false;
  }
  const fgName = t.foreground?.name ? normalizeBinName(t.foreground.name) : "";
  if (fgName && !PLAIN_SHELL_NAMES.has(fgName)) {
    return false;
  }
  const labeledAgent = t.labels["jjdr.agent"]
    ? normalizeBinName(t.labels["jjdr.agent"])
    : "";
  if (labeledAgent) {
    return PLAIN_SHELL_NAMES.has(labeledAgent);
  }
  if (t.template) {
    return PLAIN_SHELL_NAMES.has(normalizeBinName(t.template));
  }
  if (t.argv.length > 0) {
    return PLAIN_SHELL_NAMES.has(normalizeBinName(t.argv[0]));
  }
  return true;
}

export function computeSessionDigest(
  t: TerminalInfo,
  previewLines: string[] = []
): string {
  const msg = t.status?.msg?.trim();
  if (msg) return msg;
  const last = previewLines[previewLines.length - 1]?.trim();
  return last || "";
}

const AUTO_REVIEW_TRUST_GRACE_MS = 15_000;
const AUTO_REVIEW_TRUST_PATTERN =
  /do you trust|trust\s+(this\s+)?(folder|directory|workspace|files)|yes,\s*i\s*trust|trust\s+folder/i;
const EXPLICIT_SECURITY_WARNING_PATTERN =
  /critical\s+security\s+warning|security\s+warnings?|untrusted\s+command\s+flags|build\s+file\s+modification|caution:\s*build\s+configuration|deceptive\s+url|prompt\s+injection|policies\s+detected/i;

export function isExplicitSecurityWarning(
  msg: string,
  previewLines: readonly string[] = []
): boolean {
  if (msg && EXPLICIT_SECURITY_WARNING_PATTERN.test(msg)) return true;
  if (previewLines.length > 0) {
    const tail = previewLines.slice(-20).join("\n");
    if (EXPLICIT_SECURITY_WARNING_PATTERN.test(tail)) return true;
  }
  return false;
}

/**
 * True while a newly spawned unattended `auto_review` session is transiently in `blocked`
 * waiting for Folder Trust auto-confirmation in the backend, so it stays in `running`
 * instead of popping open the foreground terminal drawer or stealing focus.
 * Explicit security warnings are NEVER suppressed so human reviewers see them immediately.
 */
export function isAutoReviewFolderTrustPending(
  t: TerminalInfo,
  previewLines: readonly string[] = [],
  nowMs = Date.now()
): boolean {
  if (t.labels["jjdr.role"] !== "auto_review") return false;
  if (t.state !== "live" || t.status?.state !== "blocked") return false;
  const msg = t.status?.msg ?? "";
  if (isExplicitSecurityWarning(msg, previewLines)) return false;
  if (msg && AUTO_REVIEW_TRUST_PATTERN.test(msg)) return true;
  if (previewLines.length > 0) {
    const tail = previewLines.slice(-12).join("\n");
    if (AUTO_REVIEW_TRUST_PATTERN.test(tail)) return true;
  }
  const ageMs = Math.max(0, nowMs - (t.created_ms ?? nowMs));
  return ageMs < AUTO_REVIEW_TRUST_GRACE_MS;
}

export function classifyBucket(
  t: TerminalInfo,
  ackTurn: number,
  stuckMinutesThreshold: number,
  nowMs: number,
  ackedSnapshot?: AckedSessionSnapshot | null,
  currentDigest = "",
  previewLines: readonly string[] = []
): { bucket: AttentionBucket; isStuck: boolean; stuckMinutes: number; unackedDone: boolean; elapsedMs: number } {
  const st = (t.status?.state ?? "").trim().toLowerCase();
  const sinceMs = t.status_ms ?? t.created_ms ?? nowMs;
  const elapsedMs = Math.max(0, nowMs - sinceMs);

  if (t.state === "finished") {
    const failed = (t.exit_code ?? 0) !== 0;
    return {
      bucket: failed ? "needs_you" : "idle",
      isStuck: false,
      stuckMinutes: 0,
      unackedDone: false,
      elapsedMs,
    };
  }

  if (
    st === "blocked" ||
    st === "waiting" ||
    st === "input" ||
    st === "needs_input" ||
    st === "error"
  ) {
    if (st === "blocked" && isAutoReviewFolderTrustPending(t, previewLines, nowMs)) {
      return {
        bucket: "running",
        isStuck: false,
        stuckMinutes: 0,
        unackedDone: false,
        elapsedMs,
      };
    }
    return {
      bucket: "needs_you",
      isStuck: false,
      stuckMinutes: 0,
      unackedDone: false,
      elapsedMs,
    };
  }

  if (st === "working") {
    const mins = Math.floor(elapsedMs / 60_000);
    const isStuck = stuckMinutesThreshold > 0 && mins >= stuckMinutesThreshold;
    // Keep actively working sessions in `running` so long-running AI tasks never intrude
    // into Zen Mode or trigger repeated background notifications; `isStuck` acts as a soft warning hint only.
    return {
      bucket: "running",
      isStuck,
      stuckMinutes: mins,
      unackedDone: false,
      elapsedMs,
    };
  }

  // Plain shell prompts (e.g. PS C:\repo>) increment `turn` on startup/commands
  // and must stay in `idle` (Standby) instead of turning Worktree cards green as "Ready".
  if (!isPlainShellTerminal(t)) {
    const ackedByTurn = t.turn > 0 && ackTurn >= t.turn;
    const ackedBySnapshot = Boolean(
      ackedSnapshot &&
        t.turn <= ackedSnapshot.turn &&
        (t.turn === 0 ||
          !ackedSnapshot.digest ||
          currentDigest === ackedSnapshot.digest)
    );
    const alreadyAcked = ackedByTurn || ackedBySnapshot;
    const unackedDone = !alreadyAcked && t.turn > 0 && t.turn > ackTurn;
    if ((!alreadyAcked && st === "done") || unackedDone) {
      return {
        bucket: "ready",
        isStuck: false,
        stuckMinutes: 0,
        unackedDone,
        elapsedMs,
      };
    }
  }

  return {
    bucket: "idle",
    isStuck: false,
    stuckMinutes: 0,
    unackedDone: false,
    elapsedMs,
  };
}

function detectAgentLabel(t: TerminalInfo): string {
  if (t.labels["jjdr.agent"]) return t.labels["jjdr.agent"];
  if (t.template) return t.template;
  if (t.status?.app) return t.status.app;
  if (t.argv.length > 0) {
    const bin = t.argv[0].replace(/\\/g, "/").split("/").pop() ?? t.argv[0];
    return bin.replace(/\.exe$/i, "");
  }
  if (t.foreground?.name) return t.foreground.name;
  return "shell";
}

interface NormalizedProjectIndex {
  projectById: Map<string, ProjectConfig>;
  worktreesByProjectNorm: Map<string, Array<{ wt: WorktreeInfo; normPath: string }>>;
  repoPathsNorm: Array<{ proj: ProjectConfig; normRepo: string }>;
}

function buildNormalizedProjectIndex(
  projects: ProjectConfig[],
  worktreesByProject: Record<string, WorktreeInfo[]>
): NormalizedProjectIndex {
  const projectById = new Map<string, ProjectConfig>();
  const worktreesByProjectNorm = new Map<
    string,
    Array<{ wt: WorktreeInfo; normPath: string }>
  >();
  const repoPathsNorm: Array<{ proj: ProjectConfig; normRepo: string }> = [];

  for (const proj of projects) {
    projectById.set(proj.id, proj);
    const wts = worktreesByProject[proj.id] ?? [];
    worktreesByProjectNorm.set(
      proj.id,
      wts.map((wt) => ({ wt, normPath: normalizePath(wt.path) }))
    );
    const normRepo = normalizePath(proj.repo_path);
    if (normRepo) {
      repoPathsNorm.push({ proj, normRepo });
    }
  }

  return { projectById, worktreesByProjectNorm, repoPathsNorm };
}

function matchProjectAndWorktree(
  t: TerminalInfo,
  index: NormalizedProjectIndex
): { project: ProjectConfig | null; worktree: WorktreeInfo | null } {
  if (t.labels["jjdr.role"] === "standalone_shell") {
    return { project: null, worktree: null };
  }

  const labeledProjId = t.labels["jjdr.project"];
  const labeledWt = t.labels["jjdr.worktree"]
    ? normalizePath(t.labels["jjdr.worktree"])
    : "";
  const termCwd = normalizePath(t.cwd || t.foreground?.cwd || "");

  // 1st pass: O(1) exact label match using pre-normalized worktree paths
  if (labeledProjId) {
    const proj = index.projectById.get(labeledProjId) ?? null;
    if (proj) {
      const normWts = index.worktreesByProjectNorm.get(proj.id) ?? [];
      let exact: WorktreeInfo | null = null;
      let prefix: WorktreeInfo | null = null;
      let prefixLen = -1;
      for (const { wt, normPath } of normWts) {
        if (labeledWt && normPath === labeledWt) {
          exact = wt;
          break;
        }
        if (
          normPath &&
          (termCwd === normPath || termCwd.startsWith(normPath + "/")) &&
          normPath.length > prefixLen
        ) {
          prefix = wt;
          prefixLen = normPath.length;
        }
      }
      return { project: proj, worktree: exact ?? prefix };
    }
  }

  // 2nd pass: longest-prefix CWD match across pre-normalized registered projects & worktrees
  let bestProj: ProjectConfig | null = null;
  let bestWt: WorktreeInfo | null = null;
  let bestLen = -1;

  for (const [projId, normWts] of index.worktreesByProjectNorm.entries()) {
    const proj = index.projectById.get(projId);
    if (!proj) continue;
    for (const { wt, normPath } of normWts) {
      if (
        normPath &&
        (termCwd === normPath || termCwd.startsWith(normPath + "/")) &&
        normPath.length > bestLen
      ) {
        bestLen = normPath.length;
        bestProj = proj;
        bestWt = wt;
      }
    }
  }
  for (const { proj, normRepo } of index.repoPathsNorm) {
    if (
      (termCwd === normRepo || termCwd.startsWith(normRepo + "/")) &&
      normRepo.length > bestLen
    ) {
      bestLen = normRepo.length;
      bestProj = proj;
      bestWt = null;
    }
  }

  return { project: bestProj, worktree: bestWt };
}

function fuzzyMatches(haystack: string, needle: string): boolean {
  if (!needle) return true;
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase().trim();
  if (!n) return true;
  if (h.includes(n)) return true;
  let hi = 0;
  for (let ni = 0; ni < n.length; ni++) {
    const idx = h.indexOf(n[ni], hi);
    if (idx === -1) return false;
    hi = idx + 1;
  }
  return true;
}

export function computeDashboard(
  input: DashboardComputeInput
): DashboardWorkerResult {
  const {
    terminals,
    previews,
    projects,
    worktreesByProject,
    ackTurns,
    ackedSnapshots = {},
    queuedPrompts,
    worktreeMeta = {},
    worktreeOrderByProject = {},
    stuckMinutesThreshold,
    searchQuery,
    activeGroup,
    selectedProjectId,
    nowMs,
  } = input;

  const groupSet = new Set<string>(["All"]);
  for (const p of projects) {
    if (p.group) groupSet.add(p.group);
  }

  const allSessions: EnrichedSession[] = [];
  const enrichedFiltered: EnrichedSession[] = [];
  const globalCounts: DashboardCounts = {
    needsYou: 0,
    ready: 0,
    running: 0,
    idle: 0,
    total: 0,
  };
  const counts: DashboardCounts = {
    needsYou: 0,
    ready: 0,
    running: 0,
    idle: 0,
    total: 0,
  };

  const projectIndex = buildNormalizedProjectIndex(projects, worktreesByProject);

  for (const t of terminals) {
    // Hide all finished/exited terminals (both clean and failed) so dead processes
    // never linger as phantom red "Failed" cards or inflate Attention counts.
    if (t.state !== "live") {
      continue;
    }

    const { project, worktree } = matchProjectAndWorktree(t, projectIndex);

    // Filter out unassigned OS/system-directory helper processes (e.g. C:\Windows\System32)
    if (!project && !t.labels["jjdr.project"]) {
      const effectiveCwd = t.cwd || t.foreground?.cwd || "";
      if (isSystemPath(effectiveCwd)) {
        continue;
      }
    }

    const projectGroup = project?.group || "Unassigned";
    const ackTurn = ackTurns[t.address] ?? 0;
    const previewLines = previews[t.address]?.lines ?? [];
    const currentDigest = computeSessionDigest(t, previewLines);
    const { bucket, isStuck, stuckMinutes, unackedDone, elapsedMs } =
      classifyBucket(
        t,
        ackTurn,
        stuckMinutesThreshold,
        nowMs,
        ackedSnapshots[t.address],
        currentDigest,
        previewLines
      );

    const agentLabel = detectAgentLabel(t);
    const branch =
      worktree?.branch || t.labels["jjdr.branch"] || "(external)";
    const projectName = project?.name || "External / hc";
    const projectColor = project?.color || "#6c788a";

    // Priority score: blocked/error highest, then stuck, then ready, then running, then idle.
    // Within the same bucket, AI sessions rank ahead of plain PowerShell tabs.
    const isPlainShell = isPlainShellTerminal(t);
    let priorityScore = BUCKET_RANK[bucket] * 1_000_000;
    if (bucket === "needs_you" && t.status?.state === "blocked") priorityScore -= 200_000;
    else if (bucket === "needs_you" && t.status?.state === "error") priorityScore -= 150_000;
    else if (isStuck) priorityScore -= 100_000;
    if (!isPlainShell) priorityScore -= 10_000;
    // Prefer more recently updated sessions within the same bucket without modulo wrap-around
    priorityScore += Math.min(9_999, Math.floor(elapsedMs / 1000));

    const liveActivity = extractLiveActivityDetail(previewLines, t.status?.msg);
    const session: EnrichedSession = {
      address: t.address,
      terminal: t,
      bucket,
      priorityScore,
      isStuck,
      stuckMinutes,
      unackedDone,
      projectId: project?.id ?? null,
      projectName,
      projectColor,
      projectGroup,
      worktreePath: worktree?.path || t.cwd,
      branch,
      worktree,
      previewLines,
      liveDigest: liveActivity.digest,
      liveDigestStage: liveActivity.stage,
      queuedCount: queuedPrompts[t.address]?.length ?? 0,
      agentLabel,
      elapsedMs,
    };

    allSessions.push(session);

    if (activeGroup && activeGroup !== "All" && projectGroup !== activeGroup) {
      continue;
    }
    if (selectedProjectId && session.projectId !== selectedProjectId) {
      continue;
    }
    const trimmedSearch = searchQuery.trim();
    if (trimmedSearch) {
      const normWtPath = normalizePath(worktree?.path || t.cwd);
      const meta = worktreeMeta[normWtPath];
      const searchBlob = `${t.address} ${t.name ?? ""} ${t.title} ${projectName} ${branch} ${meta?.display_name ?? ""} ${meta?.note ?? ""} ${agentLabel} ${t.cwd} ${t.status?.msg ?? ""}`;
      if (!fuzzyMatches(searchBlob, trimmedSearch)) {
        continue;
      }
    }

    enrichedFiltered.push(session);
  }

  allSessions.sort((a, b) => a.priorityScore - b.priorityScore);
  enrichedFiltered.sort((a, b) => a.priorityScore - b.priorityScore);

  // Deduplicate by Worktree card so Queue mode & global counters show strictly 1 card per Worktree
  // (using its highest-priority representative session), never duplicating a card across Ready & Standby.
  const dedupeByWorktreeCard = (sortedList: EnrichedSession[]): EnrichedSession[] => {
    const grouped = new Map<string, { rep: EnrichedSession; count: number }>();
    for (const s of sortedList) {
      const cardKey = s.projectId
        ? `wt::${s.projectId}::${normalizePath(s.worktreePath)}`
        : `ext::${s.address}`;
      const existing = grouped.get(cardKey);
      if (existing) {
        existing.count += 1;
      } else {
        grouped.set(cardKey, { rep: s, count: 1 });
      }
    }
    return Array.from(grouped.values()).map(({ rep, count }) =>
      count > 1 ? { ...rep, worktreeSessionCount: count } : rep
    );
  };

  const globalCards = dedupeByWorktreeCard(allSessions);
  const globalRunning: EnrichedSession[] = [];
  for (const c of globalCards) {
    globalCounts.total += 1;
    if (c.bucket === "needs_you") globalCounts.needsYou += 1;
    else if (c.bucket === "ready") globalCounts.ready += 1;
    else if (c.bucket === "running") {
      globalCounts.running += 1;
      globalRunning.push(c);
    } else globalCounts.idle += 1;
  }

  const queueCards = dedupeByWorktreeCard(enrichedFiltered);
  const byBucket: Record<AttentionBucket, EnrichedSession[]> = {
    needs_you: [],
    ready: [],
    running: [],
    idle: [],
  };
  for (const c of queueCards) {
    byBucket[c.bucket].push(c);
    counts.total += 1;
    if (c.bucket === "needs_you") counts.needsYou += 1;
    else if (c.bucket === "ready") counts.ready += 1;
    else if (c.bucket === "running") counts.running += 1;
    else counts.idle += 1;
  }

  // Build Project x Worktree board lanes (always include at least the main repo cell even without extra worktrees)
  const sessionsByWt = new Map<string, EnrichedSession[]>();
  const unassignedSessions: EnrichedSession[] = [];

  for (const s of enrichedFiltered) {
    if (!s.projectId) {
      unassignedSessions.push(s);
      continue;
    }
    const key = `${s.projectId}::${normalizePath(s.worktreePath)}`;
    const list = sessionsByWt.get(key);
    if (list) list.push(s);
    else sessionsByWt.set(key, [s]);
  }

  const matrixLanes: MatrixProjectLane[] = [];
  for (const proj of projects) {
    if (activeGroup && activeGroup !== "All" && proj.group !== activeGroup) {
      continue;
    }
    if (selectedProjectId && proj.id !== selectedProjectId) {
      continue;
    }
    const rawWts = worktreesByProject[proj.id] ?? [];
    const normRepo = normalizePath(proj.repo_path);
    const baseWts: WorktreeInfo[] =
      rawWts.length > 0
        ? rawWts.map((w, idx) =>
            w.is_main || normalizePath(w.path) === normRepo || (idx === 0 && !rawWts.some((item) => item.is_main))
              ? { ...w, is_main: true }
              : w
          )
        : [
            {
              path: proj.repo_path,
              head: "",
              branch: proj.default_branch || "main",
              is_main: true,
              is_bare: false,
              is_detached: false,
              is_merged: false,
              dirty_count: 0,
              added_lines: 0,
              deleted_lines: 0,
              changed_files: [],
              overlap_files: [],
            },
          ];

    const customOrder = worktreeOrderByProject[proj.id];
    let wts: WorktreeInfo[] = baseWts;
    if (customOrder && customOrder.length > 0) {
      const orderIndexMap = new Map<string, number>();
      for (let i = 0; i < customOrder.length; i++) {
        orderIndexMap.set(customOrder[i], i);
      }
      const normByWt = new Map<WorktreeInfo, number>();
      for (const wt of baseWts) {
        normByWt.set(wt, orderIndexMap.get(normalizePath(wt.path)) ?? -1);
      }
      wts = [...baseWts].sort((a, b) => {
        const ia = normByWt.get(a) ?? -1;
        const ib = normByWt.get(b) ?? -1;
        if (ia === -1 && ib === -1) return 0;
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
    }

    const cells = wts
      .filter((wt) => {
        if (!searchQuery.trim()) return true;
        const normWt = normalizePath(wt.path);
        const meta = worktreeMeta[normWt];
        const blob = `${proj.name} ${wt.branch} ${meta?.display_name ?? ""} ${meta?.note ?? ""} ${wt.path}`;
        const key = `${proj.id}::${normWt}`;
        return fuzzyMatches(blob, searchQuery) || (sessionsByWt.get(key)?.length ?? 0) > 0;
      })
      .map((wt) => {
        const key = `${proj.id}::${normalizePath(wt.path)}`;
        const wtSessions = sessionsByWt.get(key) ?? [];
        const topBucket: AttentionBucket =
          wtSessions.length > 0
            ? wtSessions.reduce<AttentionBucket>(
                (best, cur) =>
                  BUCKET_RANK[cur.bucket] < BUCKET_RANK[best] ? cur.bucket : best,
                "idle"
              )
            : "idle";
        return { worktree: wt, sessions: wtSessions, topBucket };
      })
      // Enforce status priority (needs_you > ready > running > idle) while preserving
      // custom / newly-created-at-top ordering within each priority bucket (stable sort).
      .sort((a, b) => BUCKET_RANK[a.topBucket] - BUCKET_RANK[b.topBucket]);
    if (cells.length > 0 || !searchQuery.trim()) {
      matrixLanes.push({ project: proj, cells });
    }
  }

  return {
    allSessions,
    sessions: queueCards,
    byBucket,
    globalRunning,
    matrixLanes,
    unassignedSessions,
    counts,
    globalCounts,
    groups: Array.from(groupSet),
  };
}
