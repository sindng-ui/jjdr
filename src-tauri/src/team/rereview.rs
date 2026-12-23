use std::collections::HashSet;

use crate::store::team_settings::TeamOrchestrationSettings;
use crate::team::github_api::{parse_rfc3339_ms, GhRestReview};
use crate::team::jobs::{AutoReviewJob, AutoReviewJobPhase};
use crate::team::reject::render_review_prompt;
use crate::team::types::{normalize_github_id, ReviewRequestPayload};

/// Deterministic assessment of whether an incoming auto-review is a 2nd+ review (re-review)
/// by my GitHub ID on the same PR.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RereviewAssessment {
    pub is_rereview: bool,
    /// 1-based review round for my GitHub ID on this PR (1 = first review, 2+ = re-review).
    pub review_round: u32,
    /// Number of prior submitted reviews by my GitHub ID on this PR.
    pub previous_review_count: u32,
    /// Most recent commit SHA previously reviewed by my GitHub ID on this PR (if known).
    pub previous_reviewed_sha: Option<String>,
}

impl Default for RereviewAssessment {
    fn default() -> Self {
        Self {
            is_rereview: false,
            review_round: 1,
            previous_review_count: 0,
            previous_reviewed_sha: None,
        }
    }
}

/// Returns true if a GitHub PR review state represents an actually submitted review
/// (excludes `PENDING` unsubmitted draft reviews).
pub fn is_submitted_review_state(state: &str) -> bool {
    matches!(
        state.trim().to_ascii_uppercase().as_str(),
        "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED"
    )
}

/// Primary criterion (zero extra API calls): inspect the already-fetched GitHub PR reviews list
/// (`GET /repos/{owner}/{repo}/pulls/{n}/reviews`) to determine whether `my_github_id` has
/// previously submitted 1 or more reviews on this PR.
pub fn assess_github_rereview(
    reviews: &[GhRestReview],
    my_github_id: &str,
    current_head_sha: &str,
) -> RereviewAssessment {
    let Some(my_norm) = normalize_github_id(my_github_id) else {
        return RereviewAssessment::default();
    };
    let current_sha_trim = current_head_sha.trim();

    let mut previous_review_count = 0u32;
    let mut latest_other_sha: Option<(i64, usize, String)> = None;
    let mut latest_any_sha: Option<(i64, usize, String)> = None;

    for (idx, rev) in reviews.iter().enumerate() {
        let same_user = rev
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_norm.as_str());
        if !same_user || !is_submitted_review_state(&rev.state) {
            continue;
        }

        previous_review_count = previous_review_count.saturating_add(1);

        let Some(sha) = rev
            .commit_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let ts = rev
            .submitted_at
            .as_deref()
            .and_then(parse_rfc3339_ms)
            .unwrap_or(0);

        let is_newer = |best: &Option<(i64, usize, String)>| match best {
            Some((best_ts, best_idx, _)) => ts > *best_ts || (ts == *best_ts && idx > *best_idx),
            None => true,
        };

        if is_newer(&latest_any_sha) {
            latest_any_sha = Some((ts, idx, sha.to_string()));
        }
        if !current_sha_trim.is_empty() && !sha.eq_ignore_ascii_case(current_sha_trim) {
            if is_newer(&latest_other_sha) {
                latest_other_sha = Some((ts, idx, sha.to_string()));
            }
        }
    }

    let previous_reviewed_sha = latest_other_sha
        .or(latest_any_sha)
        .map(|(_, _, sha)| sha);

    RereviewAssessment {
        is_rereview: previous_review_count >= 1,
        review_round: previous_review_count.saturating_add(1),
        previous_review_count,
        previous_reviewed_sha,
    }
}

/// Secondary local safeguard: if the reviewer's AI skill posted a 1st review via an issue comment
/// (`gh pr comment`) instead of a GitHub PR Review, check completed (`ReadyForAck`/`Acked`) local
/// jobs for the same `(repo_url, pr_number)` on a different `head_sha`.
///
/// In-flight/superseded or failed jobs (`Queued`/`CreatingWt`/`Reviewing`/`Failed`) are intentionally
/// NOT counted so a superseded first review still uses the first-review prompt.
pub fn merge_local_completed_rereview(
    assessment: RereviewAssessment,
    jobs: &[AutoReviewJob],
    repo_url: &str,
    pr_number: u64,
    current_head_sha: &str,
) -> RereviewAssessment {
    let mut completed_shas: HashSet<String> = HashSet::new();
    let mut latest_local_sha: Option<(i64, String)> = None;

    for job in jobs {
        if !matches!(
            job.phase,
            AutoReviewJobPhase::ReadyForAck | AutoReviewJobPhase::Acked
        ) {
            continue;
        }
        // Unverified ghost completions (e.g. failed without report/comment) must NOT promote round 1 -> 2
        if job.review_verified == Some(false) {
            continue;
        }
        if !job.repo_url.eq_ignore_ascii_case(repo_url) || job.pr_number != pr_number {
            continue;
        }
        let sha_trim = job.head_sha.trim();
        if sha_trim.is_empty() || sha_trim.eq_ignore_ascii_case(current_head_sha.trim()) {
            continue;
        }
        let sha_lower = sha_trim.to_ascii_lowercase();
        let ts = job.updated_ms.max(job.created_ms);
        match latest_local_sha {
            Some((best_ts, _)) if best_ts > ts => {}
            _ => latest_local_sha = Some((ts, sha_lower.clone())),
        }
        completed_shas.insert(sha_lower);
    }

    let local_count = completed_shas.len() as u32;
    let merged_count = assessment.previous_review_count.max(local_count);

    RereviewAssessment {
        is_rereview: merged_count >= 1,
        review_round: merged_count.saturating_add(1),
        previous_review_count: merged_count,
        previous_reviewed_sha: assessment
            .previous_reviewed_sha
            .or_else(|| latest_local_sha.map(|(_, sha)| sha)),
    }
}

/// Choose the appropriate pre-defined prompt template for first review vs. re-review.
/// If `is_rereview` is true and `rereview_prompt_template` is explicitly cleared/empty,
/// safely falls back to `review_prompt_template`.
pub fn select_review_prompt_template<'a>(
    team: &'a TeamOrchestrationSettings,
    is_rereview: bool,
) -> &'a str {
    if is_rereview && !team.rereview_prompt_template.trim().is_empty() {
        &team.rereview_prompt_template
    } else {
        &team.review_prompt_template
    }
}

/// Select the right prompt template (1st review vs re-review) and render all template variables,
/// including re-review variables `{{review_round}}` and `{{previous_reviewed_sha}}`.
pub fn render_review_prompt_for_job(
    team: &TeamOrchestrationSettings,
    request: &ReviewRequestPayload,
    repo_name: &str,
    report_path: &str,
    extra_notice: Option<&str>,
) -> String {
    let template = select_review_prompt_template(team, request.is_rereview);
    let rendered = render_review_prompt(template, request, repo_name, report_path, extra_notice);
    let round_str = request.review_round.max(1).to_string();
    let prev_sha_str = request
        .previous_reviewed_sha
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("N/A");

    rendered
        .replace("{{review_round}}", &round_str)
        .replace("{{previous_reviewed_sha}}", prev_sha_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::GhRestUser;

    fn mk_review(
        login: &str,
        state: &str,
        commit_id: Option<&str>,
        submitted_at: Option<&str>,
    ) -> GhRestReview {
        GhRestReview {
            id: 0,
            user: Some(GhRestUser {
                login: login.into(),
                name: None,
                avatar_url: None,
            }),
            state: state.into(),
            body: None,
            commit_id: commit_id.map(str::to_string),
            submitted_at: submitted_at.map(str::to_string),
        }
    }

    fn mk_job(
        id: &str,
        pr: u64,
        sha: &str,
        phase: AutoReviewJobPhase,
        updated_ms: i64,
    ) -> AutoReviewJob {
        AutoReviewJob {
            request_id: id.into(),
            repo_url: "github.corp.com/team/jjdr".into(),
            project_id: "p1".into(),
            project_name: "jjdr".into(),
            repo_path: "K:/repos/jjdr".into(),
            fetch_remote: Some("origin".into()),
            pr_number: pr,
            pr_url: format!("https://github.corp.com/team/jjdr/pull/{}", pr),
            pr_title: "feat: re-review".into(),
            base_branch: "main".into(),
            head_branch: "feat/rereview".into(),
            head_sha: sha.into(),
            author_id: "alice".into(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: "claude".into(),
            model: String::new(),
            phase,
            fallback_used: false,
            resume_attempts: 0,
            last_error: None,
            created_ms: updated_ms,
            updated_ms,
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: updated_ms,
            review_verified: None,
            completion_evidence: None,
            requested_tier: crate::store::team_settings::ReviewModelTier::Medium,
            actual_tier: crate::store::team_settings::ReviewModelTier::Medium,
            review_started_ms: None,
            review_duration_ms: None,
            cleanup_stage: None,
            cleanup_worktree_path: None,
            retry_count: 0,
            next_retry_ms: None,
            baseline_review_ids: Vec::new(),
            baseline_comment_ids: Vec::new(),
            user_triggered: false,
            ready_for_ack_since_ms: None,
        }
    }

    #[test]
    fn classifies_first_review_ignoring_other_reviewers_and_pending_drafts() {
        let reviews = vec![
            mk_review("charlie", "APPROVED", Some("sha_v1"), Some("2026-12-01T10:00:00Z")),
            mk_review("dave", "CHANGES_REQUESTED", Some("sha_v1"), Some("2026-12-01T10:05:00Z")),
            // My own unsubmitted PENDING draft does NOT count as a completed first review
            mk_review("Bob", "PENDING", Some("sha_v1"), None),
        ];

        let res = assess_github_rereview(&reviews, "bob", "sha_v2");
        assert!(!res.is_rereview);
        assert_eq!(res.review_round, 1);
        assert_eq!(res.previous_review_count, 0);
        assert_eq!(res.previous_reviewed_sha, None);
    }

    #[test]
    fn classifies_second_and_third_reviews_with_latest_commit_sha() {
        let reviews = vec![
            mk_review("Bob", "COMMENTED", Some("sha_v2"), Some("2026-12-01T12:00:00Z")),
            mk_review("bob", "CHANGES_REQUESTED", Some("sha_v1"), Some("2026-12-01T10:00:00Z")),
            mk_review("charlie", "APPROVED", Some("sha_v3"), Some("2026-12-01T13:00:00Z")),
        ];

        let res = assess_github_rereview(&reviews, "@bob", "sha_v3");
        assert!(res.is_rereview);
        assert_eq!(res.previous_review_count, 2);
        assert_eq!(res.review_round, 3);
        assert_eq!(res.previous_reviewed_sha.as_deref(), Some("sha_v2"));
    }

    #[test]
    fn counts_dismissed_prior_review_as_rereview() {
        let reviews = vec![mk_review(
            "bob",
            "DISMISSED",
            Some("sha_v1"),
            Some("2026-12-01T10:00:00Z"),
        )];

        let res = assess_github_rereview(&reviews, "bob", "sha_v1");
        assert!(res.is_rereview);
        assert_eq!(res.review_round, 2);
        assert_eq!(res.previous_reviewed_sha.as_deref(), Some("sha_v1"));
    }

    #[test]
    fn merges_local_completed_jobs_without_counting_superseded_or_failed_jobs() {
        let jobs = vec![
            mk_job("j1", 42, "sha_v1", AutoReviewJobPhase::Reviewing, 100),
            mk_job("j2", 42, "sha_v2", AutoReviewJobPhase::Failed, 200),
            mk_job("j3", 42, "sha_v3", AutoReviewJobPhase::Queued, 300),
        ];
        // None of the local jobs completed -> stays 1st review
        let first = merge_local_completed_rereview(
            RereviewAssessment::default(),
            &jobs,
            "github.corp.com/team/jjdr",
            42,
            "sha_v4",
        );
        assert!(!first.is_rereview);
        assert_eq!(first.review_round, 1);

        // Once a prior SHA finished (`Acked` or `ReadyForAck`), promotes to re-review
        let completed_jobs = vec![
            mk_job("j1", 42, "sha_v1", AutoReviewJobPhase::Acked, 100),
            mk_job("j2", 42, "sha_v2", AutoReviewJobPhase::ReadyForAck, 250),
            // Duplicate SHA ignored in distinct commit count
            mk_job("j2b", 42, "SHA_V2", AutoReviewJobPhase::Acked, 260),
            // Current SHA ignored
            mk_job("j3", 42, "sha_v3", AutoReviewJobPhase::Acked, 300),
        ];
        let rerev = merge_local_completed_rereview(
            RereviewAssessment::default(),
            &completed_jobs,
            "github.corp.com/team/jjdr",
            42,
            "sha_v3",
        );
        assert!(rerev.is_rereview);
        assert_eq!(rerev.previous_review_count, 2);
        assert_eq!(rerev.review_round, 3);
        assert_eq!(rerev.previous_reviewed_sha.as_deref(), Some("sha_v2"));

        // Unverified ghost completion (`review_verified == Some(false)`) must NOT promote round 1 -> 2
        let mut ghost = mk_job("ghost", 42, "sha_v1", AutoReviewJobPhase::Acked, 100);
        ghost.review_verified = Some(false);
        let not_promoted = merge_local_completed_rereview(
            RereviewAssessment::default(),
            &[ghost],
            "github.corp.com/team/jjdr",
            42,
            "sha_v2",
        );
        assert!(!not_promoted.is_rereview);
        assert_eq!(not_promoted.review_round, 1);
    }

    #[test]
    fn selects_and_renders_first_vs_rereview_prompts_with_empty_fallback() {
        let mut team = TeamOrchestrationSettings::default();
        team.review_prompt_template = "FIRST #{{pr_number}} round={{review_round}}".into();
        team.rereview_prompt_template =
            "REREVIEW #{{pr_number}} round={{review_round}} prev={{previous_reviewed_sha}}".into();

        let first_req = ReviewRequestPayload {
            request_id: "r1".into(),
            repo_url: "github.corp.com/team/jjdr".into(),
            pr_number: 77,
            pr_url: "https://github.corp.com/team/jjdr/pull/77".into(),
            pr_title: "Add feature".into(),
            base_branch: "main".into(),
            head_branch: "feat/x".into(),
            head_sha: "sha_v1".into(),
            author_id: "alice".into(),
            created_ms: 1000,
            updated_ms: 1000,
            is_draft: false,
            labels: vec![],
            is_rereview: false,
            review_round: 1,
            previous_reviewed_sha: None,
            requested_at_ms: 1000,
            requested_tier: crate::store::team_settings::ReviewModelTier::Medium,
            force_rerequest: false,
            has_unrequested_new_commit: false,
        };
        let rendered_first =
            render_review_prompt_for_job(&team, &first_req, "jjdr", ".jjdr-review/pr-77.md", None);
        assert_eq!(rendered_first, "FIRST #77 round=1");

        let rereview_req = ReviewRequestPayload {
            head_sha: "sha_v2".into(),
            is_rereview: true,
            review_round: 2,
            previous_reviewed_sha: Some("sha_v1".into()),
            ..first_req.clone()
        };
        let rendered_rerev = render_review_prompt_for_job(
            &team,
            &rereview_req,
            "jjdr",
            ".jjdr-review/pr-77.md",
            None,
        );
        assert_eq!(rendered_rerev, "REREVIEW #77 round=2 prev=sha_v1");

        // Clearing rereview_prompt_template falls back cleanly to review_prompt_template
        team.rereview_prompt_template = "   ".into();
        let fallback = render_review_prompt_for_job(
            &team,
            &rereview_req,
            "jjdr",
            ".jjdr-review/pr-77.md",
            None,
        );
        assert_eq!(fallback, "FIRST #77 round=2");
    }
}
