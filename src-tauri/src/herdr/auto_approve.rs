use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::sleep_guard::SystemSleepGuard;
use super::types::Terminal;

pub const AUTO_APPROVE_COOLDOWN_MS: u64 = 2_500;
pub const MAX_AUTO_APPROVE_RECORDS: usize = 200;
pub const AUTO_APPROVE_STATUS_EVENT: &str = "jjdr:auto-approve-status";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutoApproveStatus {
    pub enabled: bool,
    pub approved_count: u64,
    #[serde(default)]
    pub keep_awake: bool,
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

/// Background auto-approve controller ("퇴근 자동승인 모드").
/// Defaults to `false` on every app start for safety.
pub struct AutoApproveState {
    enabled: AtomicBool,
    approved_count: AtomicU64,
    records: Mutex<HashMap<String, (String, u64)>>,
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
            approved_count: AtomicU64::new(0),
            records: Mutex::new(HashMap::new()),
            sleep_guard: SystemSleepGuard::new(),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn status(&self) -> AutoApproveStatus {
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> AutoApproveStatus {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.sleep_guard.set_prevent_sleep(enabled);
        if enabled {
            self.approved_count.store(0, Ordering::Relaxed);
        }
        if let Ok(mut guard) = self.records.lock() {
            guard.clear();
        }
        self.status()
    }

    /// Atomically collects and reserves due `(address, stamp)` targets to auto-approve.
    /// Prevents duplicate Enter bursts via stamp deduplication and a 2.5s per-address cooldown.
    pub fn collect_due_addresses(
        &self,
        terminals: &HashMap<String, Terminal>,
        now_ms: u64,
    ) -> Vec<(String, String)> {
        if !self.is_enabled() {
            return Vec::new();
        }

        let mut guard = self.records.lock().unwrap_or_else(|e| e.into_inner());

        // Clear stamps for terminals that left permission-blocked state once cooldown elapsed,
        // so subsequent genuine permission requests in the same session are approved promptly.
        guard.retain(|addr, (_stamp, last_ms)| {
            let still_pending = terminals
                .get(addr)
                .map(is_terminal_permission_approval_pending)
                .unwrap_or(false);
            if still_pending {
                true
            } else {
                now_ms.saturating_sub(*last_ms) < AUTO_APPROVE_COOLDOWN_MS
            }
        });

        let mut due = Vec::new();
        for (addr, term) in terminals {
            if !is_terminal_permission_approval_pending(term) {
                continue;
            }
            let stamp = build_approval_stamp(term);
            if let Some((prev_stamp, last_ms)) = guard.get(addr) {
                if *prev_stamp == stamp || now_ms.saturating_sub(*last_ms) < AUTO_APPROVE_COOLDOWN_MS
                {
                    continue;
                }
            }
            guard.insert(addr.clone(), (stamp.clone(), now_ms));
            due.push((addr.clone(), stamp));
        }

        if guard.len() > MAX_AUTO_APPROVE_RECORDS {
            let mut order: Vec<(u64, String)> =
                guard.iter().map(|(k, (_, ts))| (*ts, k.clone())).collect();
            order.sort_by_key(|(ts, _)| *ts);
            let drop_count = guard.len() - MAX_AUTO_APPROVE_RECORDS / 2;
            for (_, k) in order.into_iter().take(drop_count) {
                guard.remove(&k);
            }
        }

        due
    }

    pub fn rollback_failed_attempt(&self, addr: &str, stamp: &str) {
        if let Ok(mut guard) = self.records.lock() {
            if guard
                .get(addr)
                .map(|(s, _)| s == stamp)
                .unwrap_or(false)
            {
                guard.remove(addr);
            }
        }
    }

    pub fn record_success(&self) -> AutoApproveStatus {
        let next_count = self.approved_count.fetch_add(1, Ordering::Relaxed) + 1;
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: next_count,
            keep_awake: self.sleep_guard.is_preventing_sleep(),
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

        // Same stamp on next tick -> blocked
        assert!(mgr.collect_due_addresses(&map, 10_050).is_empty());
        assert!(mgr.collect_due_addresses(&map, 20_000).is_empty());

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
        assert!(mgr.collect_due_addresses(&map, 11_000).is_empty());

        // After cooldown elapses -> new permission prompt approved
        let second = mgr.collect_due_addresses(&map, 13_000);
        assert_eq!(second.len(), 1);

        // Transition to working then back to blocked after cooldown -> approved again
        map.insert(
            "t1".to_string(),
            mk_term("t1", "live", Some("working"), None, 3, Some(15_000), None),
        );
        assert!(mgr.collect_due_addresses(&map, 16_000).is_empty());
        map.insert(
            "t1".to_string(),
            mk_term(
                "t1",
                "live",
                Some("blocked"),
                Some("permission"),
                3,
                Some(16_500),
                Some("Allow test?"),
            ),
        );
        let third = mgr.collect_due_addresses(&map, 16_600);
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
}
