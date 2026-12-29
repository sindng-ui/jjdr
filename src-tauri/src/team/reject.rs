use crate::store::team_settings::TeamOrchestrationSettings;
use crate::team::types::{normalize_github_id, RejectReason, ReviewRequestPayload};

#[derive(Debug, Clone, Default)]
pub struct PrLiveMeta {
    pub state: String, // "OPEN" | "CLOSED" | "MERGED"
    pub is_draft: bool,
    pub labels: Vec<String>,
    pub base_branch: String,
    pub head_branch: String,
    pub head_sha: String,
    pub author_login: String,
}

impl PrLiveMeta {
    pub fn from_request(req: &ReviewRequestPayload) -> Self {
        Self {
            state: "OPEN".to_string(),
            is_draft: req.is_draft,
            labels: req.labels.clone(),
            base_branch: req.base_branch.clone(),
            head_branch: req.head_branch.clone(),
            head_sha: req.head_sha.clone(),
            author_login: req.author_id.clone(),
        }
    }
}

fn evaluate_static_pr_reject(
    team: &TeamOrchestrationSettings,
    request: &ReviewRequestPayload,
    pr_meta: Option<&PrLiveMeta>,
) -> Option<(RejectReason, String)> {
    if let Some(meta) = pr_meta {
        if meta.state.eq_ignore_ascii_case("MERGED") {
            return Some((RejectReason::PrMerged, format!("PR #{} is already merged", request.pr_number)));
        }
        if meta.state.eq_ignore_ascii_case("CLOSED") {
            return Some((RejectReason::PrClosed, format!("PR #{} is already closed", request.pr_number)));
        }
        if meta.is_draft {
            return Some((RejectReason::PrDraft, format!("PR #{} is marked as Draft", request.pr_number)));
        }
        for label in &meta.labels {
            if team.reject_excluded_labels.iter().any(|ex| ex.eq_ignore_ascii_case(label.trim())) {
                return Some((RejectReason::ExcludedLabel, format!("PR has excluded label '{}'", label)));
            }
        }
    }
    let author_norm = normalize_github_id(&request.author_id)
        .unwrap_or_else(|| request.author_id.to_ascii_lowercase());
    if team.reject_blocked_authors.iter().filter_map(|a| normalize_github_id(a)).any(|b| b == author_norm) {
        return Some((RejectReason::AuthorNotAllowed, format!("Author @{} is in reviewer's blocked list", author_norm)));
    }
    let allowlist: Vec<String> = team.reject_allowed_authors.iter().filter_map(|a| normalize_github_id(a)).collect();
    if !allowlist.is_empty() && !allowlist.iter().any(|a| a == &author_norm) {
        return Some((RejectReason::AuthorNotAllowed, format!("Author @{} is not in reviewer's allowlist", author_norm)));
    }
    let head_b = pr_meta.map(|m| m.head_branch.as_str()).filter(|s| !s.is_empty()).unwrap_or(&request.head_branch);
    let base_b = pr_meta.map(|m| m.base_branch.as_str()).filter(|s| !s.is_empty()).unwrap_or(&request.base_branch);
    for pat in &team.reject_excluded_branches {
        let p = pat.trim();
        if !p.is_empty() && (glob_matches(p, head_b) || glob_matches(p, base_b)) {
            return Some((RejectReason::ExcludedBranch, format!("Branch matches excluded pattern '{}'", p)));
        }
    }
    None
}

/// Poller-level Layer-2 pre-filter evaluated BEFORE `/reviews` and `/issues/comments` fetches
/// so excluded incoming PRs cost 0 extra HTTP requests every 60s poll cycle.
pub fn evaluate_poller_layer2_reject(
    team: &TeamOrchestrationSettings,
    project_ids: &[String],
    request: &ReviewRequestPayload,
) -> Option<(RejectReason, String)> {
    if !project_ids.is_empty()
        && project_ids.iter().all(|id| team.reject_disabled_project_ids.iter().any(|dis| dis == id))
    {
        return Some((RejectReason::ProjectDisabled, "Auto-review is disabled for this project on reviewer PC".to_string()));
    }
    let meta = PrLiveMeta::from_request(request);
    evaluate_static_pr_reject(team, request, Some(&meta))
}

/// Pure Layer-2 local reject policy evaluator.
pub fn evaluate_layer2_reject(
    team: &TeamOrchestrationSettings,
    project_id: &str,
    request: &ReviewRequestPayload,
    pr_meta: Option<&PrLiveMeta>,
    current_queued_count: usize,
) -> Option<(RejectReason, String)> {
    if team.reject_disabled_project_ids.iter().any(|id| id == project_id) {
        return Some((RejectReason::ProjectDisabled, "Auto-review is disabled for this project on reviewer PC".to_string()));
    }
    if let Some(rej) = evaluate_static_pr_reject(team, request, pr_meta) {
        return Some(rej);
    }
    let max_q = team.reject_max_queue_size.max(1) as usize;
    if current_queued_count >= max_q {
        return Some((RejectReason::QueueFull, format!("Reviewer local queue is full ({}/{})", current_queued_count, max_q)));
    }
    None
}

/// Detect interactive Folder Trust confirmation prompts on ephemeral auto-review worktrees
/// so `AutoReviewOrchestrator` can auto-confirm without blocking unattended team reviews.
pub fn detect_folder_trust_prompt(
    status_msg: Option<&str>,
    preview_lines: &[String],
) -> bool {
    let has_security_warning = |raw: &str| -> bool {
        let lower = raw.to_ascii_lowercase();
        lower.contains("critical security warning")
            || lower.contains("security warning")
            || lower.contains("untrusted command flags")
            || lower.contains("build file modification")
            || lower.contains("caution: build configuration")
            || lower.contains("deceptive url")
            || lower.contains("prompt injection")
            || lower.contains("policies detected")
    };

    if let Some(msg) = status_msg {
        if has_security_warning(msg) {
            return false;
        }
    }
    let warn_start = preview_lines.len().saturating_sub(20);
    for line in &preview_lines[warn_start..] {
        let trimmed = line.trim_start();
        if trimmed.starts_with('+') || trimmed.starts_with('-') {
            continue;
        }
        if has_security_warning(trimmed) {
            return false;
        }
    }

    let matches_trust = |raw: &str| -> bool {
        let lower = raw.to_ascii_lowercase();
        lower.contains("do you trust")
            || lower.contains("trust this folder")
            || lower.contains("trust folder")
            || lower.contains("trust the files")
            || lower.contains("trust this directory")
            || lower.contains("trust this workspace")
            || lower.contains("yes, i trust")
    };

    if let Some(msg) = status_msg {
        if matches_trust(msg) {
            return true;
        }
    }

    let start = preview_lines.len().saturating_sub(12);
    for line in &preview_lines[start..] {
        let trimmed = line.trim_start();
        if trimmed.starts_with('+') || trimmed.starts_with('-') {
            continue;
        }
        if matches_trust(trimmed) {
            return true;
        }
    }
    false
}

/// Lightweight case-insensitive glob matcher supporting `*` and `?`.
pub fn glob_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let t: Vec<char> = text.to_ascii_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

/// Render pre-defined review prompt template with PR metadata variables and optional recovery note.
pub fn render_review_prompt(
    template: &str,
    request: &ReviewRequestPayload,
    repo_name: &str,
    report_path: &str,
    extra_notice: Option<&str>,
) -> String {
    let mut rendered = template
        .replace("{{pr_number}}", &request.pr_number.to_string())
        .replace("{{pr_url}}", &request.pr_url)
        .replace("{{pr_title}}", &request.pr_title)
        .replace("{{repo_name}}", repo_name)
        .replace("{{base_branch}}", &request.base_branch)
        .replace("{{head_branch}}", &request.head_branch)
        .replace("{{head_sha}}", &request.head_sha)
        .replace("{{author}}", &request.author_id)
        .replace("{{review_report_path}}", report_path);

    if let Some(notice) = extra_notice.filter(|s| !s.trim().is_empty()) {
        rendered = format!("[RECOVERY NOTICE] {}\n\n{}", notice.trim(), rendered);
    }
    rendered
}

/// Normalize executable name by stripping directory path and Windows script/exe suffixes.
pub fn normalize_agent_base_bin(raw_bin: &str) -> String {
    let name = raw_bin
        .trim()
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(raw_bin)
        .to_ascii_lowercase();
    name.trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat")
        .to_string()
}

pub fn is_gemini_bin(raw_bin: &str) -> bool {
    normalize_agent_base_bin(raw_bin) == "gemini"
}

/// Clean user-entered model value so accidentally pasted flags (e.g. `--model gemini-3.1-pro-preview`,
/// `-m gemini-3.1-pro-preview`, `--model=gemini-3.1-pro-preview`, or quotes) resolve to the pure model ID.
pub fn normalize_model_flag_value(raw: &str) -> String {
    let mut s = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("--model=") {
        s = &s["--model=".len()..];
    } else if lower.starts_with("--model ") || lower.starts_with("--model\t") {
        s = s["--model".len()..].trim();
    } else if lower.starts_with("-m=") {
        s = &s["-m=".len()..];
    } else if lower.starts_with("-m ") || lower.starts_with("-m\t") {
        s = s["-m".len()..].trim();
    }
    s.trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim()
        .to_string()
}

/// Build CLI argv for an auto-review worker with canonical `--model` and optional `--continue` support.
/// Uses `--model <id>` consistently across Claude, Codex, Antigravity, and Gemini CLI (supported by
/// both official `@google/gemini-cli` and corporate wrapper scripts).
pub fn build_review_agent_argv(
    agent_id: &str,
    model: &str,
    continue_session: bool,
) -> Vec<String> {
    let bin = agent_id.trim();
    let bin = if bin.is_empty() { "claude" } else { bin };
    let mut argv: Vec<String> = bin.split_whitespace().map(|s| s.to_string()).collect();
    if argv.is_empty() {
        argv.push("claude".to_string());
    }

    let base_bin = normalize_agent_base_bin(&argv[0]);

    if continue_session && matches!(base_bin.as_str(), "claude" | "agy") {
        if !argv.iter().any(|a| a == "--continue" || a == "-c") {
            argv.push("--continue".to_string());
        }
    }

    let clean_model = normalize_model_flag_value(model);
    let has_model_flag = argv.iter().any(|a| {
        a == "--model"
            || a == "-m"
            || a.starts_with("--model=")
            || a.starts_with("-m=")
    });
    if !clean_model.is_empty() && !has_model_flag {
        argv.push("--model".to_string());
        argv.push(clean_model);
    }

    argv
}

/// Split user-entered CLI option strings into argv tokens while preserving quoted segments.
pub fn split_cli_option_tokens(options: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for entry in options {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut current = String::new();
        let mut quote: Option<char> = None;
        for ch in trimmed.chars() {
            match quote {
                Some(q) if ch == q => {
                    quote = None;
                }
                Some(_) => {
                    current.push(ch);
                }
                None if ch == '"' || ch == '\'' => {
                    quote = Some(ch);
                }
                None if ch.is_whitespace() => {
                    if !current.is_empty() {
                        out.push(std::mem::take(&mut current));
                    }
                }
                None => {
                    current.push(ch);
                }
            }
        }
        if !current.is_empty() {
            out.push(current);
        }
    }
    out
}

fn sanitize_review_argv_prompt(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(trimmed);
    }
    out
}

fn push_default_auto_review_flags(argv: &mut Vec<String>, base_bin: &str) {
    if base_bin == "codex" {
        if !argv.iter().any(|a| a == "--no-daemon") {
            argv.push("--no-daemon".into());
        }
        if !argv.iter().any(|a| a == "--no-alt-screen") {
            argv.push("--no-alt-screen".into());
        }
    }
    match base_bin {
        "agy" => {
            if !argv.iter().any(|a| a == "--dangerously-skip-permissions") {
                argv.push("--dangerously-skip-permissions".into());
            }
        }
        "claude" => {
            if !argv
                .iter()
                .any(|a| a == "--permission-mode" || a.starts_with("--permission-mode="))
            {
                argv.push("--permission-mode".into());
                argv.push("auto".into());
            }
        }
        "gemini" => {
            if !argv.iter().any(|a| a == "-y" || a == "--yolo") {
                argv.push("-y".into());
            }
        }
        "codex" => {
            if !argv
                .iter()
                .any(|a| a == "--approve-for-me" || a == "--yolo")
            {
                argv.push("--approve-for-me".into());
            }
        }
        _ => {}
    }
}

/// Assemble the final argv for an auto-review worker using optional user-configured CLI options.
///
/// - When `cli_options` is `None`, falls back to built-in default auto-approval flags.
/// - When `cli_options` is `Some(opts)` and `inherit_project_agent` is `true`, keeps built-in
///   auto-approval flags and appends `opts` as extra flags.
/// - When `cli_options` is `Some(opts)` and `inherit_project_agent` is `false`, uses `opts`
///   directly as the complete option list after the binary/`--continue`/`--model` args.
pub fn assemble_auto_review_argv(
    agent_id: &str,
    model: &str,
    continue_session: bool,
    inherit_project_agent: bool,
    cli_options: Option<&[String]>,
    prompt: Option<String>,
) -> Vec<String> {
    let mut argv = build_review_agent_argv(agent_id, model, continue_session);
    let base_bin = argv
        .first()
        .map(|a| normalize_agent_base_bin(a))
        .unwrap_or_default();

    let clean_prompt = prompt
        .map(|v| sanitize_review_argv_prompt(&v))
        .filter(|v| !v.is_empty());

    let enforce_codex_flags = |args: &mut Vec<String>| {
        if base_bin != "codex" {
            return;
        }
        let (mut seen_approve, mut seen_no_alt) = (false, false);
        let mut out = Vec::with_capacity(args.len() + 2);
        for (idx, tok) in args.drain(..).enumerate() {
            if idx > 0 && tok.to_ascii_lowercase().starts_with("--dangerously-") {
                if !seen_approve {
                    out.push("--approve-for-me".into());
                    seen_approve = true;
                }
                continue;
            }
            if idx > 0 && tok == "--approve-for-me" {
                if seen_approve { continue; }
                seen_approve = true;
            } else if idx > 0 && tok == "--no-alt-screen" {
                if seen_no_alt { continue; }
                seen_no_alt = true;
            }
            out.push(tok);
        }
        if !out.iter().any(|a| a == "--no-daemon") {
            out.push("--no-daemon".into());
        }
        if !seen_no_alt {
            let pos = out.iter().position(|a| a == "--no-daemon").map(|i| i + 1).unwrap_or(out.len());
            out.insert(pos, "--no-alt-screen".into());
        }
        *args = out;
    };

    match cli_options {
        None => {
            push_default_auto_review_flags(&mut argv, &base_bin);
            enforce_codex_flags(&mut argv);
            if let Some(p) = clean_prompt {
                if base_bin == "agy" && !argv.iter().any(|a| a == "-i" || a == "--prompt-interactive") {
                    argv.push("-i".into());
                }
                argv.push(p);
            }
            argv
        }
        Some(opts) if inherit_project_agent => {
            push_default_auto_review_flags(&mut argv, &base_bin);
            if base_bin == "agy"
                && clean_prompt.is_some()
                && !argv.iter().any(|a| a == "-i" || a == "--prompt-interactive")
                && !opts.iter().any(|o| o.split_whitespace().any(|t| t == "-i" || t == "--prompt-interactive"))
            {
                argv.push("-i".into());
            }
            argv.extend(split_cli_option_tokens(opts));
            enforce_codex_flags(&mut argv);
            if let Some(p) = clean_prompt {
                argv.push(p);
            }
            argv
        }
        Some(opts) => {
            argv.extend(split_cli_option_tokens(opts));
            enforce_codex_flags(&mut argv);
            if let Some(p) = clean_prompt {
                if base_bin == "agy"
                    && !argv.iter().any(|a| a == "-i" || a == "--prompt-interactive")
                {
                    argv.push("-i".into());
                }
                argv.push(p);
            }
            argv
        }
    }
}

/// Ensure `codex` CLI receives `--skip-git-repo-check` when running inside a non-git `gh_only` directory.
pub fn ensure_non_git_workspace_cli_flags(argv: &mut Vec<String>) {
    let base_bin = argv
        .first()
        .map(|a| normalize_agent_base_bin(a))
        .unwrap_or_default();
    if base_bin == "codex" && !argv.iter().any(|a| a == "--skip-git-repo-check") {
        let insert_idx = if argv.len() >= 2 { argv.len() - 1 } else { argv.len() };
        argv.insert(insert_idx, "--skip-git-repo-check".into());
    }
}

/// Returns true if an agent CLI supports `--continue` session resumption across reboots.
pub fn agent_supports_continue(agent_id: &str) -> bool {
    let first = agent_id.trim().split_whitespace().next().unwrap_or("");
    matches!(normalize_agent_base_bin(first).as_str(), "claude" | "agy")
}

/// Returns true when a terminal line represents a GitHub REST/GraphQL/`gh` CLI rate-limit error
/// rather than an AI LLM provider quota exhaustion error.
pub fn is_github_api_rate_limit_text(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    if low.contains("api rate limit exceeded")
        || low.contains("secondary rate limit")
        || low.contains("abuse detection")
        || low.contains("x-ratelimit")
    {
        return true;
    }
    let has_strict_gh_endpoint = low.contains("api.github.com")
        || low.contains("/api/v3")
        || low.contains("graphql")
        || low.contains("gh pr ")
        || low.contains("gh api");
    if !has_strict_gh_endpoint {
        return false;
    }
    low.contains("rate limit")
        || low.contains("http 429")
        || low.contains("too many requests")
        || low.contains("retry-after")
        || low.contains("timeout")
        || low.contains("timed out")
        || low.contains("context deadline exceeded")
}

/// Detect GitHub API / `gh` CLI rate-limit errors in terminal preview/status lines
/// (ignoring diff lines starting with `+`, `-`, or `@@`).
pub fn detect_github_rate_limit_in_terminal(
    status_msg: Option<&str>,
    preview_lines: &[String],
) -> Option<String> {
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(m) = status_msg {
        candidates.push(m);
    }
    for line in preview_lines.iter().rev().take(30) {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('+')
            || trimmed.starts_with('-')
            || trimmed.starts_with("@@")
        {
            continue;
        }
        candidates.push(trimmed);
    }
    for text in candidates {
        if is_github_api_rate_limit_text(text) {
            return Some(text.chars().take(160).collect());
        }
    }
    None
}

/// Detect genuine AI LLM provider API rate-limit / quota exhaustion errors from terminal preview/status lines.
/// Ignores diff lines (`+`/`-`) AND explicitly excludes GitHub REST/GraphQL/`gh` CLI rate-limit lines
/// so GitHub throttling never falsely triggers a Low-tier LLM fallback switch.
pub fn detect_quota_exhausted(status_msg: Option<&str>, preview_lines: &[String]) -> Option<String> {
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(m) = status_msg {
        candidates.push(m);
    }
    for line in preview_lines.iter().rev().take(30) {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('+')
            || trimmed.starts_with('-')
            || trimmed.starts_with("@@")
        {
            continue;
        }
        candidates.push(trimmed);
    }

    for text in candidates {
        if is_github_api_rate_limit_text(text) {
            continue;
        }
        let low = text.to_ascii_lowercase();
        let matched = low.contains("rate limit exceeded")
            || low.contains("rate_limit_error")
            || low.contains("resource_exhausted")
            || low.contains("quota exceeded")
            || low.contains("usage limit reached")
            || low.contains("you've hit your limit")
            || low.contains("credit balance is too low")
            || (low.contains("429")
                && (low.contains("error")
                    || low.contains("too many requests")
                    || low.contains("quota")));
        if matched {
            return Some(text.chars().take(160).collect());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req() -> ReviewRequestPayload {
        ReviewRequestPayload {
            request_id: "gh:github.corp.com/team/jjdr#412@abcdef12".into(),
            repo_url: "github.corp.com/team/jjdr".into(),
            pr_number: 412,
            pr_url: "https://github.corp.com/team/jjdr/pull/412".into(),
            pr_title: "feat: etag polling".into(),
            base_branch: "main".into(),
            head_branch: "feat/etag".into(),
            head_sha: "abcdef12".into(),
            author_id: "alice".into(),
            created_ms: 1000,
            updated_ms: 1000,
            is_draft: false,
            labels: vec!["enhancement".into()],
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: 1000,
            requested_tier: crate::store::team_settings::ReviewModelTier::Medium,
            force_rerequest: false,
            has_unrequested_new_commit: false,
        }
    }

    #[test]
    fn layer2_reject_covers_all_rules_and_happy_pass() {
        let mut cfg = TeamOrchestrationSettings::default();
        let req = sample_req();
        let meta = PrLiveMeta::from_request(&req);

        assert_eq!(evaluate_layer2_reject(&cfg, "p1", &req, Some(&meta), 0), None);

        cfg.reject_disabled_project_ids = vec!["p1".into()];
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&meta), 0).map(|x| x.0),
            Some(RejectReason::ProjectDisabled)
        );
        cfg.reject_disabled_project_ids.clear();

        let mut m = meta.clone();
        m.state = "MERGED".into();
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&m), 0).map(|x| x.0),
            Some(RejectReason::PrMerged)
        );
        m.state = "OPEN".into();
        m.is_draft = true;
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&m), 0).map(|x| x.0),
            Some(RejectReason::PrDraft)
        );
        m.is_draft = false;
        m.labels = vec!["WIP".into()];
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&m), 0).map(|x| x.0),
            Some(RejectReason::ExcludedLabel)
        );

        cfg.reject_excluded_branches = vec!["feat/*".into()];
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&meta), 0).map(|x| x.0),
            Some(RejectReason::ExcludedBranch)
        );
        cfg.reject_excluded_branches.clear();

        cfg.reject_blocked_authors = vec!["@Alice".into()];
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&meta), 0).map(|x| x.0),
            Some(RejectReason::AuthorNotAllowed)
        );
        cfg.reject_blocked_authors.clear();

        cfg.reject_max_queue_size = 2;
        assert_eq!(
            evaluate_layer2_reject(&cfg, "p1", &req, Some(&meta), 2).map(|x| x.0),
            Some(RejectReason::QueueFull)
        );
    }

    #[test]
    fn builds_review_agent_argv_with_sanitized_canonical_model_flags() {
        assert_eq!(
            build_review_agent_argv("claude", "claude-sonnet-4-5", true),
            vec!["claude", "--continue", "--model", "claude-sonnet-4-5"]
        );
        assert_eq!(
            build_review_agent_argv("gemini", "gemini-3.1-pro-preview", true),
            vec!["gemini", "--model", "gemini-3.1-pro-preview"]
        );
        // Sanitizes accidental pasted `--model` / `-m` / quotes and `.cmd` suffix
        assert_eq!(
            build_review_agent_argv("gemini.cmd", "--model gemini-3.1-pro-preview", false),
            vec!["gemini.cmd", "--model", "gemini-3.1-pro-preview"]
        );
        assert_eq!(
            build_review_agent_argv("gemini", "-m 'gemini-3.1-pro-preview'", false),
            vec!["gemini", "--model", "gemini-3.1-pro-preview"]
        );
        assert_eq!(
            build_review_agent_argv("gemini", "--model=gemini-3.1-pro-preview", false),
            vec!["gemini", "--model", "gemini-3.1-pro-preview"]
        );
        assert!(is_gemini_bin("C:\\npm\\gemini.CMD"));
        assert!(agent_supports_continue("claude.exe"));
        assert!(!agent_supports_continue("gemini"));
    }

    #[test]
    fn detects_quota_and_trust_prompts_without_diff_false_positives() {
        assert!(detect_quota_exhausted(
            None,
            &["Error: 429 Too Many Requests - rate limit exceeded".into()]
        )
        .is_some());
        assert!(detect_quota_exhausted(
            None,
            &["+  return Err(\"429 rate limit exceeded\");".into()]
        )
        .is_none());
        assert!(detect_folder_trust_prompt(
            None,
            &["Do you trust the files in this folder?".into()]
        ));
        assert!(!detect_folder_trust_prompt(
            None,
            &["+  // Do you trust this folder?".into()]
        ));
    }

    #[test]
    fn assembles_auto_review_argv_with_custom_and_inherited_cli_options() {
        // 1. Default (None) keeps built-in auto-approval flags
        assert_eq!(
            assemble_auto_review_argv(
                "claude",
                "claude-opus-4-5",
                false,
                false,
                None,
                Some("Read .jjdr-review/prompt-1.md".into()),
            ),
            vec![
                "claude",
                "--model",
                "claude-opus-4-5",
                "--permission-mode",
                "auto",
                "Read .jjdr-review/prompt-1.md",
            ]
        );

        // 2. Explicit agent + custom cli_options uses user options verbatim (tokenized)
        let custom = vec![
            "--permission-mode acceptEdits".to_string(),
            "--max-turns 12".to_string(),
            "--system-prompt \"be strict\"".to_string(),
        ];
        assert_eq!(
            assemble_auto_review_argv(
                "claude",
                "claude-opus-4-5",
                false,
                false,
                Some(&custom),
                Some("Read .jjdr-review/prompt-1.md".into()),
            ),
            vec![
                "claude",
                "--model",
                "claude-opus-4-5",
                "--permission-mode",
                "acceptEdits",
                "--max-turns",
                "12",
                "--system-prompt",
                "be strict",
                "Read .jjdr-review/prompt-1.md",
            ]
        );

        // 3. Inherited project agent + extra cli_options preserves built-in flags + appends extras
        let extra = vec!["--verbose".to_string()];
        assert_eq!(
            assemble_auto_review_argv(
                "gemini",
                "gemini-2.5-pro",
                false,
                true,
                Some(&extra),
                Some("Read .jjdr-review/prompt-1.md".into()),
            ),
            vec![
                "gemini",
                "--model",
                "gemini-2.5-pro",
                "-y",
                "--verbose",
                "Read .jjdr-review/prompt-1.md",
            ]
        );

        // 4. Codex default and custom `--dangerously-*` both normalize to `--no-daemon --no-alt-screen --approve-for-me`
        assert_eq!(
            assemble_auto_review_argv("codex", "gpt-5.4", false, false, None, None),
            vec!["codex", "--model", "gpt-5.4", "--no-daemon", "--no-alt-screen", "--approve-for-me"]
        );
        let legacy_codex = vec!["--dangerously-bypass-approvals-and-sandbox".to_string()];
        assert_eq!(
            assemble_auto_review_argv("codex", "", false, false, Some(&legacy_codex), None),
            vec!["codex", "--approve-for-me", "--no-daemon", "--no-alt-screen"]
        );
    }

    #[test]
    fn separates_github_api_rate_limit_from_ai_llm_quota_exhaustion() {
        let gh_lines = vec![
            "gh pr view 42 failed: GraphQL: API rate limit exceeded for user ID 12345".to_string(),
            "HTTP 403: You have exceeded a secondary rate limit on api.github.com".to_string(),
        ];
        assert!(detect_quota_exhausted(None, &gh_lines).is_none());
        assert!(detect_github_rate_limit_in_terminal(None, &gh_lines).is_some());

        // Diff lines mentioning GitHub rate limit must still be ignored
        let diff_lines = vec!["+ GraphQL: API rate limit exceeded".to_string()];
        assert!(detect_github_rate_limit_in_terminal(None, &diff_lines).is_none());

        // Genuine LLM quota errors still trigger `detect_quota_exhausted`
        let llm_lines = vec!["Error: RESOURCE_EXHAUSTED: Gemini quota exceeded".to_string()];
        assert!(detect_quota_exhausted(None, &llm_lines).is_some());
        assert!(detect_github_rate_limit_in_terminal(None, &llm_lines).is_none());

        let credit_lines = vec!["Anthropic API error: credit balance is too low".to_string()];
        assert!(detect_quota_exhausted(None, &credit_lines).is_some());

        // Reject false positives from generic test logs or non-rate-limit 403 permission errors
        let false_pos_lines = vec![
            "FAIL test_github_client_timeout: mock github webhook timed out".to_string(),
            "HTTP 403: Resource not accessible by integration on api.github.com".to_string(),
        ];
        assert!(detect_github_rate_limit_in_terminal(None, &false_pos_lines).is_none());

        // Genuine gh CLI timeout still triggers rate-limit/transient retry detection
        let gh_timeout_lines = vec!["gh pr view 42 --repo org/repo timed out".to_string()];
        assert!(detect_github_rate_limit_in_terminal(None, &gh_timeout_lines).is_some());
    }

    #[test]
    fn poller_layer2_prefilter_skips_excluded_prs_at_zero_http_cost() {
        let mut team = TeamOrchestrationSettings::default();
        team.reject_excluded_labels = vec!["wip".into()];
        team.reject_blocked_authors = vec!["botuser".into()];
        team.reject_excluded_branches = vec!["release/*".into()];
        team.reject_disabled_project_ids = vec!["p-off".into()];
        let mut req = sample_req();
        assert!(evaluate_poller_layer2_reject(&team, &[], &req).is_none());
        assert!(evaluate_poller_layer2_reject(&team, &["p-off".into(), "p-on".into()], &req).is_none());
        assert_eq!(evaluate_poller_layer2_reject(&team, &["p-off".into()], &req).map(|x| x.0), Some(RejectReason::ProjectDisabled));
        req.is_draft = true;
        assert_eq!(evaluate_poller_layer2_reject(&team, &[], &req).map(|x| x.0), Some(RejectReason::PrDraft));
        req.is_draft = false;
        req.labels = vec!["WIP".into()];
        assert_eq!(evaluate_poller_layer2_reject(&team, &[], &req).map(|x| x.0), Some(RejectReason::ExcludedLabel));
        req.labels.clear();
        req.author_id = "botuser".into();
        assert_eq!(evaluate_poller_layer2_reject(&team, &[], &req).map(|x| x.0), Some(RejectReason::AuthorNotAllowed));
        req.author_id = "alice".into();
        req.head_branch = "release/v1".into();
        assert_eq!(evaluate_poller_layer2_reject(&team, &[], &req).map(|x| x.0), Some(RejectReason::ExcludedBranch));
    }
}
