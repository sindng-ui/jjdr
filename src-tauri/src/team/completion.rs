use crate::team::github_api::{parse_rfc3339_ms, GhRestIssueComment, GhRestReview};
use crate::team::types::normalize_github_id;

/// Minimum elapsed time (ms) after launch before accepting a live terminal's `done` status,
/// preventing immediate startup idle/done spikes from prematurely closing a review.
pub const MIN_LIVE_DONE_AGE_MS: i64 = 4_000;
/// Grace period (secs) before treating a vanished terminal (`term == None`) as a zombie session.
pub const ZOMBIE_MISSING_TERMINAL_SECS: u64 = 10;
/// Margin (ms) before job creation to match a GitHub review/comment posted during this job run.
/// Generous 30s tolerance absorbs minor local/server clock skew alongside server-clock alignment.
const EVIDENCE_TIME_MARGIN_MS: i64 = 30_000;

/// Pure deterministic outcome for evaluating a reviewing job's terminal state at completion.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalCompletionOutcome {
    StillRunning,
    VerifiedComplete {
        evidence: &'static str,
        allow_immediate_ack: bool,
        warning: Option<String>,
    },
    /// AI wrote a local report (or finished/errored) without posting a GitHub PR review/comment.
    /// Must NEVER transition to Completed (`ReadyForAck`/`Acked`) or delete the worktree.
    CommentMissing {
        has_local_report: bool,
        reason: String,
    },
    Failed {
        reason: String,
    },
}

/// Extract a concise error snippet from the tail of terminal preview lines when a worker crashes.
pub fn extract_error_snippet(status_msg: Option<&str>, preview_lines: &[String]) -> Option<String> {
    if let Some(msg) = status_msg.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(msg.chars().take(180).collect());
    }
    for line in preview_lines.iter().rev().take(20) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let low = trimmed.to_ascii_lowercase();
        if low.contains("error")
            || low.contains("failed")
            || low.contains("exception")
            || low.contains("unauthorized")
            || low.contains("forbidden")
            || low.contains("not found")
            || low.contains("invalid")
        {
            return Some(trimmed.chars().take(180).collect());
        }
    }
    preview_lines
        .iter()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.trim().chars().take(180).collect())
}

/// Returns the latest GitHub PR review submitted by `my_github_id` on `head_sha` at/after `since_ms`
/// (or any substantive review on `head_sha` when `since_ms <= 0`), excluding pre-existing `excluded_ids`.
pub fn find_latest_gh_review_evidence_excluding<'a>(
    reviews: &'a [GhRestReview],
    my_github_id: &str,
    head_sha: &str,
    since_ms: i64,
    excluded_ids: &[u64],
) -> Option<&'a GhRestReview> {
    let my_norm = normalize_github_id(my_github_id)?;
    let floor_ms = since_ms.saturating_sub(EVIDENCE_TIME_MARGIN_MS);
    reviews
        .iter()
        .filter_map(|r| {
            if r.id > 0 && excluded_ids.contains(&r.id) {
                return None;
            }
            let same_user = r
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(my_norm.as_str());
            let substantive = matches!(
                r.state.trim().to_ascii_uppercase().as_str(),
                "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"
            );
            if !same_user || !substantive {
                return None;
            }
            let commit_trimmed = r.commit_id.as_deref().map(str::trim).unwrap_or("");
            let same_sha = !commit_trimmed.is_empty() && commit_trimmed.eq_ignore_ascii_case(head_sha);
            let ts = r
                .submitted_at
                .as_deref()
                .and_then(parse_rfc3339_ms)
                .unwrap_or(0);
            let matched_commit = same_sha || (since_ms > 0 && ts >= floor_ms && commit_trimmed.is_empty());
            if matched_commit && (since_ms <= 0 || ts >= floor_ms) {
                Some((ts, r))
            } else {
                None
            }
        })
        .max_by_key(|(ts, _)| *ts)
        .map(|(_, r)| r)
}

/// Returns the latest GitHub PR review submitted by `my_github_id` on `head_sha` at/after `since_ms`
/// (or any substantive review on `head_sha` when `since_ms <= 0`).
pub fn find_latest_gh_review_evidence<'a>(
    reviews: &'a [GhRestReview],
    my_github_id: &str,
    head_sha: &str,
    since_ms: i64,
) -> Option<&'a GhRestReview> {
    find_latest_gh_review_evidence_excluding(reviews, my_github_id, head_sha, since_ms, &[])
}

/// Returns true if `my_github_id` submitted a GitHub PR review on `head_sha` at/after `since_ms`
/// (or any substantive review on `head_sha` when `since_ms <= 0`).
pub fn has_gh_review_evidence(
    reviews: &[GhRestReview],
    my_github_id: &str,
    head_sha: &str,
    since_ms: i64,
) -> bool {
    find_latest_gh_review_evidence(reviews, my_github_id, head_sha, since_ms).is_some()
}

/// Returns the latest PR issue comment (`gh pr comment`) posted by `my_github_id` at/after `since_ms`,
/// excluding pre-existing `excluded_ids`.
pub fn find_latest_gh_issue_comment_evidence_excluding<'a>(
    comments: &'a [GhRestIssueComment],
    my_github_id: &str,
    since_ms: i64,
    excluded_ids: &[u64],
) -> Option<&'a GhRestIssueComment> {
    let my_norm = normalize_github_id(my_github_id)?;
    let floor_ms = since_ms.saturating_sub(EVIDENCE_TIME_MARGIN_MS);
    comments
        .iter()
        .filter_map(|c| {
            if c.id > 0 && excluded_ids.contains(&c.id) {
                return None;
            }
            let same_user = c
                .user
                .as_ref()
                .and_then(|u| normalize_github_id(&u.login))
                .as_deref()
                == Some(my_norm.as_str());
            if !same_user {
                return None;
            }
            let ts = parse_rfc3339_ms(&c.created_at)
                .or_else(|| parse_rfc3339_ms(&c.updated_at))
                .unwrap_or(0);
            if ts >= floor_ms {
                Some((ts, c))
            } else {
                None
            }
        })
        .max_by_key(|(ts, _)| *ts)
        .map(|(_, c)| c)
}

/// Returns the latest PR issue comment (`gh pr comment`) posted by `my_github_id` at/after `since_ms`.
pub fn find_latest_gh_issue_comment_evidence<'a>(
    comments: &'a [GhRestIssueComment],
    my_github_id: &str,
    since_ms: i64,
) -> Option<&'a GhRestIssueComment> {
    find_latest_gh_issue_comment_evidence_excluding(comments, my_github_id, since_ms, &[])
}

/// Returns true if `my_github_id` has an unsubmitted `PENDING` draft PR review on GitHub
/// (which remains invisible to the PR author until explicitly submitted).
pub fn has_pending_draft_review(reviews: &[GhRestReview], my_github_id: &str) -> bool {
    let Some(my_norm) = normalize_github_id(my_github_id) else {
        return false;
    };
    reviews.iter().any(|r| {
        let same_user = r
            .user
            .as_ref()
            .and_then(|u| normalize_github_id(&u.login))
            .as_deref()
            == Some(my_norm.as_str());
        same_user && r.state.trim().eq_ignore_ascii_case("PENDING")
    })
}

/// Returns true if `my_github_id` posted a PR issue comment (`gh pr comment`) at/after `since_ms`.
pub fn has_gh_issue_comment_evidence(
    comments: &[GhRestIssueComment],
    my_github_id: &str,
    since_ms: i64,
) -> bool {
    find_latest_gh_issue_comment_evidence(comments, my_github_id, since_ms).is_some()
}

/// Pure verifier preventing "ghost completions" where an AI CLI exits or goes idle without
/// writing a review report or posting a GitHub review/comment.
#[allow(clippy::too_many_arguments)]
pub fn classify_terminal_outcome(
    is_finished: bool,
    exit_code: Option<i32>,
    signal: Option<i32>,
    status_state: &str,
    status_msg: Option<&str>,
    preview_lines: &[String],
    elapsed_ms: i64,
    report_substantive: bool,
    github_posted: bool,
) -> TerminalCompletionOutcome {
    classify_terminal_outcome_with_draft(
        is_finished,
        exit_code,
        signal,
        status_state,
        status_msg,
        preview_lines,
        elapsed_ms,
        report_substantive,
        github_posted,
        false,
    )
}

/// Extended verifier that also treats an unsubmitted GitHub `PENDING` draft review (even when
/// no local `.jjdr-review/pr-<N>.md` exists) as `CommentMissing` so the monitor nudges submission
/// instead of spawning a duplicate low-tier fallback review.
#[allow(clippy::too_many_arguments)]
pub fn classify_terminal_outcome_with_draft(
    is_finished: bool,
    exit_code: Option<i32>,
    signal: Option<i32>,
    status_state: &str,
    status_msg: Option<&str>,
    preview_lines: &[String],
    elapsed_ms: i64,
    report_substantive: bool,
    github_posted: bool,
    has_pending_draft: bool,
) -> TerminalCompletionOutcome {
    let nonzero_exit = is_finished && (exit_code.is_some_and(|c| c != 0) || signal.is_some());
    let is_error_state = status_state.eq_ignore_ascii_case("error");

    if is_error_state || nonzero_exit {
        let snippet = extract_error_snippet(status_msg, preview_lines);
        if github_posted {
            let evidence = if report_substantive {
                "gh_and_md"
            } else {
                "gh_only"
            };
            let warn_msg = if let Some(code) = exit_code.filter(|&c| c != 0) {
                format!(
                    "AI 프로세스가 종료 코드 {}로 종료되었으나 GitHub 리뷰 코멘트가 확인되었습니다.",
                    code
                )
            } else {
                "AI 세션이 오류 상태로 종료되었으나 GitHub 리뷰 코멘트가 확인되었습니다."
                    .to_string()
            };
            return TerminalCompletionOutcome::VerifiedComplete {
                evidence,
                allow_immediate_ack: false,
                warning: Some(warn_msg),
            };
        }

        if report_substantive || has_pending_draft {
            let base = if report_substantive {
                if let Some(code) = exit_code.filter(|&c| c != 0) {
                    format!(
                        "로컬 리뷰 리포트는 작성되었으나 GitHub 코멘트가 등록되지 않은 채 종료되었습니다 (exit code {})",
                        code
                    )
                } else {
                    "로컬 리뷰 리포트는 작성되었으나 GitHub 코멘트가 등록되지 않은 채 오류로 종료되었습니다."
                        .to_string()
                }
            } else {
                "GitHub에 미제출(PENDING) 드래프트 리뷰만 생성된 채 종료되었습니다."
                    .to_string()
            };
            let reason = match snippet {
                Some(s) => format!("{}: {}", base, s),
                None => base,
            };
            return TerminalCompletionOutcome::CommentMissing {
                has_local_report: report_substantive,
                reason,
            };
        }

        let base_reason = if let Some(code) = exit_code.filter(|&c| c != 0) {
            format!("AI 리뷰 세션 비정상 종료 (exit code {})", code)
        } else if let Some(sig) = signal {
            format!("AI 리뷰 세션 시그널 종료 (signal {})", sig)
        } else {
            "AI 리뷰 세션 오류 상태로 종료됨".to_string()
        };
        let reason = match snippet {
            Some(s) => format!("{}: {}", base_reason, s),
            None => base_reason,
        };
        return TerminalCompletionOutcome::Failed { reason };
    }

    let reached_done = is_finished || (status_state == "done" && elapsed_ms >= MIN_LIVE_DONE_AGE_MS);
    if !reached_done {
        return TerminalCompletionOutcome::StillRunning;
    }

    match (github_posted, report_substantive) {
        (true, true) => TerminalCompletionOutcome::VerifiedComplete {
            evidence: "gh_and_md",
            allow_immediate_ack: true,
            warning: None,
        },
        (true, false) => TerminalCompletionOutcome::VerifiedComplete {
            evidence: "gh_only",
            allow_immediate_ack: true,
            warning: None,
        },
        (false, true) => TerminalCompletionOutcome::CommentMissing {
            has_local_report: true,
            reason: "로컬 리뷰 리포트는 작성되었으나 GitHub PR에 코멘트가 등록되지 않았습니다."
                .to_string(),
        },
        (false, false) if has_pending_draft => TerminalCompletionOutcome::CommentMissing {
            has_local_report: false,
            reason: "GitHub PR에 미제출(PENDING) 드래프트 리뷰만 남아있어 최종 등록되지 않았습니다."
                .to_string(),
        },
        (false, false) => {
            let snippet = extract_error_snippet(status_msg, preview_lines);
            let reason = match snippet {
                Some(s) => format!(
                    "리뷰 리포트와 GitHub 코멘트가 생성되지 않아 완료로 인정되지 않았습니다 ({})",
                    s
                ),
                None => "리뷰 리포트와 GitHub 코멘트가 생성되지 않아 완료로 인정되지 않았습니다."
                    .to_string(),
            };
            TerminalCompletionOutcome::Failed { reason }
        }
    }
}

/// Exponential backoff delay (seconds) between uncached GitHub evidence checks
/// while an auto-review terminal is `idle` with a local report written but no GH comment yet.
/// Prevents 2-second polling loops from burning 3,600 GitHub REST requests/hour.
pub fn compute_idle_gh_backoff_secs(attempt: u32) -> u64 {
    match attempt {
        0 => 0,
        1 => 15,
        2 => 30,
        _ => 60,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::github_api::GhRestUser;

    #[test]
    fn computes_idle_gh_backoff_sequence() {
        assert_eq!(compute_idle_gh_backoff_secs(0), 0);
        assert_eq!(compute_idle_gh_backoff_secs(1), 15);
        assert_eq!(compute_idle_gh_backoff_secs(2), 30);
        assert_eq!(compute_idle_gh_backoff_secs(3), 60);
        assert_eq!(compute_idle_gh_backoff_secs(10), 60);
    }

    #[test]
    fn rejects_ghost_completions_without_report_or_github_review() {
        let res = classify_terminal_outcome(
            true,
            Some(0),
            None,
            "done",
            None,
            &["Error: gh auth token expired".into()],
            20_000,
            false,
            false,
        );
        match res {
            TerminalCompletionOutcome::Failed { reason } => {
                assert!(reason.contains("리뷰 리포트와 GitHub 코멘트가 생성되지 않아"));
                assert!(reason.contains("gh auth token expired"));
            }
            other => panic!("expected Failed, got {:?}", other),
        }

        let crash = classify_terminal_outcome(
            true,
            Some(1),
            None,
            "idle",
            None,
            &["fatal: unknown flag --model".into()],
            5_000,
            false,
            false,
        );
        assert!(matches!(crash, TerminalCompletionOutcome::Failed { .. }));

        let spike = classify_terminal_outcome(
            false,
            None,
            None,
            "done",
            None,
            &[],
            1_500,
            false,
            false,
        );
        assert_eq!(spike, TerminalCompletionOutcome::StillRunning);
    }

    #[test]
    fn classifies_verified_evidence_tiers_accurately() {
        assert_eq!(
            classify_terminal_outcome(false, None, None, "done", None, &[], 30_000, true, true),
            TerminalCompletionOutcome::VerifiedComplete {
                evidence: "gh_and_md",
                allow_immediate_ack: true,
                warning: None,
            }
        );
        assert_eq!(
            classify_terminal_outcome(false, None, None, "done", None, &[], 30_000, false, true),
            TerminalCompletionOutcome::VerifiedComplete {
                evidence: "gh_only",
                allow_immediate_ack: true,
                warning: None,
            }
        );
        assert!(matches!(
            classify_terminal_outcome(false, None, None, "done", None, &[], 30_000, true, false),
            TerminalCompletionOutcome::CommentMissing {
                has_local_report: true,
                ..
            }
        ));

        // Nonzero exit with local MD only must also be CommentMissing (never VerifiedComplete)
        assert!(matches!(
            classify_terminal_outcome(true, Some(1), None, "error", None, &[], 30_000, true, false),
            TerminalCompletionOutcome::CommentMissing {
                has_local_report: true,
                ..
            }
        ));

        let partial =
            classify_terminal_outcome(true, Some(1), None, "error", None, &[], 30_000, false, true);
        assert!(matches!(
            partial,
            TerminalCompletionOutcome::VerifiedComplete {
                evidence: "gh_only",
                allow_immediate_ack: false,
                warning: Some(_),
            }
        ));
    }

    #[test]
    fn detects_pending_draft_review_for_reviewer_only() {
        let reviews = vec![
            GhRestReview {
                id: 10,
                user: Some(GhRestUser {
                    login: "Bob".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "PENDING".into(),
                body: Some("draft".into()),
                commit_id: Some("sha_v1".into()),
                submitted_at: None,
            },
            GhRestReview {
                id: 11,
                user: Some(GhRestUser {
                    login: "charlie".into(),
                    name: None,
                    avatar_url: None,
                }),
                state: "COMMENTED".into(),
                body: None,
                commit_id: Some("sha_v1".into()),
                submitted_at: Some("2026-12-02T10:02:00Z".into()),
            },
        ];
        assert!(has_pending_draft_review(&reviews, "bob"));
        assert!(!has_pending_draft_review(&reviews, "charlie"));
    }

    #[test]
    fn matches_github_review_and_issue_comment_evidence_by_timestamp() {
        let base_ms = parse_rfc3339_ms("2026-12-02T10:00:00Z").unwrap();
        let reviews = vec![GhRestReview {
            id: 1,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            state: "COMMENTED".into(),
            body: None,
            commit_id: Some("sha_v1".into()),
            submitted_at: Some("2026-12-02T10:02:00Z".into()),
        }];
        assert!(has_gh_review_evidence(&reviews, "bob", "sha_v1", base_ms));
        assert!(!has_gh_review_evidence(
            &reviews,
            "bob",
            "sha_v1",
            base_ms + 10 * 60_000
        ));

        let comments = vec![GhRestIssueComment {
            id: 2,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            body: None,
            created_at: "2026-12-02T10:03:00Z".into(),
            updated_at: "2026-12-02T10:03:00Z".into(),
        }];
        assert!(has_gh_issue_comment_evidence(&comments, "bob", base_ms));
        assert!(!has_gh_issue_comment_evidence(
            &comments,
            "bob",
            base_ms + 10 * 60_000
        ));

        // Edited old comment (created 10m BEFORE job, updated 2m AFTER job) must NOT match!
        let edited_old = vec![GhRestIssueComment {
            id: 3,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            body: Some("Old comment edited".into()),
            created_at: "2026-12-02T09:50:00Z".into(),
            updated_at: "2026-12-02T10:02:00Z".into(),
        }];
        assert!(!has_gh_issue_comment_evidence(&edited_old, "bob", base_ms));

        // Comment created 20s before `since_ms` matches within the 30s clock-skew margin
        let skewed_new = vec![GhRestIssueComment {
            id: 4,
            user: Some(GhRestUser {
                login: "bob".into(),
                name: None,
                avatar_url: None,
            }),
            body: Some("Fresh comment with 20s skew".into()),
            created_at: "2026-12-02T09:59:40Z".into(),
            updated_at: "2026-12-02T09:59:40Z".into(),
        }];
        assert!(has_gh_issue_comment_evidence(&skewed_new, "bob", base_ms));
    }
}
