use std::path::Path;

use crate::store::team_settings::ReviewModelTier;
use crate::team::jobs::AutoReviewJob;

pub const JJDR_REVIEW_META_MARKER: &str = "<!-- jjdr:review-meta -->";
pub const JJDR_REVIEW_SHA_PREFIX: &str = "<!-- jjdr:review-sha ";
pub const JJDR_REVIEW_SHA_SUFFIX: &str = " -->";
pub const JJDR_REVIEW_TIER_PREFIX: &str = "<!-- jjdr:review-tier ";
pub const JJDR_REVIEW_TIER_SUFFIX: &str = " -->";

/// Extract the hidden `<!-- jjdr:review-sha <sha> -->` marker embedded in a jjdr review comment.
pub fn extract_reviewed_sha_from_comment(body: &str) -> Option<String> {
    let start = body.rfind(JJDR_REVIEW_SHA_PREFIX)?;
    let after = &body[start + JJDR_REVIEW_SHA_PREFIX.len()..];
    let end = after.find(JJDR_REVIEW_SHA_SUFFIX)?;
    let sha = after[..end].trim().to_ascii_lowercase();
    if sha.is_empty() {
        None
    } else {
        Some(sha)
    }
}

/// Extract the hidden `<!-- jjdr:review-tier <high|medium|low> -->` marker embedded in a jjdr review comment.
pub fn extract_reviewed_tier_from_comment(body: &str) -> Option<ReviewModelTier> {
    let start = body.rfind(JJDR_REVIEW_TIER_PREFIX)?;
    let after = &body[start + JJDR_REVIEW_TIER_PREFIX.len()..];
    let end = after.find(JJDR_REVIEW_TIER_SUFFIX)?;
    match after[..end].trim().to_ascii_lowercase().as_str() {
        "high" => Some(ReviewModelTier::High),
        "medium" => Some(ReviewModelTier::Medium),
        "low" => Some(ReviewModelTier::Low),
        _ => None,
    }
}

pub fn format_review_duration_ko(duration_ms: i64) -> String {
    let total_secs = (duration_ms.max(1_000) + 500) / 1_000;
    let hours = total_secs / 3_600;
    let mins = (total_secs % 3_600) / 60;
    let secs = total_secs % 60;

    if hours > 0 {
        if mins == 0 && secs == 0 {
            format!("{}시간", hours)
        } else if secs == 0 {
            format!("{}시간 {}분", hours, mins)
        } else {
            format!("{}시간 {}분 {}초", hours, mins, secs)
        }
    } else if mins > 0 {
        if secs == 0 {
            format!("{}분", mins)
        } else {
            format!("{}분 {}초", mins, secs)
        }
    } else {
        format!("{}초", total_secs.max(1))
    }
}

pub fn build_review_duration_footer(job: &AutoReviewJob, duration_ms: i64) -> String {
    let duration_label = format_review_duration_ko(duration_ms);
    let model_detail = if job.model.trim().is_empty() {
        job.agent_id.clone()
    } else {
        format!("{} / {}", job.agent_id, job.model.trim())
    };
    let tier_label = if job.fallback_used {
        format!("{} → 하급 Fallback", job.requested_tier.label_ko())
    } else {
        job.actual_tier.label_ko().to_string()
    };
    let round = job.review_round.max(1);
    let clean_sha = job.head_sha.trim().to_ascii_lowercase();
    let tier_tag = format!(
        "{}{}{}",
        JJDR_REVIEW_TIER_PREFIX,
        job.requested_tier.as_str(),
        JJDR_REVIEW_TIER_SUFFIX
    );

    if clean_sha.is_empty() {
        format!(
            "---\n<sub>⏱️ **jjdr 자동 리뷰 소요시간**: `{}` · 모델: `{}` (`{}`) · Round #{}</sub>\n{}\n{}",
            duration_label, tier_label, model_detail, round, JJDR_REVIEW_META_MARKER, tier_tag
        )
    } else {
        format!(
            "---\n<sub>⏱️ **jjdr 자동 리뷰 소요시간**: `{}` · 모델: `{}` (`{}`) · Round #{}</sub>\n{}\n{}{}{}\n{}",
            duration_label,
            tier_label,
            model_detail,
            round,
            JJDR_REVIEW_META_MARKER,
            JJDR_REVIEW_SHA_PREFIX,
            clean_sha,
            JJDR_REVIEW_SHA_SUFFIX,
            tier_tag
        )
    }
}

/// Appends the metadata footer idempotently; returns `None` if already present.
pub fn append_review_meta_footer(existing_body: &str, footer: &str) -> Option<String> {
    if existing_body.contains(JJDR_REVIEW_META_MARKER) {
        return None;
    }
    let trimmed = existing_body.trim_end();
    if trimmed.is_empty() {
        let without_hr = footer.strip_prefix("---\n").unwrap_or(footer);
        Some(without_hr.to_string())
    } else {
        Some(format!("{}\n\n{}", trimmed, footer))
    }
}

pub fn append_footer_to_local_report_file(report_path: Option<&str>, footer: &str) {
    let Some(raw_path) = report_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let path = Path::new(raw_path);
    if !path.is_file() {
        return;
    }
    let Ok(existing) = std::fs::read_to_string(path) else {
        return;
    };
    let Some(updated) = append_review_meta_footer(&existing, footer) else {
        return;
    };
    let _ = std::fs::write(path, updated);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::team_settings::ReviewModelTier;
    use crate::team::jobs::AutoReviewJobPhase;

    fn sample_job(fallback_used: bool) -> AutoReviewJob {
        AutoReviewJob {
            request_id: "req-1".into(),
            repo_url: "github.com/org/repo".into(),
            project_id: "p1".into(),
            project_name: "jjdr".into(),
            repo_path: "C:/repo".into(),
            fetch_remote: None,
            pr_number: 42,
            pr_url: "https://github.com/org/repo/pull/42".into(),
            pr_title: "feat: review duration".into(),
            base_branch: "main".into(),
            head_branch: "feat/x".into(),
            head_sha: "abc1234".into(),
            author_id: "alice".into(),
            worktree_path: None,
            report_path: None,
            terminal_address: None,
            agent_id: "claude".into(),
            model: "sonnet-4".into(),
            phase: AutoReviewJobPhase::ReadyForAck,
            fallback_used,
            resume_attempts: 0,
            last_error: None,
            created_ms: 1_000,
            updated_ms: 136_000,
            is_rereview: false,
            review_round: 2,
            previous_reviewed_sha: None,
            requested_at_ms: 1_000,
            review_verified: Some(true),
            completion_evidence: Some("gh_and_md".into()),
            requested_tier: ReviewModelTier::High,
            actual_tier: if fallback_used {
                ReviewModelTier::Low
            } else {
                ReviewModelTier::High
            },
            review_started_ms: Some(1_000),
            review_duration_ms: Some(135_000),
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
    fn formats_korean_duration_across_units() {
        assert_eq!(format_review_duration_ko(300), "1초");
        assert_eq!(format_review_duration_ko(42_000), "42초");
        assert_eq!(format_review_duration_ko(120_000), "2분");
        assert_eq!(format_review_duration_ko(135_000), "2분 15초");
        assert_eq!(format_review_duration_ko(3_790_000), "1시간 3분 10초");
    }

    #[test]
    fn builds_footer_and_appends_idempotently() {
        let footer = build_review_duration_footer(&sample_job(true), 135_000);
        assert!(footer.contains("2분 15초"));
        assert!(footer.contains("고급 → 하급 Fallback"));
        assert!(footer.contains("claude / sonnet-4"));
        assert!(footer.contains("Round #2"));
        assert!(footer.contains(JJDR_REVIEW_META_MARKER));
        assert_eq!(
            extract_reviewed_sha_from_comment(&footer).as_deref(),
            Some("abc1234")
        );
        assert_eq!(
            extract_reviewed_tier_from_comment(&footer),
            Some(ReviewModelTier::High)
        );
        assert_eq!(extract_reviewed_sha_from_comment("plain comment"), None);
        assert_eq!(extract_reviewed_tier_from_comment("plain comment"), None);

        let once = append_review_meta_footer("LGTM!\n", &footer).unwrap();
        assert!(once.starts_with("LGTM!\n\n---"));
        assert!(append_review_meta_footer(&once, &footer).is_none());

        let empty = append_review_meta_footer("   ", &footer).unwrap();
        assert!(!empty.starts_with("---"));
    }
}
