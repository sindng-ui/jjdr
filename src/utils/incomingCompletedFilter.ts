import type { AutoReviewJob, ReviewModelTier } from "../types/domain";
import { normalizeReviewModelTier, REVIEW_MODEL_TIER_META } from "./teamReviews";

export type CompletedGroupBy = "timeline" | "pr" | "tier" | "author" | "project";
export type CompletedPrSort = "recent" | "count";
export type CompletedPeriodFilter = "all" | "today" | "week";
export type CompletedTierFilter = "all" | ReviewModelTier;

export interface CompletedFilterState {
  query: string;
  tier: CompletedTierFilter;
  period: CompletedPeriodFilter;
  fallbackOnly: boolean;
  rereviewOnly: boolean;
  mdOnly: boolean;
}

export interface CompletedViewPrefs {
  groupBy: CompletedGroupBy;
  prSort: CompletedPrSort;
}

export interface CompletedSummaryStats {
  totalCount: number;
  uniquePrCount: number;
  avgRoundsPerPr: number;
  tierCounts: Record<ReviewModelTier, number>;
  fallbackCount: number;
  fallbackByRequestedTier: Record<ReviewModelTier, number>;
  fallbackByAgent: Record<string, number>;
  rereviewCount: number;
  todayCount: number;
  weekCount: number;
  mdOnlyCount: number;
  prCountsByKey: Map<string, number>;
}

export interface CompletedPrGroup {
  key: string;
  repoUrl: string;
  prNumber: number;
  prUrl: string;
  prTitle: string;
  projectName: string;
  authorId: string;
  jobs: AutoReviewJob[];
  count: number;
  latestUpdatedMs: number;
  tierCounts: Record<ReviewModelTier, number>;
  fallbackCount: number;
  avgDurationMs: number | null;
  isHotPr: boolean;
}

export interface CompletedNamedGroup {
  key: string;
  label: string;
  sublabel?: string;
  tier?: ReviewModelTier;
  jobs: AutoReviewJob[];
  count: number;
  uniquePrCount: number;
  fallbackCount: number;
  avgDurationMs: number | null;
  percentOfTotal: number;
}

const COMPLETED_VIEW_PREFS_KEY = "jjdr.incoming_completed_view.v1";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;
const MAX_INFERRED_DURATION_MS = ONE_DAY_MS;

export function createDefaultCompletedFilter(): CompletedFilterState {
  return {
    query: "",
    tier: "all",
    period: "all",
    fallbackOnly: false,
    rereviewOnly: false,
    mdOnly: false,
  };
}

export function hasActiveCompletedFilter(filter: CompletedFilterState): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.tier !== "all" ||
    filter.period !== "all" ||
    filter.fallbackOnly ||
    filter.rereviewOnly ||
    filter.mdOnly
  );
}

export function readCompletedViewPrefs(): CompletedViewPrefs {
  try {
    const raw = window.localStorage.getItem(COMPLETED_VIEW_PREFS_KEY);
    if (!raw) return { groupBy: "timeline", prSort: "recent" };
    const parsed = JSON.parse(raw) as Partial<CompletedViewPrefs>;
    const validGroup =
      parsed.groupBy === "timeline" ||
      parsed.groupBy === "pr" ||
      parsed.groupBy === "tier" ||
      parsed.groupBy === "author" ||
      parsed.groupBy === "project";
    return {
      groupBy: validGroup ? parsed.groupBy! : "timeline",
      prSort: parsed.prSort === "count" ? "count" : "recent",
    };
  } catch {
    return { groupBy: "timeline", prSort: "recent" };
  }
}

export function writeCompletedViewPrefs(prefs: CompletedViewPrefs): void {
  try {
    window.localStorage.setItem(
      COMPLETED_VIEW_PREFS_KEY,
      JSON.stringify({
        groupBy: prefs.groupBy,
        prSort: prefs.prSort,
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function makeCompletedPrKey(job: AutoReviewJob): string {
  return `${job.repo_url.toLowerCase()}#${job.pr_number}`;
}

export function resolveActualTier(job: AutoReviewJob): ReviewModelTier {
  return normalizeReviewModelTier(
    job.actual_tier ?? (job.fallback_used ? "low" : job.requested_tier)
  );
}

export function resolveRequestedTier(job: AutoReviewJob): ReviewModelTier {
  return normalizeReviewModelTier(job.requested_tier);
}

export function getJobDurationMs(job: AutoReviewJob): number | null {
  if (typeof job.review_duration_ms === "number" && job.review_duration_ms > 0) {
    return job.review_duration_ms;
  }
  const start =
    typeof job.review_started_ms === "number" && job.review_started_ms > 0
      ? job.review_started_ms
      : job.created_ms;
  const diff = job.updated_ms - start;
  if (diff > 0 && diff <= MAX_INFERRED_DURATION_MS) {
    return diff;
  }
  return null;
}

export function formatReviewDurationShort(durationMs: number | null): string {
  if (durationMs === null || durationMs <= 0) return "-";
  const totalSecs = Math.max(1, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  if (mins > 0) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${secs}s`;
}

function computeAverageDurationMs(jobs: readonly AutoReviewJob[]): number | null {
  let sum = 0;
  let count = 0;
  for (const j of jobs) {
    const d = getJobDurationMs(j);
    if (d !== null) {
      sum += d;
      count++;
    }
  }
  return count > 0 ? Math.round(sum / count) : null;
}

function getLocalStartOfTodayMs(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function summarizeCompletedJobs(
  jobs: readonly AutoReviewJob[],
  nowMs = Date.now()
): CompletedSummaryStats {
  const startOfToday = getLocalStartOfTodayMs(nowMs);
  const startOfWeek = nowMs - SEVEN_DAYS_MS;
  const prCountsByKey = new Map<string, number>();
  const tierCounts: Record<ReviewModelTier, number> = {
    high: 0,
    medium: 0,
    low: 0,
  };
  const fallbackByRequestedTier: Record<ReviewModelTier, number> = {
    high: 0,
    medium: 0,
    low: 0,
  };
  const fallbackByAgent: Record<string, number> = {};

  let fallbackCount = 0;
  let todayCount = 0;
  let weekCount = 0;
  let mdOnlyCount = 0;

  for (const job of jobs) {
    const key = makeCompletedPrKey(job);
    prCountsByKey.set(key, (prCountsByKey.get(key) ?? 0) + 1);

    const actual = resolveActualTier(job);
    tierCounts[actual]++;

    if (job.fallback_used) {
      fallbackCount++;
      fallbackByRequestedTier[resolveRequestedTier(job)]++;
      const agent = (job.agent_id || "unknown").toLowerCase();
      fallbackByAgent[agent] = (fallbackByAgent[agent] ?? 0) + 1;
    }

    if (job.updated_ms >= startOfToday) {
      todayCount++;
    }
    if (job.updated_ms >= startOfWeek) {
      weekCount++;
    }
    if (job.completion_evidence === "md_only") {
      mdOnlyCount++;
    }
  }

  let rereviewCount = 0;
  for (const job of jobs) {
    const key = makeCompletedPrKey(job);
    if (
      (prCountsByKey.get(key) ?? 0) >= 2 ||
      job.is_rereview ||
      (job.review_round ?? 1) >= 2
    ) {
      rereviewCount++;
    }
  }

  const totalCount = jobs.length;
  const uniquePrCount = prCountsByKey.size;

  return {
    totalCount,
    uniquePrCount,
    avgRoundsPerPr: uniquePrCount > 0 ? totalCount / uniquePrCount : 0,
    tierCounts,
    fallbackCount,
    fallbackByRequestedTier,
    fallbackByAgent,
    rereviewCount,
    todayCount,
    weekCount,
    mdOnlyCount,
    prCountsByKey,
  };
}

function matchesSearchToken(job: AutoReviewJob, rawToken: string): boolean {
  const tok = rawToken.toLowerCase();
  if (!tok) return true;

  // Explicit `#123` or `pr#123` -> exact PR number match
  const prHashMatch = tok.match(/^(?:pr)?#(\d+)$/);
  if (prHashMatch) {
    return job.pr_number === Number.parseInt(prHashMatch[1], 10);
  }
  // Pure digits -> PR number substring match
  if (/^\d+$/.test(tok)) {
    return String(job.pr_number).includes(tok);
  }
  // `@alice` -> author match
  if (tok.startsWith("@") && tok.length > 1) {
    return job.author_id.toLowerCase().includes(tok.slice(1));
  }

  const actualTier = resolveActualTier(job);
  const reqTier = resolveRequestedTier(job);
  const actualKo = REVIEW_MODEL_TIER_META[actualTier].label;
  const reqKo = REVIEW_MODEL_TIER_META[reqTier].label;

  return (
    String(job.pr_number).includes(tok) ||
    job.pr_title.toLowerCase().includes(tok) ||
    job.author_id.toLowerCase().includes(tok) ||
    job.project_name.toLowerCase().includes(tok) ||
    job.head_branch.toLowerCase().includes(tok) ||
    job.base_branch.toLowerCase().includes(tok) ||
    job.agent_id.toLowerCase().includes(tok) ||
    job.model.toLowerCase().includes(tok) ||
    actualTier.includes(tok) ||
    actualKo.includes(tok) ||
    reqTier.includes(tok) ||
    reqKo.includes(tok) ||
    (job.fallback_used && ("fallback".includes(tok) || "폴백".includes(tok)))
  );
}

export function filterCompletedJobs(
  jobs: readonly AutoReviewJob[],
  filter: CompletedFilterState,
  prCountsByKey: ReadonlyMap<string, number>,
  nowMs = Date.now()
): AutoReviewJob[] {
  const tokens = filter.query
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const startOfToday = filter.period === "today" ? getLocalStartOfTodayMs(nowMs) : 0;
  const startOfWeek = filter.period === "week" ? nowMs - SEVEN_DAYS_MS : 0;

  return jobs.filter((job) => {
    if (filter.tier !== "all" && resolveActualTier(job) !== filter.tier) {
      return false;
    }
    if (filter.period === "today" && job.updated_ms < startOfToday) {
      return false;
    }
    if (filter.period === "week" && job.updated_ms < startOfWeek) {
      return false;
    }
    if (filter.fallbackOnly && !job.fallback_used) {
      return false;
    }
    if (filter.mdOnly && job.completion_evidence !== "md_only") {
      return false;
    }
    if (filter.rereviewOnly) {
      const prCount = prCountsByKey.get(makeCompletedPrKey(job)) ?? 1;
      const isRereview = Boolean(job.is_rereview) || (job.review_round ?? 1) >= 2;
      if (prCount < 2 && !isRereview) {
        return false;
      }
    }
    for (const tok of tokens) {
      if (!matchesSearchToken(job, tok)) {
        return false;
      }
    }
    return true;
  });
}

export function groupCompletedByPr(
  jobs: readonly AutoReviewJob[],
  sortMode: CompletedPrSort = "recent"
): CompletedPrGroup[] {
  const map = new Map<string, AutoReviewJob[]>();
  for (const job of jobs) {
    const key = makeCompletedPrKey(job);
    const list = map.get(key);
    if (list) list.push(job);
    else map.set(key, [job]);
  }

  const groups: CompletedPrGroup[] = [];
  for (const [key, groupJobs] of map) {
    const sorted = [...groupJobs].sort((a, b) => b.updated_ms - a.updated_ms);
    const latest = sorted[0];
    const tierCounts: Record<ReviewModelTier, number> = {
      high: 0,
      medium: 0,
      low: 0,
    };
    let fallbackCount = 0;
    for (const j of sorted) {
      tierCounts[resolveActualTier(j)]++;
      if (j.fallback_used) fallbackCount++;
    }
    groups.push({
      key,
      repoUrl: latest.repo_url,
      prNumber: latest.pr_number,
      prUrl: latest.pr_url,
      prTitle: latest.pr_title,
      projectName: latest.project_name,
      authorId: latest.author_id,
      jobs: sorted,
      count: sorted.length,
      latestUpdatedMs: latest.updated_ms,
      tierCounts,
      fallbackCount,
      avgDurationMs: computeAverageDurationMs(sorted),
      isHotPr: sorted.length >= 3,
    });
  }

  groups.sort((a, b) => {
    if (sortMode === "count" && a.count !== b.count) {
      return b.count - a.count;
    }
    return b.latestUpdatedMs - a.latestUpdatedMs;
  });

  return groups;
}

export function groupCompletedByCategory(
  jobs: readonly AutoReviewJob[],
  mode: "tier" | "author" | "project"
): CompletedNamedGroup[] {
  const total = jobs.length;
  const buckets = new Map<string, AutoReviewJob[]>();

  for (const job of jobs) {
    const key =
      mode === "tier"
        ? resolveActualTier(job)
        : mode === "author"
        ? job.author_id || "unknown"
        : job.project_name || "unknown";
    const list = buckets.get(key);
    if (list) list.push(job);
    else buckets.set(key, [job]);
  }

  const out: CompletedNamedGroup[] = [];
  for (const [key, list] of buckets) {
    const sorted = [...list].sort((a, b) => b.updated_ms - a.updated_ms);
    const uniquePrs = new Set(sorted.map(makeCompletedPrKey)).size;
    const fallbackCount = sorted.filter((j) => j.fallback_used).length;
    let label = key;
    let sublabel: string | undefined;
    let tier: ReviewModelTier | undefined;

    if (mode === "tier") {
      tier = normalizeReviewModelTier(key);
      const meta = REVIEW_MODEL_TIER_META[tier];
      label = `${meta.label} (${meta.enLabel})`;
    } else if (mode === "author") {
      label = `@${key}`;
      sublabel = `PR ${uniquePrs}개`;
    } else {
      sublabel = `PR ${uniquePrs}개`;
    }

    out.push({
      key,
      label,
      sublabel,
      tier,
      jobs: sorted,
      count: sorted.length,
      uniquePrCount: uniquePrs,
      fallbackCount,
      avgDurationMs: computeAverageDurationMs(sorted),
      percentOfTotal: total > 0 ? Math.round((sorted.length / total) * 100) : 0,
    });
  }

  if (mode === "tier") {
    const order: Record<string, number> = { high: 0, medium: 1, low: 2 };
    out.sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9));
  } else {
    out.sort(
      (a, b) =>
        b.count - a.count ||
        (b.jobs[0]?.updated_ms ?? 0) - (a.jobs[0]?.updated_ms ?? 0)
    );
  }

  return out;
}

export function formatCompletedReviewsMarkdown(
  jobs: readonly AutoReviewJob[],
  periodLabel = "전체"
): string {
  const groups = groupCompletedByPr(jobs, "recent");
  const lines: string[] = [
    `### Auto-Review 완료 요약 (${periodLabel} · PR ${groups.length}개 · 총 ${jobs.length}회)`,
    "",
    "| PR | 제목 | 작성자 | 횟수 | 모델 등급 | 평균 소요 |",
    "| :--- | :--- | :--- | :---: | :--- | :---: |",
  ];

  for (const g of groups) {
    const safeTitle = (g.prTitle || `PR #${g.prNumber}`).replace(/\|/g, "\\|");
    const prCell = g.prUrl
      ? `[${g.projectName} #${g.prNumber}](${g.prUrl})`
      : `${g.projectName} #${g.prNumber}`;
    const tierParts: string[] = [];
    if (g.tierCounts.high > 0) tierParts.push(`고급×${g.tierCounts.high}`);
    if (g.tierCounts.medium > 0) tierParts.push(`중급×${g.tierCounts.medium}`);
    if (g.tierCounts.low > 0) tierParts.push(`하급×${g.tierCounts.low}`);
    if (g.fallbackCount > 0) tierParts.push(`Fallback×${g.fallbackCount}`);
    const avgLabel = formatReviewDurationShort(g.avgDurationMs);

    lines.push(
      `| ${prCell} | ${safeTitle} | @${g.authorId} | ${g.count}회 | ${tierParts.join(", ")} | ${avgLabel} |`
    );
  }

  return lines.join("\n");
}
