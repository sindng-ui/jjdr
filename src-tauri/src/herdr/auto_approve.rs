use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::sleep_guard::SystemSleepGuard;
use super::types::Terminal;

pub const AUTO_APPROVE_COOLDOWN_MS: u64 = 2_500;
pub const AUTO_APPROVE_RETRY_DELAY_MS: u64 = 5_000;
pub const AUTO_APPROVE_MAX_ATTEMPTS_PER_STAMP: u8 = 2;
pub const CODEX_DAYBREAK_COOLDOWN_MS: u64 = 6_000;
pub const CODEX_DAYBREAK_MAX_ATTEMPTS: u8 = 2;
pub const CODEX_DAYBREAK_RESET_WINDOW_MS: u64 = 10 * 60 * 1_000;
pub const MAX_AUTO_APPROVE_RECORDS: usize = 200;
pub const AUTO_APPROVE_STATUS_EVENT: &str = "jjdr:auto-approve-status";
pub const AUTO_APPROVE_PERSIST_FILENAME: &str = "auto_approve.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutoApproveStatus {
    pub enabled: bool,
    pub approved_count: u64,
    #[serde(default)]
    pub keep_awake: bool,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub codex_daybreak_auto_continue: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct PersistedAutoApprove {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub codex_daybreak_auto_continue: bool,
}

pub fn load_persisted_auto_approve_config(local_dir: &Path) -> PersistedAutoApprove {
    let path = local_dir.join(AUTO_APPROVE_PERSIST_FILENAME);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return PersistedAutoApprove::default();
    };
    serde_json::from_str::<PersistedAutoApprove>(&text).unwrap_or_default()
}

pub fn save_persisted_auto_approve_config(
    local_dir: &Path,
    cfg: PersistedAutoApprove,
) -> Result<(), String> {
    std::fs::create_dir_all(local_dir).map_err(|e| format!("Failed to create config dir: {}", e))?;
    let path = local_dir.join(AUTO_APPROVE_PERSIST_FILENAME);
    let tmp = local_dir.join(format!("{}.tmp", AUTO_APPROVE_PERSIST_FILENAME));
    let payload = serde_json::to_string_pretty(&cfg)
        .map_err(|e| format!("Failed to serialize auto_approve state: {}", e))?;
    std::fs::write(&tmp, payload)
        .map_err(|e| format!("Failed to write auto_approve temp file: {}", e))?;
    if std::fs::rename(&tmp, &path).is_err() {
        std::fs::copy(&tmp, &path)
            .map_err(|e| format!("Failed to persist auto_approve file: {}", e))?;
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(())
}

pub fn load_persisted_auto_approve_enabled(local_dir: &Path) -> bool {
    load_persisted_auto_approve_config(local_dir).enabled
}

pub fn save_persisted_auto_approve_enabled(local_dir: &Path, enabled: bool) -> Result<(), String> {
    let mut cfg = load_persisted_auto_approve_config(local_dir);
    cfg.enabled = enabled;
    save_persisted_auto_approve_config(local_dir, cfg)
}

/// Returns true strictly when a live terminal is blocked by Codex CLI's
/// OpenAI server-side cybersecurity filter ("Daybreak").
pub fn is_terminal_codex_daybreak_blocked(t: &Terminal) -> bool {
    if t.state != "live" {
        return false;
    }
    let Some(ref st) = t.status else {
        return false;
    };
    if !st.state.trim().eq_ignore_ascii_case("blocked") {
        return false;
    }
    st.kind
        .as_deref()
        .map(|k| k.trim().eq_ignore_ascii_case("codex_daybreak"))
        .unwrap_or(false)
}

/// Returns true strictly when a live terminal is blocked waiting for a
/// permission/approval/confirm prompt (identical to the Radar "승인" button).
/// Questions, auth prompts, errors, and non-live terminals are never matched.
pub fn is_terminal_permission_approval_pending(t: &Terminal) -> bool {
    if t.state != "live" {
        return false;
    }
    let Some(ref st) = t.status else {
        return false;
    };
    if !st.state.trim().eq_ignore_ascii_case("blocked") {
        return false;
    }
    let kind = st.kind.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    matches!(kind.as_str(), "permission" | "approval" | "confirm")
}

pub fn build_approval_stamp(t: &Terminal) -> String {
    let msg = t
        .status
        .as_ref()
        .and_then(|s| s.msg.as_deref())
        .unwrap_or("")
        .trim();
    format!("{}:{}:{}", t.turn, t.status_ms.unwrap_or(0), msg)
}

#[derive(Debug, Clone)]
struct ApprovalRecord {
    stamp: String,
    last_ms: u64,
    attempts: u8,
}

#[derive(Debug, Clone)]
struct DaybreakRecord {
    last_ms: u64,
    attempts: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoApproveAction {
    PermissionApprove,
    CodexDaybreakContinue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoApproveTarget {
    pub addr: String,
    pub stamp: String,
    pub action: AutoApproveAction,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AutoApproveDueBatch {
    pub targets: Vec<AutoApproveTarget>,
    pub next_wakeup_ms: Option<u64>,
}

/// Background auto-approve controller ("퇴근 자동승인 모드").
/// Persists ON/OFF state to `%APPDATA%/jjdr/auto_approve.json` when toggled by user.
pub struct AutoApproveState {
    enabled: AtomicBool,
    codex_daybreak_auto_continue: AtomicBool,
    approved_count: AtomicU64,
    revision: AtomicU64,
    records: Mutex<HashMap<String, ApprovalRecord>>,
    daybreak_records: Mutex<HashMap<String, DaybreakRecord>>,
    sleep_guard: SystemSleepGuard,
}

impl Default for AutoApproveState {
    fn default() -> Self {
        Self::new()
    }
}

impl AutoApproveState {
    pub fn new() -> Self {
        Self {
            enabled: AtomicBool::new(false),
            codex_daybreak_auto_continue: AtomicBool::new(false),
            approved_count: AtomicU64::new(0),
            revision: AtomicU64::new(0),
            records: Mutex::new(HashMap::new()),
            daybreak_records: Mutex::new(HashMap::new()),
            sleep_guard: SystemSleepGuard::new(),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn is_codex_daybreak_auto_continue_enabled(&self) -> bool {
        self.codex_daybreak_auto_continue.load(Ordering::Relaxed)
    }

    pub fn is_any_automation_enabled(&self) -> bool {
        self.is_enabled() || self.is_codex_daybreak_auto_continue_enabled()
    }

    pub fn status(&self) -> AutoApproveStatus {
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: self.revision.load(Ordering::Relaxed),
            codex_daybreak_auto_continue: self.codex_daybreak_auto_continue.load(Ordering::Relaxed),
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> AutoApproveStatus {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.sleep_guard.set_prevent_sleep(enabled);
        if enabled {
            self.approved_count.store(0, Ordering::Relaxed);
        }
        let rev = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut guard) = self.records.lock() {
            guard.clear();
        }
        AutoApproveStatus {
            enabled,
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: rev,
            codex_daybreak_auto_continue: self.codex_daybreak_auto_continue.load(Ordering::Relaxed),
        }
    }

    pub fn set_codex_daybreak_auto_continue(&self, enabled: bool) -> AutoApproveStatus {
        self.codex_daybreak_auto_continue
            .store(enabled, Ordering::Relaxed);
        let rev = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut guard) = self.daybreak_records.lock() {
            guard.clear();
        }
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: rev,
            codex_daybreak_auto_continue: enabled,
        }
    }

    /// Releases sleep-prevention guard and disables in-memory matching on app shutdown
    /// without altering the persisted ON/OFF preference on disk.
    pub fn release_on_exit(&self) {
        self.enabled.store(false, Ordering::Relaxed);
        self.codex_daybreak_auto_continue
            .store(false, Ordering::Relaxed);
        self.sleep_guard.set_prevent_sleep(false);
    }

    /// Atomically collects due targets and optionally computes the earliest
    /// `next_wakeup_ms` needed to retry cooldown-deferred or single-retry targets.
    pub fn collect_due_batch(
        &self,
        terminals: &HashMap<String, Terminal>,
        now_ms: u64,
    ) -> AutoApproveDueBatch {
        let perm_on = self.is_enabled();
        let daybreak_on = self.is_codex_daybreak_auto_continue_enabled();
        if !perm_on && !daybreak_on {
            return AutoApproveDueBatch::default();
        }

        let mut due = Vec::new();
        let mut next_wakeup_ms: Option<u64> = None;
        let mut record_wakeup = |delay_ms: u64| {
            let clamped = delay_ms.max(100);
            next_wakeup_ms = Some(match next_wakeup_ms {
                Some(cur) => cur.min(clamped),
                None => clamped,
            });
        };

        if perm_on {
            let mut guard = self.records.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|addr, rec| {
                let still_pending = terminals
                    .get(addr)
                    .map(is_terminal_permission_approval_pending)
                    .unwrap_or(false);
                if still_pending {
                    true
                } else {
                    now_ms.saturating_sub(rec.last_ms) < AUTO_APPROVE_COOLDOWN_MS
                }
            });

            for (addr, term) in terminals {
                if !is_terminal_permission_approval_pending(term) {
                    continue;
                }
                let stamp = build_approval_stamp(term);
                if let Some(prev) = guard.get_mut(addr) {
                    let elapsed = now_ms.saturating_sub(prev.last_ms);
                    if prev.stamp == stamp {
                        if prev.attempts < AUTO_APPROVE_MAX_ATTEMPTS_PER_STAMP {
                            if elapsed >= AUTO_APPROVE_RETRY_DELAY_MS {
                                prev.attempts = prev.attempts.saturating_add(1);
                                prev.last_ms = now_ms;
                                due.push(AutoApproveTarget {
                                    addr: addr.clone(),
                                    stamp,
                                    action: AutoApproveAction::PermissionApprove,
                                });
                            } else {
                                record_wakeup(AUTO_APPROVE_RETRY_DELAY_MS - elapsed + 50);
                            }
                        }
                        continue;
                    }
                    if elapsed < AUTO_APPROVE_COOLDOWN_MS {
                        record_wakeup(AUTO_APPROVE_COOLDOWN_MS - elapsed + 50);
                        continue;
                    }
                }
                guard.insert(
                    addr.clone(),
                    ApprovalRecord {
                        stamp: stamp.clone(),
                        last_ms: now_ms,
                        attempts: 1,
                    },
                );
                due.push(AutoApproveTarget {
                    addr: addr.clone(),
                    stamp,
                    action: AutoApproveAction::PermissionApprove,
                });
            }

            if guard.len() > MAX_AUTO_APPROVE_RECORDS {
                let mut order: Vec<(u64, String)> =
                    guard.iter().map(|(k, rec)| (rec.last_ms, k.clone())).collect();
                order.sort_by_key(|(ts, _)| *ts);
                let drop_count = guard.len() - MAX_AUTO_APPROVE_RECORDS / 2;
                for (_, k) in order.into_iter().take(drop_count) {
                    guard.remove(&k);
                }
            }
        }

        if daybreak_on {
            let mut db_guard = self
                .daybreak_records
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            // Drop records for removed terminals or sessions that worked cleanly past the reset window.
            db_guard.retain(|addr, rec| {
                let Some(term) = terminals.get(addr) else {
                    return false;
                };
                if term.state != "live" {
                    return false;
                }
                if is_terminal_codex_daybreak_blocked(term) {
                    true
                } else {
                    now_ms.saturating_sub(rec.last_ms) < CODEX_DAYBREAK_RESET_WINDOW_MS
                }
            });

            for (addr, term) in terminals {
                if !is_terminal_codex_daybreak_blocked(term) {
                    continue;
                }
                let stamp = build_approval_stamp(term);
                if let Some(prev) = db_guard.get_mut(addr) {
                    if prev.attempts >= CODEX_DAYBREAK_MAX_ATTEMPTS {
                        continue;
                    }
                    let elapsed = now_ms.saturating_sub(prev.last_ms);
                    if elapsed < CODEX_DAYBREAK_COOLDOWN_MS {
                        record_wakeup(CODEX_DAYBREAK_COOLDOWN_MS - elapsed + 50);
                        continue;
                    }
                    prev.attempts = prev.attempts.saturating_add(1);
                    prev.last_ms = now_ms;
                    due.push(AutoApproveTarget {
                        addr: addr.clone(),
                        stamp,
                        action: AutoApproveAction::CodexDaybreakContinue,
                    });
                } else {
                    db_guard.insert(
                        addr.clone(),
                        DaybreakRecord {
                            last_ms: now_ms,
                            attempts: 1,
                        },
                    );
                    due.push(AutoApproveTarget {
                        addr: addr.clone(),
                        stamp,
                        action: AutoApproveAction::CodexDaybreakContinue,
                    });
                }
            }

            if db_guard.len() > MAX_AUTO_APPROVE_RECORDS {
                let mut order: Vec<(u64, String)> = db_guard
                    .iter()
                    .map(|(k, rec)| (rec.last_ms, k.clone()))
                    .collect();
                order.sort_by_key(|(ts, _)| *ts);
                let drop_count = db_guard.len() - MAX_AUTO_APPROVE_RECORDS / 2;
                for (_, k) in order.into_iter().take(drop_count) {
                    db_guard.remove(&k);
                }
            }
        }

        AutoApproveDueBatch {
            targets: due,
            next_wakeup_ms,
        }
    }

    pub fn collect_due_addresses(
        &self,
        terminals: &HashMap<String, Terminal>,
        now_ms: u64,
    ) -> Vec<(String, String)> {
        self.collect_due_batch(terminals, now_ms)
            .targets
            .into_iter()
            .map(|t| (t.addr, t.stamp))
            .collect()
    }

    pub fn rollback_failed_attempt(&self, addr: &str, stamp: &str, action: AutoApproveAction) {
        match action {
            AutoApproveAction::PermissionApprove => {
                if let Ok(mut guard) = self.records.lock() {
                    if let Some(rec) = guard.get_mut(addr) {
                        if rec.stamp == stamp {
                            if rec.attempts <= 1 {
                                guard.remove(addr);
                            } else {
                                rec.attempts -= 1;
                            }
                        }
                    }
                }
            }
            AutoApproveAction::CodexDaybreakContinue => {
                if let Ok(mut guard) = self.daybreak_records.lock() {
                    if let Some(rec) = guard.get_mut(addr) {
                        if rec.attempts <= 1 {
                            guard.remove(addr);
                        } else {
                            rec.attempts -= 1;
                        }
                    }
                }
            }
        }
    }

    pub fn record_success(&self) -> AutoApproveStatus {
        let next_count = self.approved_count.fetch_add(1, Ordering::Relaxed) + 1;
        let rev = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: next_count,
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: rev,
            codex_daybreak_auto_continue: self.codex_daybreak_auto_continue.load(Ordering::Relaxed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::herdr::types::Status;

    fn mk_term(addr: &str, state: &str, status_state: Option<&str>, kind: Option<&str>, turn: u64, status_ms: Option<u64>, msg: Option<&str>) -> Terminal {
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
        // Single safety retry after 5s elapses, then permanently blocked for the same stamp
        assert_eq!(mgr.collect_due_addresses(&map, 20_000).len(), 1);
        assert!(mgr.collect_due_addresses(&map, 26_000).is_empty());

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
        assert!(mgr.collect_due_addresses(&map, 21_000).is_empty());

        // After cooldown elapses -> new permission prompt approved
        let second = mgr.collect_due_addresses(&map, 23_000);
        assert_eq!(second.len(), 1);

        // Transition to working then back to blocked after cooldown -> approved again
        map.insert(
            "t1".to_string(),
            mk_term("t1", "live", Some("working"), None, 3, Some(25_000), None),
        );
        assert!(mgr.collect_due_addresses(&map, 26_000).is_empty());
        map.insert(
            "t1".to_string(),
            mk_term(
                "t1",
                "live",
                Some("blocked"),
                Some("permission"),
                3,
                Some(26_500),
                Some("Allow test?"),
            ),
        );
        let third = mgr.collect_due_addresses(&map, 26_600);
        assert_eq!(third.len(), 1);
    }

    #[test]
    fn enforces_record_cap_and_resets_count_on_reenable() {
        let mgr = AutoApproveState::new();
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

        save_persisted_auto_approve_enabled(&dir, true).expect("save true");
        assert!(load_persisted_auto_approve_enabled(&dir));

        save_persisted_auto_approve_enabled(&dir, false).expect("save false");
        assert!(!load_persisted_auto_approve_enabled(&dir));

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
        let s3 = mgr.set_enabled(false);
        assert_eq!(s3.revision, 3);
        let s4 = mgr.set_enabled(true);
        assert_eq!(s4.revision, 4);
        mgr.release_on_exit();
        assert!(!mgr.is_enabled());
        assert!(!mgr.status().keep_awake);
    }

    #[test]
    fn retries_same_stamp_once_after_retry_delay_and_reports_cooldown_wakeup() {
        let mgr = AutoApproveState::new();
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

        // After 5s retry delay -> retries once (attempt 2)
        let b3 = mgr.collect_due_batch(&map, 15_500);
        assert_eq!(b3.targets.len(), 1);

        // Attempt 3 with identical stamp is blocked permanently (no infinite loop)
        let b4 = mgr.collect_due_batch(&map, 25_000);
        assert!(b4.targets.is_empty());
        assert_eq!(b4.next_wakeup_ms, None);

        // New stamp during 2.5s cooldown schedules cooldown wakeup, then fires
        map.insert(
            "t1".to_string(),
            mk_term(
                "t1",
                "live",
                Some("blocked"),
                Some("permission"),
                1,
                Some(16_000),
                Some("Allow write?"),
            ),
        );
        let b5 = mgr.collect_due_batch(&map, 16_200);
        assert!(b5.targets.is_empty());
        assert!(b5.next_wakeup_ms.is_some());
        let b6 = mgr.collect_due_batch(&map, 18_500);
        assert_eq!(b6.targets.len(), 1);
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
}
