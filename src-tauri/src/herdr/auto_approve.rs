use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use super::sleep_guard::SystemSleepGuard;
use super::types::Terminal;

pub const AUTO_APPROVE_COOLDOWN_MS: u64 = 2_500;
pub const AUTO_APPROVE_RETRY_DELAY_MS: u64 = 5_000;
pub const AUTO_APPROVE_MAX_ATTEMPTS_PER_STAMP: u8 = 3;
pub const CODEX_DAYBREAK_COOLDOWN_MS: u64 = 6_000;
pub const CODEX_DAYBREAK_MAX_ATTEMPTS: u8 = 2;
pub const CODEX_DAYBREAK_RESET_WINDOW_MS: u64 = 10 * 60 * 1_000;
pub const MAX_AUTO_APPROVE_RECORDS: usize = 200;
pub const AUTO_APPROVE_STATUS_EVENT: &str = "jjdr:auto-approve-status";
pub const AUTO_APPROVE_PERSIST_FILENAME: &str = "auto_approve.json";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AutoApproveScope {
    #[default]
    AutoReviewOnly,
    All,
}

impl AutoApproveScope {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::All,
            _ => Self::AutoReviewOnly,
        }
    }

    pub fn to_u8(self) -> u8 {
        match self {
            Self::AutoReviewOnly => 0,
            Self::All => 1,
        }
    }
}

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
    #[serde(default)]
    pub scope: AutoApproveScope,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct PersistedAutoApprove {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub codex_daybreak_auto_continue: bool,
    #[serde(default)]
    pub scope: AutoApproveScope,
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

/// Returns true when a terminal belongs to an automated PR review session
/// (matched by `jjdr.role=auto_review`, non-empty `jjdr.request_id`, or ephemeral
/// `*-rev-pr<digits>-<alnum>` worktree path so reboot-restored sessions still match).
pub fn is_auto_review_terminal(t: &Terminal) -> bool {
    if t.labels.get("jjdr.role").map(|v| v.as_str()) == Some("auto_review") {
        return true;
    }
    if t.labels
        .get("jjdr.request_id")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
    {
        return true;
    }
    if let Some(wt) = t.labels.get("jjdr.worktree") {
        if crate::git::pr_worktree::is_auto_review_worktree_dir(wt) {
            return true;
        }
    }
    crate::git::pr_worktree::is_auto_review_worktree_dir(&t.cwd)
}

/// Scope-aware permission approval check used by the auto-approve supervisor.
pub fn is_terminal_permission_approval_pending_for_scope(
    t: &Terminal,
    scope: AutoApproveScope,
) -> bool {
    if !is_terminal_permission_approval_pending(t) {
        return false;
    }
    match scope {
        AutoApproveScope::All => true,
        AutoApproveScope::AutoReviewOnly => is_auto_review_terminal(t),
    }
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
    exhausted_reported: bool,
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
    pub exhausted_addrs: Vec<String>,
}

/// Background auto-approve controller ("퇴근 자동승인 모드").
/// Persists ON/OFF state to `%APPDATA%/jjdr/auto_approve.json` when toggled by user.
pub struct AutoApproveState {
    enabled: AtomicBool,
    review_keep_awake: AtomicBool,
    codex_daybreak_auto_continue: AtomicBool,
    scope: AtomicU8,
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
            review_keep_awake: AtomicBool::new(false),
            codex_daybreak_auto_continue: AtomicBool::new(false),
            scope: AtomicU8::new(AutoApproveScope::AutoReviewOnly.to_u8()),
            approved_count: AtomicU64::new(0),
            revision: AtomicU64::new(0),
            records: Mutex::new(HashMap::new()),
            daybreak_records: Mutex::new(HashMap::new()),
            sleep_guard: SystemSleepGuard::new(),
        }
    }

    fn sync_sleep_guard(&self) {
        let should_keep_awake = self.enabled.load(Ordering::Relaxed)
            || self.review_keep_awake.load(Ordering::Relaxed);
        self.sleep_guard.set_prevent_sleep(should_keep_awake);
    }

    /// Keep the PC awake while active auto-review workers are running even if Auto-Approve is OFF.
    pub fn set_review_keep_awake(&self, active: bool) {
        let prev = self.review_keep_awake.swap(active, Ordering::AcqRel);
        if prev != active {
            self.sync_sleep_guard();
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

    pub fn scope(&self) -> AutoApproveScope {
        AutoApproveScope::from_u8(self.scope.load(Ordering::Relaxed))
    }

    pub fn status(&self) -> AutoApproveStatus {
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: self.revision.load(Ordering::Relaxed),
            codex_daybreak_auto_continue: self.codex_daybreak_auto_continue.load(Ordering::Relaxed),
            scope: self.scope(),
        }
    }

    pub fn set_scope(&self, scope: AutoApproveScope) -> AutoApproveStatus {
        self.scope.store(scope.to_u8(), Ordering::SeqCst);
        let rev = self.revision.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut guard) = self.records.lock() {
            guard.clear();
        }
        AutoApproveStatus {
            enabled: self.enabled.load(Ordering::Relaxed),
            approved_count: self.approved_count.load(Ordering::Relaxed),
            keep_awake: self.sleep_guard.is_preventing_sleep(),
            revision: rev,
            codex_daybreak_auto_continue: self.codex_daybreak_auto_continue.load(Ordering::Relaxed),
            scope,
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> AutoApproveStatus {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.sync_sleep_guard();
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
            scope: self.scope(),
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
            scope: self.scope(),
        }
    }

    /// Releases sleep-prevention guard and disables in-memory matching on app shutdown
    /// without altering the persisted ON/OFF preference on disk.
    pub fn release_on_exit(&self) {
        self.enabled.store(false, Ordering::Relaxed);
        self.review_keep_awake.store(false, Ordering::Relaxed);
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
        let mut exhausted_addrs = Vec::new();
        let mut next_wakeup_ms: Option<u64> = None;
        let mut record_wakeup = |delay_ms: u64| {
            let clamped = delay_ms.max(100);
            next_wakeup_ms = Some(match next_wakeup_ms {
                Some(cur) => cur.min(clamped),
                None => clamped,
            });
        };

        if perm_on {
            let scope = self.scope();
            let mut guard = self.records.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|addr, rec| {
                let still_pending = terminals
                    .get(addr)
                    .map(|t| is_terminal_permission_approval_pending_for_scope(t, scope))
                    .unwrap_or(false);
                if still_pending {
                    true
                } else {
                    now_ms.saturating_sub(rec.last_ms) < AUTO_APPROVE_COOLDOWN_MS
                }
            });

            for (addr, term) in terminals {
                if !is_terminal_permission_approval_pending_for_scope(term, scope) {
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
                        } else if !prev.exhausted_reported {
                            prev.exhausted_reported = true;
                            exhausted_addrs.push(addr.clone());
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
                        exhausted_reported: false,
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
            exhausted_addrs,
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
            scope: self.scope(),
        }
    }
}

#[cfg(test)]
#[path = "auto_approve_tests.rs"]
mod tests;
