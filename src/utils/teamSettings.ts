import type { TeamOrchestrationSettings } from "../types/domain";

export const DEFAULT_AUTO_REVIEW_PROMPT = `You are performing an automated code review for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, author @{{author}})

Instructions:
1. \`pr-review\` 스킬 기반으로 PR #{{pr_number}} ({{pr_url}})를 리뷰해줘.
2. 전체 마크다운 리뷰 리포트를 \`{{review_report_path}}\` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).`;

export const DEFAULT_POLL_INTERVAL_SECS = 60;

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

export function createDefaultTeamSettings(): TeamOrchestrationSettings {
  return {
    enabled: false,
    github_host_override: "",
    github_id_override: "",
    auto_review_paused: false,
    poll_interval_secs: DEFAULT_POLL_INTERVAL_SECS,
    enabled_since_ms: null,
    primary_agent: "",
    primary_model: "",
    fallback_agent: "",
    fallback_model: "",
    global_max_auto_review_workers: 3,
    per_project_max_workers: 3,
    ack_teardown_mode: "on_ack",
    review_prompt_template: DEFAULT_AUTO_REVIEW_PROMPT,
    reject_excluded_labels: ["wip", "no-ai-review"],
    reject_excluded_branches: [],
    reject_disabled_project_ids: [],
    reject_allowed_authors: [],
    reject_blocked_authors: [],
    reject_max_queue_size: 5,
  };
}

export function normalizeTeamSettings(
  raw?: Partial<TeamOrchestrationSettings> | null
): TeamOrchestrationSettings {
  const def = createDefaultTeamSettings();
  if (!raw) return def;
  return {
    enabled: Boolean(raw.enabled),
    github_host_override:
      typeof raw.github_host_override === "string"
        ? raw.github_host_override
        : "",
    github_id_override:
      typeof raw.github_id_override === "string" ? raw.github_id_override : "",
    auto_review_paused: Boolean(raw.auto_review_paused),
    poll_interval_secs: clampInt(
      raw.poll_interval_secs,
      30,
      300,
      def.poll_interval_secs
    ),
    enabled_since_ms:
      typeof raw.enabled_since_ms === "number" && Number.isFinite(raw.enabled_since_ms)
        ? raw.enabled_since_ms
        : null,
    primary_agent: typeof raw.primary_agent === "string" ? raw.primary_agent : "",
    primary_model: typeof raw.primary_model === "string" ? raw.primary_model : "",
    fallback_agent:
      typeof raw.fallback_agent === "string" ? raw.fallback_agent : "",
    fallback_model:
      typeof raw.fallback_model === "string" ? raw.fallback_model : "",
    global_max_auto_review_workers: clampInt(
      raw.global_max_auto_review_workers,
      1,
      5,
      def.global_max_auto_review_workers
    ),
    per_project_max_workers: clampInt(
      raw.per_project_max_workers,
      1,
      3,
      def.per_project_max_workers
    ),
    ack_teardown_mode:
      raw.ack_teardown_mode === "immediate" ? "immediate" : "on_ack",
    review_prompt_template:
      typeof raw.review_prompt_template === "string" &&
      raw.review_prompt_template.trim().length > 0
        ? raw.review_prompt_template
        : def.review_prompt_template,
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

/** Format a live preview of the exact CLI command & env override that will run for auto-review. */
export function formatAutoReviewCommandPreview(
  primaryAgent: string,
  primaryModel: string
): string {
  const agent = primaryAgent.trim() || "<project-default>";
  const bin = agent.split(/\s+/)[0].toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  const model = normalizeModelFlagValue(primaryModel);
  const parts: string[] = [agent];
  if (model) {
    parts.push("--model", model);
  }
  if (bin === "gemini") {
    parts.push("-y");
  } else if (bin === "claude") {
    parts.push("--dangerously-skip-permissions", "--permission-mode", "bypassPermissions");
  } else if (bin === "codex") {
    parts.push("--no-daemon", "--dangerously-bypass-approvals-and-sandbox");
  } else if (bin === "agy") {
    parts.push("--dangerously-skip-permissions", "-i");
  }
  parts.push('"Read .jjdr-review/prompt-<PR>.md ..."');

  const envPrefix = bin === "gemini" && model ? `GEMINI_MODEL=${model} ` : "";
  return `${envPrefix}${parts.join(" ")}`;
}

/** Validate GitHub auto-review settings before saving. */
export function validateTeamSettings(
  team: TeamOrchestrationSettings
): string | null {
  if (!team.enabled) return null;
  if (team.poll_interval_secs < 30 || team.poll_interval_secs > 300) {
    return "폴링 주기는 30초 ~ 300초 사이로 입력해 주세요";
  }
  return null;
}
