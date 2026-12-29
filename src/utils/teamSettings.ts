import type {
  ReviewModelTier,
  ReviewModelTierConfig,
  TeamOrchestrationSettings,
  TeamReviewRole,
} from "../types/domain";

export const DEFAULT_AUTO_REVIEW_PROMPT = `You are performing an automated code review for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, author @{{author}})

Instructions:
1. \`pr-review\` 스킬 기반으로 PR #{{pr_number}} ({{pr_url}})를 리뷰해줘.
2. 전체 마크다운 리뷰 리포트를 \`{{review_report_path}}\` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).`;

export const DEFAULT_AUTO_REREVIEW_PROMPT = `You are performing a follow-up re-review (round #{{review_round}}) for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, previous reviewed commit {{previous_reviewed_sha}}, author @{{author}})

Instructions:
1. 내가 이전에 남긴 리뷰 코멘트가 이번 커밋({{head_sha}})에서 제대로 반영되었는지 확인하고, 새로 변경된 코드 위주로 PR #{{pr_number}} ({{pr_url}})를 재-리뷰해줘.
2. 이전 지적사항 반영 여부와 신규 이슈를 정리한 전체 마크다운 리뷰 리포트를 \`{{review_report_path}}\` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).`;

export const DEFAULT_REVIEW_COMMENT_FIX_PROMPT = `PR #{{pr_number}} ({{pr_url}})에 @{{reviewer}}님이 리뷰 코멘트를 등록했습니다. GitHub PR 리뷰 코멘트(gh pr view {{pr_number}} --comments / gh api)를 확인하고 지적된 항목을 검토해 코드 수정 및 테스트를 진행해줘.`;

export const DEFAULT_POLL_INTERVAL_SECS = 60;
export const MAX_POLL_INTERVAL_SECS = 600;
export const MAX_GLOBAL_AUTO_REVIEW_WORKERS = 6;
export const MAX_PER_PROJECT_AUTO_REVIEW_WORKERS = 6;
export const POLL_INTERVAL_PRESETS = [
  { secs: 60, label: "60s" },
  { secs: 90, label: "90s 권장" },
  { secs: 120, label: "120s 5인+" },
  { secs: 180, label: "180s 절약" },
] as const;
export const DEFAULT_REVIEW_MODEL_TIER: ReviewModelTier = "medium";

export const REVIEW_PROMPT_VARIABLES = [
  { token: "{{pr_number}}", desc: "PR #" },
  { token: "{{pr_url}}", desc: "PR URL" },
  { token: "{{pr_title}}", desc: "PR Title" },
  { token: "{{repo_name}}", desc: "Repo" },
  { token: "{{base_branch}}", desc: "Base" },
  { token: "{{head_branch}}", desc: "Head" },
  { token: "{{head_sha}}", desc: "Commit SHA" },
  { token: "{{author}}", desc: "Author ID" },
  { token: "{{review_report_path}}", desc: "MD Report Path" },
] as const;

export const REREVIEW_PROMPT_VARIABLES = [
  ...REVIEW_PROMPT_VARIABLES,
  { token: "{{review_round}}", desc: "리뷰 회차 (2, 3...)", rereviewOnly: true },
  {
    token: "{{previous_reviewed_sha}}",
    desc: "직전 리뷰 커밋 SHA",
    rereviewOnly: true,
  },
] as const;

export const COMMENT_FIX_PROMPT_VARIABLES = [
  { token: "{{pr_number}}", desc: "PR #" },
  { token: "{{pr_url}}", desc: "PR URL" },
  { token: "{{reviewer}}", desc: "Reviewer ID" },
  { token: "{{pr_title}}", desc: "PR Title" },
  { token: "{{head_branch}}", desc: "Head" },
  { token: "{{base_branch}}", desc: "Base" },
  { token: "{{repo_name}}", desc: "Repo" },
] as const;

export function createEmptyTierConfig(): ReviewModelTierConfig {
  return { agent: "", model: "" };
}

export function sanitizeCodexTierCliOptions(
  agentRaw: string,
  options: string[]
): string[] {
  const bin = normalizeAgentBinForCompare(agentRaw);
  const isCodex = bin === "codex";
  const isInherited = agentRaw.trim() === "";
  if (!isCodex && !isInherited) {
    return options;
  }

  const out: string[] = [];
  let seenApprove = false;
  let seenNoDaemon = false;
  let seenNoAltScreen = false;

  for (const entry of options) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const rebuilt: string[] = [];
    for (const tok of trimmed.split(/\s+/)) {
      const low = tok.toLowerCase();
      const shouldReplace = isCodex
        ? low.startsWith("--dangerously-")
        : low === "--dangerously-bypass-approvals-and-sandbox";
      if (shouldReplace) {
        if (!seenApprove) {
          rebuilt.push("--approve-for-me");
          seenApprove = true;
        }
        continue;
      }
      if (low === "--approve-for-me") {
        if (seenApprove) continue;
        seenApprove = true;
      } else if (low === "--no-daemon") {
        if (seenNoDaemon) continue;
        seenNoDaemon = true;
      } else if (low === "--no-alt-screen") {
        if (seenNoAltScreen) continue;
        seenNoAltScreen = true;
      }
      rebuilt.push(tok);
    }
    if (rebuilt.length > 0) {
      out.push(rebuilt.join(" "));
    }
  }

  if (isCodex) {
    if (!seenNoDaemon) {
      out.unshift("--no-daemon");
    }
    if (!seenNoAltScreen) {
      const idx = out.indexOf("--no-daemon");
      const insertIdx = idx >= 0 ? idx + 1 : Math.min(1, out.length);
      out.splice(insertIdx, 0, "--no-alt-screen");
    }
  }
  return out;
}

export function normalizeTierConfig(
  raw?: Partial<ReviewModelTierConfig> | null
): ReviewModelTierConfig {
  const base: ReviewModelTierConfig = {
    agent: typeof raw?.agent === "string" ? raw.agent : "",
    model: typeof raw?.model === "string" ? raw.model : "",
  };
  if (Array.isArray(raw?.cli_options)) {
    const filtered = raw.cli_options.filter(
      (item): item is string => typeof item === "string"
    );
    base.cli_options = sanitizeCodexTierCliOptions(base.agent, filtered);
  }
  return base;
}

export function isTierConfigEmpty(cfg?: Partial<ReviewModelTierConfig> | null): boolean {
  if (!cfg) return true;
  return !(cfg.agent ?? "").trim() && !(cfg.model ?? "").trim();
}

export function createDefaultTeamSettings(): TeamOrchestrationSettings {
  return {
    enabled: false,
    github_host_override: "",
    github_id_override: "",
    auto_review_paused: false,
    track_outgoing_prs: true,
    poll_interval_secs: DEFAULT_POLL_INTERVAL_SECS,
    enabled_since_ms: null,
    model_tier_high: createEmptyTierConfig(),
    model_tier_medium: createEmptyTierConfig(),
    model_tier_low: createEmptyTierConfig(),
    global_max_auto_review_workers: 3,
    per_project_max_workers: 3,
    ack_teardown_mode: "on_ack",
    review_prompt_template: DEFAULT_AUTO_REVIEW_PROMPT,
    rereview_prompt_template: DEFAULT_AUTO_REREVIEW_PROMPT,
    comment_fix_prompt_template: DEFAULT_REVIEW_COMMENT_FIX_PROMPT,
    reject_excluded_labels: ["wip", "no-ai-review"],
    reject_excluded_branches: [],
    reject_disabled_project_ids: [],
    reject_allowed_authors: [],
    reject_blocked_authors: [],
    reject_max_queue_size: 5,
    watched_repo_urls: [],
    allow_repoless_auto_review: false,
    repoless_checkout_mode: "shallow_clone",
    auto_sparse_skip_large_dirs: true,
    worktree_sparse_exclude_paths: [],
  };
}

export function normalizeTeamSettings(
  raw?: Partial<TeamOrchestrationSettings> | null
): TeamOrchestrationSettings {
  const def = createDefaultTeamSettings();
  if (!raw) return def;

  const hasExplicitNew =
    raw.model_tier_high !== undefined ||
    raw.model_tier_medium !== undefined ||
    raw.model_tier_low !== undefined;

  const legacyPrimary: ReviewModelTierConfig = {
    agent: typeof raw.primary_agent === "string" ? raw.primary_agent : "",
    model: typeof raw.primary_model === "string" ? raw.primary_model : "",
  };
  const legacyFallback: ReviewModelTierConfig = {
    agent: typeof raw.fallback_agent === "string" ? raw.fallback_agent : "",
    model: typeof raw.fallback_model === "string" ? raw.fallback_model : "",
  };

  const model_tier_high =
    raw.model_tier_high !== undefined
      ? normalizeTierConfig(raw.model_tier_high)
      : !hasExplicitNew && !isTierConfigEmpty(legacyPrimary)
      ? { ...legacyPrimary }
      : createEmptyTierConfig();

  const model_tier_medium =
    raw.model_tier_medium !== undefined
      ? normalizeTierConfig(raw.model_tier_medium)
      : !hasExplicitNew && !isTierConfigEmpty(legacyPrimary)
      ? { ...legacyPrimary }
      : createEmptyTierConfig();

  const model_tier_low =
    raw.model_tier_low !== undefined
      ? normalizeTierConfig(raw.model_tier_low)
      : !hasExplicitNew && !isTierConfigEmpty(legacyFallback)
      ? { ...legacyFallback }
      : createEmptyTierConfig();

  return {
    enabled: Boolean(raw.enabled),
    github_host_override:
      typeof raw.github_host_override === "string"
        ? raw.github_host_override
        : "",
    github_id_override:
      typeof raw.github_id_override === "string" ? raw.github_id_override : "",
    auto_review_paused: Boolean(raw.auto_review_paused),
    track_outgoing_prs: raw.track_outgoing_prs !== false,
    poll_interval_secs: clampInt(
      raw.poll_interval_secs,
      30,
      MAX_POLL_INTERVAL_SECS,
      def.poll_interval_secs
    ),
    enabled_since_ms:
      typeof raw.enabled_since_ms === "number" && Number.isFinite(raw.enabled_since_ms)
        ? raw.enabled_since_ms
        : null,
    model_tier_high,
    model_tier_medium,
    model_tier_low,
    global_max_auto_review_workers: clampInt(
      raw.global_max_auto_review_workers,
      1,
      MAX_GLOBAL_AUTO_REVIEW_WORKERS,
      def.global_max_auto_review_workers
    ),
    per_project_max_workers: clampInt(
      raw.per_project_max_workers,
      1,
      MAX_PER_PROJECT_AUTO_REVIEW_WORKERS,
      def.per_project_max_workers
    ),
    ack_teardown_mode:
      raw.ack_teardown_mode === "immediate"
        ? "immediate"
        : raw.ack_teardown_mode === "manual"
        ? "manual"
        : "on_ack",
    review_prompt_template:
      typeof raw.review_prompt_template === "string" &&
      raw.review_prompt_template.trim().length > 0
        ? raw.review_prompt_template
        : def.review_prompt_template,
    rereview_prompt_template:
      typeof raw.rereview_prompt_template === "string"
        ? raw.rereview_prompt_template
        : def.rereview_prompt_template,
    comment_fix_prompt_template:
      typeof raw.comment_fix_prompt_template === "string" &&
      raw.comment_fix_prompt_template.trim().length > 0
        ? raw.comment_fix_prompt_template
        : def.comment_fix_prompt_template,
    reject_excluded_labels: Array.isArray(raw.reject_excluded_labels)
      ? raw.reject_excluded_labels
      : def.reject_excluded_labels,
    reject_excluded_branches: Array.isArray(raw.reject_excluded_branches)
      ? raw.reject_excluded_branches
      : def.reject_excluded_branches,
    reject_disabled_project_ids: Array.isArray(raw.reject_disabled_project_ids)
      ? raw.reject_disabled_project_ids
      : def.reject_disabled_project_ids,
    reject_allowed_authors: Array.isArray(raw.reject_allowed_authors)
      ? raw.reject_allowed_authors
      : def.reject_allowed_authors,
    reject_blocked_authors: Array.isArray(raw.reject_blocked_authors)
      ? raw.reject_blocked_authors
      : def.reject_blocked_authors,
    reject_max_queue_size: clampInt(
      raw.reject_max_queue_size,
      1,
      20,
      def.reject_max_queue_size
    ),
    watched_repo_urls: Array.isArray(raw.watched_repo_urls)
      ? Array.from(
          new Set(
            raw.watched_repo_urls
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim())
              .filter(Boolean)
          )
        ).slice(0, 32)
      : [],
    allow_repoless_auto_review:
      typeof raw.allow_repoless_auto_review === "boolean"
        ? raw.allow_repoless_auto_review
        : false,
    repoless_checkout_mode:
      raw.repoless_checkout_mode === "gh_only" ? "gh_only" : "shallow_clone",
    auto_sparse_skip_large_dirs: raw.auto_sparse_skip_large_dirs !== false,
    worktree_sparse_exclude_paths: Array.isArray(raw.worktree_sparse_exclude_paths)
      ? Array.from(
          new Set(
            raw.worktree_sparse_exclude_paths
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
              .filter(Boolean)
          )
        ).slice(0, 32)
      : [],
  };
}

export function clampInt(
  val: number | undefined | null,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

/** Parse comma/newline-separated tokens into a deduplicated clean string array. */
export function parseCsvTokens(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function formatCsvTokens(list?: string[] | null): string {
  if (!list || list.length === 0) return "";
  return list.join(", ");
}

/** Strip accidental leading `--model` / `-m` flags or quotes from model input. */
export function normalizeModelFlagValue(raw?: string | null): string {
  let s = (raw ?? "").trim().replace(/^['"]+|['"]+$/g, "").trim();
  const low = s.toLowerCase();
  if (low.startsWith("--model=")) s = s.slice("--model=".length);
  else if (low.startsWith("--model ") || low.startsWith("--model\t"))
    s = s.slice("--model".length).trim();
  else if (low.startsWith("-m=")) s = s.slice("-m=".length);
  else if (low.startsWith("-m ") || low.startsWith("-m\t"))
    s = s.slice("-m".length).trim();
  return s.trim().replace(/^['"]+|['"]+$/g, "").trim();
}

function normalizeAgentBinForCompare(raw?: string | null): string {
  return (raw ?? "")
    .trim()
    .split(/\s+/)[0]
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");
}

function tierSignature(cfg: ReviewModelTierConfig): string {
  const bin = normalizeAgentBinForCompare(cfg.agent);
  const model = normalizeModelFlagValue(cfg.model).toLowerCase();
  return `${bin}::${model}`;
}

export interface ModelTierWarning {
  id: string;
  tier?: ReviewModelTier;
  severity: "warn" | "info";
  message: string;
}

/**
 * Analyze the 3-tier model configuration and warn users when Low Fallback cannot trigger
 * because it resolves identically to High/Medium or when all tiers are still unset.
 */
export function analyzeModelTierWarnings(
  team: Pick<
    TeamOrchestrationSettings,
    "model_tier_high" | "model_tier_medium" | "model_tier_low"
  >
): ModelTierWarning[] {
  const warnings: ModelTierWarning[] = [];
  const high = normalizeTierConfig(team.model_tier_high);
  const medium = normalizeTierConfig(team.model_tier_medium);
  const low = normalizeTierConfig(team.model_tier_low);

  const highEmpty = isTierConfigEmpty(high);
  const midEmpty = isTierConfigEmpty(medium);
  const lowEmpty = isTierConfigEmpty(low);

  if (highEmpty && midEmpty && lowEmpty) {
    warnings.push({
      id: "all_tiers_empty",
      severity: "info",
      message:
        "3개 모델 등급이 모두 비어 있습니다. 프로젝트 기본 AI로 실행되며, 하급(Fallback) 모델을 별도로 지정해야 한도 초과 시 자동 전환이 동작합니다.",
    });
    return warnings;
  }

  const highSig = tierSignature(high);
  const midSig = tierSignature(medium);
  const lowSig = tierSignature(low);

  if (highSig === lowSig) {
    warnings.push({
      id: "high_same_as_low",
      tier: "high",
      severity: "warn",
      message:
        "고급 모델과 하급(Fallback) 모델이 동일합니다. 고급 Quota 초과 시 하급 자동 Fallback이 동작하지 않습니다.",
    });
  }
  if (midSig === lowSig) {
    warnings.push({
      id: "medium_same_as_low",
      tier: "medium",
      severity: "warn",
      message:
        "중급 모델과 하급(Fallback) 모델이 동일합니다. 중급 Quota 초과 시 하급 자동 Fallback이 동작하지 않습니다.",
    });
  }
  if (lowEmpty && (!highEmpty || !midEmpty)) {
    warnings.push({
      id: "low_unset",
      tier: "low",
      severity: "info",
      message:
        "하급(Fallback) 모델이 비어 있어 프로젝트 기본 AI로 폴백됩니다. 경량/여유 모델을 명시해 두는 것을 권장합니다.",
    });
  }

  return warnings;
}

/** Format a compact 1-line summary of one tier for Settings summary cards. */
export function formatTierSummaryLabel(cfg?: Partial<ReviewModelTierConfig> | null): string {
  const norm = normalizeTierConfig(cfg);
  const agent = norm.agent.trim() || "프로젝트 기본";
  const model = normalizeModelFlagValue(norm.model);
  return model ? `${agent} · ${model}` : `${agent} (기본 모델)`;
}

/** Return the built-in default auto-review CLI flags for a given AI CLI. */
export function getDefaultAutoReviewCliOptions(agentRaw: string): string[] {
  const bin = normalizeAgentBinForCompare(agentRaw);
  if (bin === "gemini") return ["-y"];
  if (bin === "claude") return ["--permission-mode auto"];
  if (bin === "codex") return ["--no-daemon", "--no-alt-screen", "--approve-for-me"];
  if (bin === "agy") return ["--dangerously-skip-permissions", "-i"];
  return [];
}

/** Split user-entered CLI option strings into argv tokens while preserving quoted segments. */
export function splitCliOptionTokens(options?: string[] | null): string[] {
  if (!options || options.length === 0) return [];
  const out: string[] = [];
  const tokenRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const entry of options) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    let match: RegExpExecArray | null;
    tokenRe.lastIndex = 0;
    while ((match = tokenRe.exec(trimmed)) !== null) {
      const tok = match[1] ?? match[2] ?? match[3];
      if (tok) out.push(tok);
    }
  }
  return out;
}

/** Format a live preview of the exact CLI command & env override that will run for a tier. */
export function formatAutoReviewCommandPreview(
  agentRaw: string,
  modelRaw: string,
  cliOptions?: string[] | null
): string {
  const agent = agentRaw.trim() || "<project-default>";
  const bin = normalizeAgentBinForCompare(agent);
  const model = normalizeModelFlagValue(modelRaw);
  const parts: string[] = [agent];
  if (model) {
    parts.push("--model", model);
  }
  const effectiveOptions =
    cliOptions === undefined || cliOptions === null
      ? getDefaultAutoReviewCliOptions(agent)
      : sanitizeCodexTierCliOptions(agent, cliOptions);
  parts.push(...splitCliOptionTokens(effectiveOptions));
  parts.push('"Read .jjdr-review/prompt-<PR>.md ..."');

  const envPrefix = bin === "gemini" && model ? `GEMINI_MODEL=${model} ` : "";
  return `${envPrefix}${parts.join(" ")}`;
}

/** Validate GitHub auto-review settings before saving. */
export function validateTeamSettings(
  team: TeamOrchestrationSettings
): string | null {
  if (!team.enabled) return null;
  if (team.poll_interval_secs < 30 || team.poll_interval_secs > MAX_POLL_INTERVAL_SECS) {
    return "폴링 주기는 30초 ~ 600초 사이로 입력해 주세요";
  }
  return null;
}

export const TEAM_REVIEW_ROLE_ORDER: readonly TeamReviewRole[] = [
  "both",
  "outgoing_only",
  "receiving_only",
];

export interface TeamReviewRoleMeta {
  label: string;
  shortLabel: string;
  description: string;
  toastMessage: string;
  tone: "ready" | "warn" | "accent";
}

export const TEAM_REVIEW_ROLE_META: Record<TeamReviewRole, TeamReviewRoleMeta> = {
  both: {
    label: "양방향",
    shortLabel: "양방향",
    description: "내 PR 요청·알림 + 자동 리뷰 수신",
    toastMessage: "양방향 모드 · 내 PR 추적과 자동 리뷰 수신을 함께 사용합니다",
    tone: "ready",
  },
  outgoing_only: {
    label: "요청 전용",
    shortLabel: "요청 전용",
    description: "내 PR 요청·알림만 (작업 PC 권장)",
    toastMessage: "요청 전용 모드 · 내 PR 추적/알림만 사용하며 신규 자동 리뷰는 수신하지 않습니다",
    tone: "warn",
  },
  receiving_only: {
    label: "수신 전용",
    shortLabel: "수신 전용",
    description: "자동 리뷰 수신·처리만 · 내 PR 알림 끔 (리뷰 PC 권장)",
    toastMessage: "수신 전용 모드 · 자동 리뷰만 수신하며 내 PR 추적과 코멘트 팝업을 끕니다",
    tone: "accent",
  },
};

/** Resolve effective 3-way PC role from `track_outgoing_prs` and `auto_review_paused`. */
export function resolveTeamReviewRole(
  team?: Pick<TeamOrchestrationSettings, "auto_review_paused" | "track_outgoing_prs"> | null
): TeamReviewRole {
  const trackOutgoing = team?.track_outgoing_prs !== false;
  const paused = Boolean(team?.auto_review_paused);
  if (!trackOutgoing && !paused) return "receiving_only";
  if (paused) return "outgoing_only";
  return "both";
}

/** Build the minimal settings patch for switching to `role` while preserving cutoff semantics. */
export function applyTeamReviewRolePatch(
  role: TeamReviewRole,
  current?: Pick<
    TeamOrchestrationSettings,
    "auto_review_paused" | "enabled_since_ms"
  > | null,
  nowMs = Date.now()
): Partial<TeamOrchestrationSettings> {
  if (role === "outgoing_only") {
    return {
      track_outgoing_prs: true,
      auto_review_paused: true,
      enabled_since_ms: current?.enabled_since_ms ?? null,
    };
  }
  const resumingIncoming = Boolean(current?.auto_review_paused);
  return {
    track_outgoing_prs: role === "both",
    auto_review_paused: false,
    enabled_since_ms: resumingIncoming ? nowMs : current?.enabled_since_ms ?? null,
  };
}

export interface UnattendedAutoReviewSummary {
  roleLabel: string;
  autoApproveLabel: string;
  ackLabel: string;
  line: string;
}

/** Format the 1-line unattended auto-review status summary shown in Review-Only Receiving-Only mode. */
export function formatUnattendedAutoReviewSummary(
  autoApproveEnabled: boolean,
  ackTeardownMode?: string | null
): UnattendedAutoReviewSummary {
  const roleLabel = "수신 전용";
  const autoApproveLabel = autoApproveEnabled ? "자동승인 ON" : "자동승인 OFF";
  const ackLabel =
    ackTeardownMode === "immediate"
      ? "완료 즉시 정리"
      : ackTeardownMode === "manual"
      ? "완료 수동 정리"
      : "완료 10분 자동정리";
  return {
    roleLabel,
    autoApproveLabel,
    ackLabel,
    line: `${roleLabel} · ${autoApproveLabel} · ${ackLabel}`,
  };
}
