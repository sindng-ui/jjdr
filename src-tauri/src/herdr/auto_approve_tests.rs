use super::*;
use crate::herdr::types::Status;

fn mk_term(
    addr: &str,
    state: &str,
    status_state: Option<&str>,
    kind: Option<&str>,
    turn: u64,
    status_ms: Option<u64>,
    msg: Option<&str>,
) -> Terminal {
    Terminal {
        address: addr.to_string(),
        name: Some(addr.to_string()),
        labels: HashMap::new(),
        argv: vec!["claude".to_string()],
        cwd: "C:/repo".to_string(),
        state: state.to_string(),
        created_ms: 1_000,
        finished_ms: None,
        exit_code: None,
        signal: None,
        screen: String::new(),
        cols: 80,
        rows: 24,
        status: status_state.map(|s| Status {
            state: s.to_string(),
            app: Some("claude".to_string()),
            kind: kind.map(|k| k.to_string()),
            msg: msg.map(|m| m.to_string()),
            progress: None,
            title: None,
        }),
        status_ms,
        turn,
        title: String::new(),
        template: None,
        keep: true,
        pid: None,
        parent: None,
        reason: None,
        foreground: None,
    }
}

#[test]
fn matches_only_live_permission_approval_confirm_blocked() {
    assert!(is_terminal_permission_approval_pending(&mk_term(
        "t1",
        "live",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        Some("Run bash?")
    )));
    assert!(is_terminal_permission_approval_pending(&mk_term(
        "t2",
        "live",
        Some("blocked"),
        Some("approval"),
        1,
        Some(100),
        None
    )));
    assert!(is_terminal_permission_approval_pending(&mk_term(
        "t3",
        "live",
        Some("blocked"),
        Some("confirm"),
        1,
        Some(100),
        None
    )));

    // Non-permission kinds or non-live/non-blocked states must never match
    assert!(!is_terminal_permission_approval_pending(&mk_term(
        "q1",
        "live",
        Some("blocked"),
        Some("question"),
        1,
        Some(100),
        None
    )));
    assert!(!is_terminal_permission_approval_pending(&mk_term(
        "a1",
        "live",
        Some("blocked"),
        Some("auth"),
        1,
        Some(100),
        None
    )));
    assert!(!is_terminal_permission_approval_pending(&mk_term(
        "e1",
        "live",
        Some("error"),
        Some("permission"),
        1,
        Some(100),
        None
    )));
    assert!(!is_terminal_permission_approval_pending(&mk_term(
        "w1",
        "live",
        Some("working"),
        Some("permission"),
        1,
        Some(100),
        None
    )));
    assert!(!is_terminal_permission_approval_pending(&mk_term(
        "f1",
        "finished",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        None
    )));
}

#[test]
fn deduplicates_same_stamp_respects_cooldown_and_reapproves_after_working() {
    let mgr = AutoApproveState::new();
    assert!(!mgr.is_enabled());
    mgr.set_scope(AutoApproveScope::All);

    let mut map = HashMap::new();
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            2,
            Some(5_000),
            Some("Allow write?"),
        ),
    );
    // Disabled by default -> returns nothing
    assert!(mgr.collect_due_addresses(&map, 10_000).is_empty());

    // Turn on -> immediately collects pending target
    mgr.set_enabled(true);
    let first = mgr.collect_due_addresses(&map, 10_000);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].0, "t1");

    // Same stamp within 5s retry delay -> blocked
    assert!(mgr.collect_due_addresses(&map, 10_050).is_empty());
    assert!(mgr.collect_due_addresses(&map, 14_500).is_empty());
    // Safety retries after 5s elapses (up to 3 total attempts), then permanently blocked for the same stamp
    assert_eq!(mgr.collect_due_addresses(&map, 20_000).len(), 1);
    assert_eq!(mgr.collect_due_addresses(&map, 26_000).len(), 1);
    assert!(mgr.collect_due_addresses(&map, 32_000).is_empty());

    // New stamp within 2.5s cooldown -> blocked by cooldown
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            2,
            Some(6_000),
            Some("Allow bash?"),
        ),
    );
    assert!(mgr.collect_due_addresses(&map, 27_000).is_empty());

    // After cooldown elapses -> new permission prompt approved
    let second = mgr.collect_due_addresses(&map, 29_000);
    assert_eq!(second.len(), 1);

    // Transition to working then back to blocked after cooldown -> approved again
    map.insert(
        "t1".to_string(),
        mk_term("t1", "live", Some("working"), None, 3, Some(31_000), None),
    );
    assert!(mgr.collect_due_addresses(&map, 32_000).is_empty());
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            3,
            Some(32_500),
            Some("Allow test?"),
        ),
    );
    let third = mgr.collect_due_addresses(&map, 32_600);
    assert_eq!(third.len(), 1);
}

#[test]
fn enforces_record_cap_and_resets_count_on_reenable() {
    let mgr = AutoApproveState::new();
    mgr.set_scope(AutoApproveScope::All);
    mgr.set_enabled(true);
    let mut map = HashMap::new();
    for i in 0..240 {
        let addr = format!("t{}", i);
        map.insert(
            addr.clone(),
            mk_term(
                &addr,
                "live",
                Some("blocked"),
                Some("permission"),
                1,
                Some(100),
                None,
            ),
        );
    }
    let due = mgr.collect_due_addresses(&map, 50_000);
    assert_eq!(due.len(), 240);
    let st = mgr.record_success();
    assert_eq!(st.approved_count, 1);

    let guard = mgr.records.lock().unwrap();
    assert!(guard.len() <= MAX_AUTO_APPROVE_RECORDS);
    drop(guard);

    let reset = mgr.set_enabled(true);
    assert!(reset.enabled);
    assert!(reset.keep_awake);
    assert_eq!(reset.approved_count, 0);

    let disabled = mgr.set_enabled(false);
    assert!(!disabled.enabled);
    assert!(!disabled.keep_awake);
}

#[test]
fn persists_and_loads_enabled_state_safely() {
    let dir = std::env::temp_dir().join(format!(
        "jjdr-auto-approve-test-{}",
        uuid::Uuid::new_v4()
    ));
    assert!(!load_persisted_auto_approve_enabled(&dir));
    assert_eq!(
        load_persisted_auto_approve_config(&dir).scope,
        AutoApproveScope::AutoReviewOnly
    );

    save_persisted_auto_approve_enabled(&dir, true).expect("save true");
    assert!(load_persisted_auto_approve_enabled(&dir));

    save_persisted_auto_approve_enabled(&dir, false).expect("save false");
    assert!(!load_persisted_auto_approve_enabled(&dir));

    // Legacy JSON without `scope` field defaults to `AutoReviewOnly`
    std::fs::write(
        dir.join(AUTO_APPROVE_PERSIST_FILENAME),
        r#"{"enabled": true, "codex_daybreak_auto_continue": false}"#,
    )
    .unwrap();
    let legacy = load_persisted_auto_approve_config(&dir);
    assert!(legacy.enabled);
    assert_eq!(legacy.scope, AutoApproveScope::AutoReviewOnly);

    // Round-trip persistence of `All` scope
    save_persisted_auto_approve_config(
        &dir,
        PersistedAutoApprove {
            enabled: true,
            codex_daybreak_auto_continue: false,
            scope: AutoApproveScope::All,
        },
    )
    .expect("save all scope");
    let loaded = load_persisted_auto_approve_config(&dir);
    assert!(loaded.enabled);
    assert_eq!(loaded.scope, AutoApproveScope::All);

    std::fs::write(dir.join(AUTO_APPROVE_PERSIST_FILENAME), "{corrupt").unwrap();
    assert!(!load_persisted_auto_approve_enabled(&dir));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn revision_increases_monotonically_and_release_preserves_zero_disk_mutation() {
    let mgr = AutoApproveState::new();
    assert_eq!(mgr.status().revision, 0);
    let s1 = mgr.set_enabled(true);
    assert_eq!(s1.revision, 1);
    let s2 = mgr.record_success();
    assert_eq!(s2.revision, 2);
    let s3 = mgr.set_scope(AutoApproveScope::All);
    assert_eq!(s3.revision, 3);
    assert_eq!(s3.scope, AutoApproveScope::All);
    let s4 = mgr.set_enabled(false);
    assert_eq!(s4.revision, 4);
    let s5 = mgr.set_enabled(true);
    assert_eq!(s5.revision, 5);
    mgr.release_on_exit();
    assert!(!mgr.is_enabled());
    assert!(!mgr.status().keep_awake);
}

#[test]
fn retries_same_stamp_once_after_retry_delay_and_reports_cooldown_wakeup() {
    let mgr = AutoApproveState::new();
    mgr.set_scope(AutoApproveScope::All);
    mgr.set_enabled(true);

    let mut map = HashMap::new();
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            1,
            Some(100),
            Some("Security Warning"),
        ),
    );

    let b1 = mgr.collect_due_batch(&map, 10_000);
    assert_eq!(b1.targets.len(), 1);
    assert_eq!(b1.next_wakeup_ms, None);

    // Before 5s retry delay -> skipped, but schedules wakeup
    let b2 = mgr.collect_due_batch(&map, 12_000);
    assert!(b2.targets.is_empty());
    assert!(b2.next_wakeup_ms.is_some());

    // After 5s retry delay -> retries (attempt 2, then attempt 3)
    let b3 = mgr.collect_due_batch(&map, 15_500);
    assert_eq!(b3.targets.len(), 1);
    let b4 = mgr.collect_due_batch(&map, 21_000);
    assert_eq!(b4.targets.len(), 1);

    // Attempt 4 with identical stamp is blocked permanently (no infinite loop)
    let b5 = mgr.collect_due_batch(&map, 27_000);
    assert!(b5.targets.is_empty());
    assert_eq!(b5.next_wakeup_ms, None);

    // New stamp during 2.5s cooldown schedules cooldown wakeup, then fires
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            1,
            Some(21_500),
            Some("Allow write?"),
        ),
    );
    let b6 = mgr.collect_due_batch(&map, 22_000);
    assert!(b6.targets.is_empty());
    assert!(b6.next_wakeup_ms.is_some());
    let b7 = mgr.collect_due_batch(&map, 24_500);
    assert_eq!(b7.targets.len(), 1);
}

#[test]
fn scope_defaults_to_auto_review_only_and_filters_dev_worktrees() {
    let mgr = AutoApproveState::new();
    assert_eq!(mgr.scope(), AutoApproveScope::AutoReviewOnly);
    assert_eq!(mgr.status().scope, AutoApproveScope::AutoReviewOnly);
    mgr.set_enabled(true);

    let mut dev = mk_term(
        "dev1",
        "live",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        Some("Run cargo test?"),
    );
    dev.cwd = "C:/projects/jjdr-wt-feat-login".to_string();

    let mut rev_by_role = mk_term(
        "rev1",
        "live",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        Some("Run git diff?"),
    );
    rev_by_role
        .labels
        .insert("jjdr.role".to_string(), "auto_review".to_string());

    let mut rev_by_req = mk_term(
        "rev2",
        "live",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        None,
    );
    rev_by_req
        .labels
        .insert("jjdr.request_id".to_string(), "pr-42".to_string());

    let mut rev_by_path = mk_term(
        "rev3",
        "live",
        Some("blocked"),
        Some("permission"),
        1,
        Some(100),
        None,
    );
    rev_by_path.cwd = "C:/projects/jjdr-rev-pr42-ab12cd".to_string();

    assert!(!is_auto_review_terminal(&dev));
    assert!(is_auto_review_terminal(&rev_by_role));
    assert!(is_auto_review_terminal(&rev_by_req));
    assert!(is_auto_review_terminal(&rev_by_path));

    let mut map = HashMap::new();
    map.insert("dev1".to_string(), dev);
    map.insert("rev1".to_string(), rev_by_role);
    map.insert("rev2".to_string(), rev_by_req);
    map.insert("rev3".to_string(), rev_by_path);

    // Under default AutoReviewOnly scope, only the 3 auto-review terminals are collected
    let due_review = mgr.collect_due_addresses(&map, 10_000);
    let mut addrs: Vec<String> = due_review.into_iter().map(|(a, _)| a).collect();
    addrs.sort();
    assert_eq!(addrs, vec!["rev1", "rev2", "rev3"]);

    // Switching to All scope clears records and includes dev1 too
    let st = mgr.set_scope(AutoApproveScope::All);
    assert_eq!(st.scope, AutoApproveScope::All);
    let due_all = mgr.collect_due_addresses(&map, 10_500);
    let mut all_addrs: Vec<String> = due_all.into_iter().map(|(a, _)| a).collect();
    all_addrs.sort();
    assert_eq!(all_addrs, vec!["dev1", "rev1", "rev2", "rev3"]);
}

#[test]
fn codex_daybreak_auto_continue_caps_at_two_attempts_per_session() {
    let mgr = AutoApproveState::new();
    let mut map = HashMap::new();
    map.insert(
        "codex1".to_string(),
        mk_term(
            "codex1",
            "live",
            Some("blocked"),
            Some("codex_daybreak"),
            1,
            Some(100),
            Some("Codex cybersecurity filter (Daybreak)"),
        ),
    );

    // Disabled by default even when normal auto-approve is ON
    mgr.set_enabled(true);
    assert!(mgr.collect_due_batch(&map, 10_000).targets.is_empty());

    // Enable dedicated toggle -> attempt 1
    mgr.set_codex_daybreak_auto_continue(true);
    let b1 = mgr.collect_due_batch(&map, 10_000);
    assert_eq!(b1.targets.len(), 1);
    assert_eq!(b1.targets[0].action, AutoApproveAction::CodexDaybreakContinue);

    // Within 6s cooldown -> deferred with wakeup
    let b2 = mgr.collect_due_batch(&map, 12_000);
    assert!(b2.targets.is_empty());
    assert!(b2.next_wakeup_ms.is_some());

    // After cooldown with new turn/stamp -> attempt 2
    map.insert(
        "codex1".to_string(),
        mk_term(
            "codex1",
            "live",
            Some("blocked"),
            Some("codex_daybreak"),
            2,
            Some(17_000),
            Some("Codex cybersecurity filter (Daybreak)"),
        ),
    );
    let b3 = mgr.collect_due_batch(&map, 17_000);
    assert_eq!(b3.targets.len(), 1);

    // Attempt 3 is permanently blocked for this session (2-attempt cap)
    map.insert(
        "codex1".to_string(),
        mk_term(
            "codex1",
            "live",
            Some("blocked"),
            Some("codex_daybreak"),
            3,
            Some(25_000),
            Some("Codex cybersecurity filter (Daybreak)"),
        ),
    );
    let b4 = mgr.collect_due_batch(&map, 25_000);
    assert!(b4.targets.is_empty());
    assert_eq!(b4.next_wakeup_ms, None);
}

#[test]
fn review_keep_awake_coordinates_sleep_guard_independently_of_auto_approve_toggle() {
    let mgr = AutoApproveState::new();
    assert!(!mgr.status().keep_awake);

    // Active auto-review keeps PC awake even while auto-approve toggle is OFF
    mgr.set_review_keep_awake(true);
    assert!(mgr.status().keep_awake);

    // Turning auto-approve ON then OFF still preserves keep_awake while review runs
    mgr.set_enabled(true);
    assert!(mgr.status().keep_awake);
    mgr.set_enabled(false);
    assert!(mgr.status().keep_awake);

    // Finishing all reviews releases sleep guard
    mgr.set_review_keep_awake(false);
    assert!(!mgr.status().keep_awake);

    // Exit always clears both
    mgr.set_review_keep_awake(true);
    mgr.release_on_exit();
    assert!(!mgr.status().keep_awake);
}

#[test]
fn reports_exhausted_addr_exactly_once_after_max_attempts_on_same_stamp() {
    let mgr = AutoApproveState::new();
    mgr.set_scope(AutoApproveScope::All);
    mgr.set_enabled(true);

    let mut map = HashMap::new();
    map.insert(
        "t1".to_string(),
        mk_term(
            "t1",
            "live",
            Some("blocked"),
            Some("permission"),
            1,
            Some(100),
            Some("Allow?"),
        ),
    );

    assert_eq!(mgr.collect_due_batch(&map, 10_000).targets.len(), 1);
    assert_eq!(mgr.collect_due_batch(&map, 16_000).targets.len(), 1);
    assert_eq!(mgr.collect_due_batch(&map, 22_000).targets.len(), 1);

    // 4th check reports exhausted_addrs exactly once
    let b4 = mgr.collect_due_batch(&map, 28_000);
    assert!(b4.targets.is_empty());
    assert_eq!(b4.exhausted_addrs, vec!["t1".to_string()]);

    // 5th check does NOT spam exhausted_addrs again for the same stamp
    let b5 = mgr.collect_due_batch(&map, 34_000);
    assert!(b5.targets.is_empty());
    assert!(b5.exhausted_addrs.is_empty());
}
