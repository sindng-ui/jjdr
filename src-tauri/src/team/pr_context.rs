#[cfg(not(test))]
use std::path::Path;

use crate::team::github_api::{GhRestIssueComment, GhRestPull, GhRestReview};

const MAX_CONTEXT_BYTES: usize = 48 * 1024;
const MAX_PR_BODY_CHARS: usize = 8 * 1024;
const MAX_ENTRY_BODY_CHARS: usize = 1_500;
const MAX_REVIEWS_INCLUDED: usize = 20;
const MAX_COMMENTS_INCLUDED: usize = 20;

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push_str("\n...[truncated]");
    out
}

/// Builds a bounded local markdown context file (<= 48KB) from already-cached PR metadata,
/// reviews, issue comments, and local `git diff --stat` so AI review workers do not waste
/// GitHub API quota re-running `gh pr view` / `gh pr diff` / `gh api` on launch.
pub fn build_local_pr_context_markdown(
    pr_number: u64,
    pr_title: &str,
    pr_url: &str,
    author_id: &str,
    base_branch: &str,
    head_branch: &str,
    head_sha: &str,
    cached_pr: Option<&GhRestPull>,
    reviews: &[GhRestReview],
    comments: &[GhRestIssueComment],
    diff_stat: Option<&str>,
) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str(&format!("# PR #{} — {}\n\n", pr_number, pr_title.trim()));
    out.push_str(&format!("- URL: {}\n", pr_url.trim()));
    out.push_str(&format!("- Author: @{}\n", author_id.trim()));
    out.push_str(&format!(
        "- Branches: `{}` <- `{}` (`{}`)\n",
        base_branch.trim(),
        head_branch.trim(),
        head_sha.chars().take(12).collect::<String>()
    ));

    if let Some(pr) = cached_pr {
        if !pr.labels.is_empty() {
            let labels: Vec<&str> = pr.labels.iter().map(|l| l.name.as_str()).collect();
            out.push_str(&format!("- Labels: {}\n", labels.join(", ")));
        }
        if let Some(body) = pr.body.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            out.push_str("\n## PR Description\n\n");
            out.push_str(&truncate_chars(body, MAX_PR_BODY_CHARS));
            out.push('\n');
        }
    }

    if let Some(stat) = diff_stat.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("\n## Local Git Diff Summary\n\n```text\n");
        out.push_str(&truncate_chars(stat, 6_000));
        out.push_str("\n```\n");
    }

    if !reviews.is_empty() {
        out.push_str("\n## Recent Reviews\n\n");
        let start = reviews.len().saturating_sub(MAX_REVIEWS_INCLUDED);
        for rev in &reviews[start..] {
            let user = rev
                .user
                .as_ref()
                .map(|u| u.login.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown");
            let state = rev.state.trim();
            let submitted = rev.submitted_at.as_deref().unwrap_or("");
            out.push_str(&format!("- **@{}** `{}` ({})\n", user, state, submitted));
            if let Some(body) = rev.body.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                out.push_str("  > ");
                out.push_str(
                    &truncate_chars(body, MAX_ENTRY_BODY_CHARS).replace('\n', "\n  > "),
                );
                out.push('\n');
            }
        }
    }

    if !comments.is_empty() {
        out.push_str("\n## Recent Issue Comments\n\n");
        let start = comments.len().saturating_sub(MAX_COMMENTS_INCLUDED);
        for c in &comments[start..] {
            let user = c
                .user
                .as_ref()
                .map(|u| u.login.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown");
            let ts = if !c.updated_at.is_empty() {
                c.updated_at.as_str()
            } else {
                c.created_at.as_str()
            };
            out.push_str(&format!("- **@{}** ({})\n", user, ts));
            if let Some(body) = c.body.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                out.push_str("  > ");
                out.push_str(
                    &truncate_chars(body, MAX_ENTRY_BODY_CHARS).replace('\n', "\n  > "),
                );
                out.push('\n');
            }
        }
    }

    if out.len() > MAX_CONTEXT_BYTES {
        let mut cutoff = MAX_CONTEXT_BYTES.saturating_sub(48);
        while cutoff > 0 && !out.is_char_boundary(cutoff) {
            cutoff -= 1;
        }
        out.truncate(cutoff);
        out.push_str("\n\n...[context truncated to 48KB]\n");
    }

    out
}

/// Verified local git base diff metadata computed for an auto-review worktree.
#[derive(Debug, Clone, Default)]
pub struct LocalDiffContext {
    pub verified_base_ref: Option<String>,
    pub diff_stat: Option<String>,
}

/// Soft, accuracy-first prompt hint steering AI review workers to leverage pre-saved local PR
/// metadata and verified local git diffs first, while explicitly allowing `gh` fallbacks whenever
/// needed for diff accuracy, inline review threads, or inline review submission.
pub fn build_api_saving_review_notice(
    context_rel_path: &str,
    verified_diff_ref: Option<&str>,
    pr_number: u64,
    repo_url: &str,
    is_rereview: bool,
) -> String {
    let mut msg = if let Some(ref_spec) = verified_diff_ref.map(str::trim).filter(|s| !s.is_empty()) {
        format!(
            "[API Quota Hint] Local PR metadata & prior top-level reviews are pre-saved at `{}` (verified PR base `{}`). Prefer reading that file and inspecting code/diffs locally via `git diff {}...HEAD` (and local files) to conserve GitHub API quota. Review accuracy always takes priority: if you need inline review comment threads, missing PR details, or full diff verification, falling back to `gh pr diff {} --repo {}`, `gh pr view {} --repo {}`, or `gh api` is fully allowed. Submit your final review normally via `gh pr review {} --repo {}`, `gh pr comment {} --repo {}`, or `gh api` (if posting inline review comments).",
            context_rel_path, ref_spec, ref_spec, pr_number, repo_url, pr_number, repo_url, pr_number, repo_url, pr_number, repo_url
        )
    } else {
        format!(
            "[API Quota Hint] Local PR metadata & prior top-level reviews are pre-saved at `{}`, but the local git base commit could not be verified against the PR base. Use `gh pr diff {} --repo {}` (and `gh pr view {} --repo {}` if needed) to ensure an accurate PR diff, inspect local files as needed, and submit your final review normally via `gh pr review {} --repo {}`, `gh pr comment {} --repo {}`, or `gh api`.",
            context_rel_path, pr_number, repo_url, pr_number, repo_url, pr_number, repo_url, pr_number, repo_url
        )
    };
    if is_rereview {
        msg.push_str(
            " Note: This is a re-review round; the pre-saved summary does not include line-level inline review threads, so fetching prior inline review comments via `gh api` is allowed whenever needed.",
        );
    }
    msg
}

/// Verifies an accurate local PR base ref and computes `git diff --stat <base>...HEAD`.
/// - When `base_sha` (exact PR base commit from GitHub REST) is provided, ONLY accepts it if
///   present locally with a valid merge-base to HEAD (never falls back to a potentially stale
///   `<remote>/<base_branch>` that could diff unrelated commits).
/// - When `base_sha` is unavailable, falls back to `<fetch_remote>/<base_branch>` only if both
///   the ref and `git merge-base` resolve cleanly.
#[cfg(not(test))]
pub async fn collect_verified_local_diff_context(
    wt_path: &str,
    fetch_remote: Option<&str>,
    base_branch: &str,
    base_sha: Option<&str>,
) -> LocalDiffContext {
    use std::time::Duration;
    let wt = Path::new(wt_path);
    let trimmed_sha = base_sha
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('-'));

    let verified_ref: Option<String> = if let Some(sha) = trimmed_sha {
        let commit_spec = format!("{}^{{commit}}", sha);
        let exists = crate::git::inspect::run_git_with_timeout(
            wt,
            &["cat-file", "-e", &commit_spec],
            Duration::from_secs(4),
        )
        .await
        .is_ok();
        let has_merge_base = exists
            && crate::git::inspect::run_git_with_timeout(
                wt,
                &["merge-base", sha, "HEAD"],
                Duration::from_secs(4),
            )
            .await
            .is_ok();
        has_merge_base.then(|| sha.to_string())
    } else {
        let base = base_branch.trim();
        let remote = fetch_remote
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('-'))
            .unwrap_or("origin");
        if base.is_empty() || base.starts_with('-') {
            None
        } else {
            let spec = format!("{}/{}", remote, base);
            let commit_spec = format!("{}^{{commit}}", spec);
            let exists = crate::git::inspect::run_git_with_timeout(
                wt,
                &["rev-parse", "--verify", &commit_spec],
                Duration::from_secs(4),
            )
            .await
            .is_ok();
            let has_merge_base = exists
                && crate::git::inspect::run_git_with_timeout(
                    wt,
                    &["merge-base", &spec, "HEAD"],
                    Duration::from_secs(4),
                )
                .await
                .is_ok();
            has_merge_base.then_some(spec)
        }
    };

    let Some(ref_spec) = verified_ref else {
        return LocalDiffContext::default();
    };
    let range = format!("{}...HEAD", ref_spec);
    let diff_stat = match crate::git::inspect::run_git_with_timeout(
        wt,
        &["diff", "--stat", &range],
        Duration::from_secs(6),
    )
    .await
    {
        Ok(out) if !out.trim().is_empty() => Some(out),
        _ => None,
    };
    LocalDiffContext {
        verified_base_ref: Some(ref_spec),
        diff_stat,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api_types::{GhRestBranchRef, GhRestLabel, GhRestUser};

    #[test]
    fn builds_bounded_local_pr_context_markdown_under_48kb() {
        let huge_body = "x".repeat(20_000);
        let pr = GhRestPull {
            number: 42,
            html_url: "https://github.com/org/repo/pull/42".to_string(),
            title: "Big PR".to_string(),
            body: Some(huge_body),
            state: "open".to_string(),
            draft: false,
            created_at: "2026-12-20T00:00:00Z".to_string(),
            updated_at: "2026-12-21T00:00:00Z".to_string(),
            user: Some(GhRestUser {
                login: "alice".to_string(),
                name: None,
                avatar_url: None,
            }),
            base: GhRestBranchRef {
                ref_name: "main".to_string(),
                sha: "111".to_string(),
            },
            head: GhRestBranchRef {
                ref_name: "feat/x".to_string(),
                sha: "222".to_string(),
            },
            labels: vec![GhRestLabel {
                name: "backend".to_string(),
            }],
            requested_reviewers: vec![],
        };
        let reviews: Vec<GhRestReview> = (0..30)
            .map(|i| GhRestReview {
                id: i,
                user: Some(GhRestUser {
                    login: format!("rev{}", i),
                    name: None,
                    avatar_url: None,
                }),
                state: "COMMENTED".to_string(),
                body: Some("A".repeat(2000)),
                commit_id: None,
                submitted_at: Some("2026-12-21T01:00:00Z".to_string()),
            })
            .collect();
        let comments: Vec<GhRestIssueComment> = (0..30)
            .map(|i| GhRestIssueComment {
                id: i,
                user: Some(GhRestUser {
                    login: format!("usr{}", i),
                    name: None,
                    avatar_url: None,
                }),
                body: Some("B".repeat(2000)),
                created_at: "2026-12-21T01:00:00Z".to_string(),
                updated_at: "2026-12-21T01:00:00Z".to_string(),
            })
            .collect();

        let md = build_local_pr_context_markdown(
            42,
            "Big PR",
            "https://github.com/org/repo/pull/42",
            "alice",
            "main",
            "feat/x",
            "abcdef1234567890",
            Some(&pr),
            &reviews,
            &comments,
            Some(" src/main.rs | 12 +++---\n 1 file changed"),
        );

        assert!(md.len() <= MAX_CONTEXT_BYTES);
        assert!(md.contains("# PR #42 — Big PR"));
        assert!(md.contains("src/main.rs | 12"));
        assert!(md.contains("rev29"));
        assert!(!md.contains("rev0"));
    }

    #[test]
    fn builds_soft_api_saving_notice_for_verified_and_unverified_base() {
        let verified = build_api_saving_review_notice(
            ".jjdr-review/pr-42-context.md",
            Some("abc123def456"),
            42,
            "github.com/org/repo",
            false,
        );
        assert!(verified.contains(".jjdr-review/pr-42-context.md"));
        assert!(verified.contains("git diff abc123def456...HEAD"));
        assert!(verified.contains("gh pr diff 42 --repo github.com/org/repo"));
        assert!(verified.contains("fully allowed"));
        assert!(!verified.contains("Reserve `gh` ONLY"));

        let unverified = build_api_saving_review_notice(
            ".jjdr-review/pr-42-context.md",
            None,
            42,
            "github.com/org/repo",
            true,
        );
        assert!(unverified.contains("could not be verified"));
        assert!(unverified.contains("gh pr diff 42 --repo github.com/org/repo"));
        assert!(unverified.contains("re-review round"));
        assert!(unverified.contains("inline review"));
    }
}
