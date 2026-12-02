use super::*;
use uuid::Uuid;

fn sample_pr(created_at_ms: Option<i64>) -> AuthorPrDetails {
    AuthorPrDetails {
        pr_number: 412,
        pr_url: "https://github.corp.local/team/jjdr/pull/412".to_string(),
        pr_title: "Add GitHub ETag auto-review".to_string(),
        state: "OPEN".to_string(),
        is_draft: false,
        created_at_ms,
        base_branch: "main".to_string(),
        head_branch: "feat/etag".to_string(),
        head_sha: "abc1234deadbeef".to_string(),
        author_id: "alice".to_string(),
        already_requested_reviewers: vec![],
    }
}

#[test]
fn track_b_gate_accepts_recent_open_non_draft_own_pr_and_blocks_false_positives() {
    let now = 1_700_000_000_000i64;
    assert!(
        evaluate_track_b_candidate(
            &sample_pr(Some(now - 3 * 60 * 1000)),
            Some("Alice"),
            now,
            false,
            false
        )
        .eligible
    );
    assert_eq!(
        evaluate_track_b_candidate(
            &sample_pr(Some(now - 60_000)),
            Some("bob"),
            now,
            false,
            false
        )
        .skip_reason
        .as_deref(),
        Some("not_author")
    );
    assert_eq!(
        evaluate_track_b_candidate(
            &sample_pr(Some(now - 16 * 60 * 1000)),
            Some("alice"),
            now,
            false,
            false
        )
        .skip_reason
        .as_deref(),
        Some("older_than_15m")
    );
    let mut draft = sample_pr(Some(now - 60_000));
    draft.is_draft = true;
    assert!(!evaluate_track_b_candidate(&draft, Some("alice"), now, false, false).eligible);
    assert!(evaluate_track_b_candidate(&draft, Some("alice"), now, false, true).eligible);
}

#[test]
fn normalize_reviewers_dedupes_excludes_self_and_caps() {
    let picked = normalize_selected_reviewers(
        &[
            "  @Alice ".to_string(),
            "Bob".to_string(),
            "bob".to_string(),
            "charlie".to_string(),
            "dave".to_string(),
        ],
        Some("alice"),
        2,
    );
    assert_eq!(picked, vec!["bob".to_string(), "charlie".to_string()]);
}

#[test]
fn prompted_pr_store_persists_and_enforces_cap() {
    let dir = std::env::temp_dir().join(format!("jjdr_prompted_pr_{}", Uuid::new_v4()));
    {
        let mut store = PromptedPrStore::load(&dir);
        for i in 0..(PROMPTED_PR_MAX_ENTRIES + 5) {
            store.mark(make_prompted_pr_key(
                "https://github.corp.local/team/jjdr.git",
                i as u64,
                "deadbeef",
            ));
        }
        assert_eq!(store.len(), PROMPTED_PR_MAX_ENTRIES);
    }
    let reloaded = PromptedPrStore::load(&dir);
    assert_eq!(reloaded.len(), PROMPTED_PR_MAX_ENTRIES);
    let _ = std::fs::remove_dir_all(&dir);
}
