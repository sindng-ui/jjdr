use std::collections::HashMap;

use crate::herdr::protocol::strip_ansi;
use crate::herdr::types::{Status, Terminal};

/// Minimum cooldown (ms) after a user sends Enter/input to a Codex terminal before
/// screen-scraping can re-assert a `blocked` overlay (prevents bouncing on stale frames).
const CODEX_USER_INPUT_SUPPRESS_MS: u64 = 3_000;

#[derive(Debug, Clone)]
pub struct CodexScreenAnalysis {
    pub status: Status,
    pub summary: String,
}

fn is_codex_command_token(raw: &str) -> bool {
    let trimmed = raw.trim().trim_matches(|c| c == '"' || c == '\'');
    if trimmed.is_empty() {
        return false;
    }
    let norm = trimmed.replace('\\', "/").to_ascii_lowercase();
    if norm.contains("@openai/codex") || norm.contains("/openai/codex/") {
        return true;
    }
    let base = norm.rsplit('/').next().unwrap_or("");
    matches!(
        base,
        "codex"
            | "codex.exe"
            | "codex.cmd"
            | "codex.bat"
            | "codex.ps1"
            | "codex.js"
            | "codex.mjs"
            | "codex.cjs"
    )
}

/// True when the terminal is running OpenAI Codex CLI.
/// Intentionally does not match `title` or `cwd` so non-Codex CLIs working inside a
/// repo/branch named `*codex*` are never misclassified.
pub fn is_codex_terminal(t: &Terminal) -> bool {
    if let Some(agent) = t.labels.get("jjdr.agent") {
        if agent.to_ascii_lowercase().contains("codex") {
            return true;
        }
    }
    if let Some(app) = t.status.as_ref().and_then(|s| s.app.as_deref()) {
        if app.to_ascii_lowercase().contains("codex") {
            return true;
        }
    }
    if let Some(fg) = t.foreground.as_ref() {
        if fg.name.to_ascii_lowercase().contains("codex") {
            return true;
        }
        if fg.argv.iter().take(4).any(|a| is_codex_command_token(a)) {
            return true;
        }
    }
    if let Some(first) = t.argv.first() {
        if first.to_ascii_lowercase().contains("codex") {
            return true;
        }
    }
    if t.argv.iter().skip(1).take(3).any(|a| is_codex_command_token(a)) {
        return true;
    }
    false
}

fn is_codex_idle_composer_line(orig: &str) -> bool {
    let trimmed = orig.trim();
    if trimmed.is_empty() {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    low.starts_with("› ") && (low.contains("ask codex") || low.contains("write tests") || low.contains("explain this"))
        || low.contains("? for shortcuts")
        || low.contains("context left")
}

/// Layer-2 screen parser for OpenAI Codex CLI interactive approval & `request_user_input` prompts.
/// Returns `Some(CodexScreenAnalysis)` only when an active interactive prompt is visible near the
/// bottom of the screen and not superseded by an idle composer below it.
pub fn analyze_codex_screen(raw_text: &str) -> Option<CodexScreenAnalysis> {
    let clean = strip_ansi(raw_text);
    analyze_codex_screen_clean(&clean)
}

/// Zero-strip variant used when caller has already stripped ANSI escape sequences once.
pub fn analyze_codex_screen_clean(clean: &str) -> Option<CodexScreenAnalysis> {
    let non_empty: Vec<&str> = clean
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if non_empty.is_empty() {
        return None;
    }

    let tail_start = non_empty.len().saturating_sub(24);
    let tail = &non_empty[tail_start..];
    let tail_lower: Vec<String> = tail.iter().map(|l| l.to_ascii_lowercase()).collect();

    let last_idle_idx = tail
        .iter()
        .enumerate()
        .rev()
        .find(|(_, l)| is_codex_idle_composer_line(l))
        .map(|(i, _)| i);

    let has_trust_or_permission_context = tail_lower.iter().any(|l| {
        l.contains("trust")
            || l.contains("permission")
            || l.contains("approve")
            || l.contains("sandbox")
            || l.contains("do you want to")
            || l.contains("would you like to")
    });
    let has_interactive_menu_cue = tail_lower.iter().any(|l| {
        l.contains("› ")
            || l.contains("> ")
            || l.contains("1.")
            || l.contains("esc to cancel")
            || l.contains("enter to confirm")
    });

    let is_approval_line = |l: &str| -> bool {
        l.contains("would you like to run")
            || l.contains("would you like to make the following edits")
            || l.contains("do you want to make this edit")
            || l.contains("would you like to apply")
            || l.contains("approve this edit")
            || l.contains("allow command")
            || l.contains("yes, proceed")
            || l.contains("yes, allow")
            || (l.contains("yes, continue")
                && has_trust_or_permission_context
                && has_interactive_menu_cue)
            || l.contains("approve once")
            || l.contains("approve and don't ask again")
            || l.contains("do you trust the contents of this directory")
            || l.contains("apply patch?")
            || l.contains("press enter to confirm")
    };

    let is_question_line = |l: &str| -> bool {
        l.contains("question 1/")
            || l.contains("question 2/")
            || l.contains("question 3/")
            || l.contains("question 4/")
            || l.contains("enter to submit")
            || l.contains("type your answer")
            || l.contains("select an option")
            || l.contains("implement this plan?")
            || l.contains("resume paused goal?")
    };

    let last_approval_idx = tail_lower
        .iter()
        .enumerate()
        .rev()
        .find(|(_, l)| is_approval_line(l))
        .map(|(i, _)| i);

    if let Some(idx) = last_approval_idx {
        if last_idle_idx.map(|idle| idle > idx).unwrap_or(false) {
            return None;
        }
        let msg: String = tail[idx].chars().take(120).collect();
        return Some(CodexScreenAnalysis {
            status: Status {
                state: "blocked".to_string(),
                app: Some("codex".to_string()),
                kind: Some("permission".to_string()),
                msg: Some(msg.clone()),
                progress: None,
                title: None,
            },
            summary: msg,
        });
    }

    let last_question_idx = tail_lower
        .iter()
        .enumerate()
        .rev()
        .find(|(_, l)| is_question_line(l))
        .map(|(i, _)| i);

    if let Some(idx) = last_question_idx {
        if last_idle_idx.map(|idle| idle > idx).unwrap_or(false) {
            return None;
        }
        let has_interactive_cue = tail_lower.iter().any(|l| {
            l.contains("enter to submit")
                || l.contains("esc to cancel")
                || l.contains("› 1.")
                || l.contains("> 1.")
                || l.contains("type your answer")
        });
        if !has_interactive_cue {
            return None;
        }
        let msg: String = tail
            .iter()
            .find(|l| {
                let low = l.to_ascii_lowercase();
                low.contains("question ")
                    || low.contains("implement this plan?")
                    || low.contains("resume paused goal?")
                    || low.contains("select an option")
                    || low.contains("type your answer")
            })
            .copied()
            .unwrap_or("Codex is waiting for your input")
            .chars()
            .take(120)
            .collect();
        return Some(CodexScreenAnalysis {
            status: Status {
                state: "blocked".to_string(),
                app: Some("codex".to_string()),
                kind: Some("question".to_string()),
                msg: Some(msg.clone()),
                progress: None,
                title: None,
            },
            summary: msg,
        });
    }

    // OpenAI server-side cybersecurity filter ("Daybreak"):
    // Codex finishes the turn and returns to the idle composer right below the notice.
    let is_daybreak_line = |l: &str| -> bool {
        l.contains("apply for daybreak")
            || (l.contains("cybersecurity requests")
                && (l.contains("extra care") || l.contains("authorized security")))
    };

    if let Some(idx) = tail_lower
        .iter()
        .enumerate()
        .rev()
        .find(|(_, l)| is_daybreak_line(l))
        .map(|(i, _)| i)
    {
        // Only treat as active when nothing except the notice continuation, idle composer,
        // or short TUI chrome/hints appears below the Daybreak line.
        let superseded = tail[idx + 1..].iter().any(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || is_codex_idle_composer_line(trimmed) {
                return false;
            }
            let low = trimmed.to_ascii_lowercase();
            let is_notice_tail = low.contains("daybreak")
                || low.contains("broader access")
                || low.contains("cybersecurity")
                || low.contains("authorized security")
                || low.starts_with("http://")
                || low.starts_with("https://")
                || low.contains("gpt-")
                || low.contains("esc to")
                || low.contains("ctrl+")
                || low.chars().all(|c| !c.is_alphanumeric());
            !is_notice_tail
        });
        if !superseded {
            let msg = "Codex cybersecurity filter (Daybreak) — continue prompt needed".to_string();
            return Some(CodexScreenAnalysis {
                status: Status {
                    state: "blocked".to_string(),
                    app: Some("codex".to_string()),
                    kind: Some("codex_daybreak".to_string()),
                    msg: Some(msg.clone()),
                    progress: None,
                    title: None,
                },
                summary: msg,
            });
        }
    }

    None
}

/// Lightweight in-memory overlay map for Codex Layer-2 screen-detected `blocked` prompts.
#[derive(Debug, Default)]
pub struct CodexScreenState {
    overrides: HashMap<String, (Status, u64)>,
    suppress_until_ms: HashMap<String, u64>,
}

impl CodexScreenState {
    pub fn is_suppressed(&self, addr: &str, now_ms: u64) -> bool {
        self.suppress_until_ms
            .get(addr)
            .map(|&until| now_ms < until)
            .unwrap_or(false)
    }

    pub fn has_override(&self, addr: &str) -> bool {
        self.overrides.contains_key(addr)
    }

    pub fn apply_screen(&mut self, addr: &str, raw_text: &str, now_ms: u64) -> bool {
        if self.is_suppressed(addr, now_ms) {
            return false;
        }
        let analysis = analyze_codex_screen(raw_text);
        self.apply_analysis(addr, analysis, now_ms)
    }

    pub fn apply_analysis(
        &mut self,
        addr: &str,
        analysis: Option<CodexScreenAnalysis>,
        now_ms: u64,
    ) -> bool {
        if self.is_suppressed(addr, now_ms) {
            return false;
        }
        match analysis {
            Some(analysis) => {
                let changed = self
                    .overrides
                    .get(addr)
                    .map(|(prev, _)| {
                        prev.state != analysis.status.state
                            || prev.kind != analysis.status.kind
                            || prev.msg != analysis.status.msg
                    })
                    .unwrap_or(true);
                if changed {
                    self.overrides
                        .insert(addr.to_string(), (analysis.status, now_ms));
                }
                changed
            }
            None => self.overrides.remove(addr).is_some(),
        }
    }

    pub fn clear_on_user_input(&mut self, addr: &str, now_ms: u64) -> bool {
        if self.suppress_until_ms.len() > 200 {
            self.suppress_until_ms.retain(|_, &mut until| until > now_ms);
        }
        self.suppress_until_ms
            .insert(addr.to_string(), now_ms + CODEX_USER_INPUT_SUPPRESS_MS);
        self.overrides.remove(addr).is_some()
    }

    pub fn remove_terminal(&mut self, addr: &str) {
        self.overrides.remove(addr);
        self.suppress_until_ms.remove(addr);
    }

    pub fn retain_addresses(&mut self, keep: &std::collections::HashSet<String>) {
        self.overrides.retain(|addr, _| keep.contains(addr));
        self.suppress_until_ms.retain(|addr, _| keep.contains(addr));
    }

    pub fn overlay_terminal(&self, term: &mut Terminal) {
        let Some((ov_status, ov_ms)) = self.overrides.get(&term.address) else {
            return;
        };
        // Never clobber an explicit native `blocked` or `error` status from OSC 7501
        if let Some(st) = term.status.as_ref() {
            if matches!(st.state.as_str(), "blocked" | "error") {
                return;
            }
        }
        term.status = Some(ov_status.clone());
        term.status_ms = Some(*ov_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_codex_approval_prompt() {
        let screen = "Working on task...\nWould you like to run the following command?\n  git push origin main\n› 1. Yes, proceed (y)\n  2. No, cancel (esc)";
        let res = analyze_codex_screen(screen).expect("should detect approval");
        assert_eq!(res.status.state, "blocked");
        assert_eq!(res.status.kind.as_deref(), Some("permission"));
    }

    #[test]
    fn detects_codex_question_prompt() {
        let screen = "Question 1/2: Which database driver should we use?\n› 1. SQLite\n  2. PostgreSQL\nEnter to submit · Esc to cancel";
        let res = analyze_codex_screen(screen).expect("should detect question");
        assert_eq!(res.status.state, "blocked");
        assert_eq!(res.status.kind.as_deref(), Some("question"));
    }

    #[test]
    fn ignores_stale_scrollback_above_idle_composer() {
        let screen = "Would you like to run the following command?\nYes, proceed (y)\nDone!\n› Ask Codex anything\n? for shortcuts · 92% context left";
        assert!(analyze_codex_screen(screen).is_none());
    }

    #[test]
    fn detects_codex_daybreak_cybersecurity_block_above_idle_composer() {
        let screen = "Working on patch...\nThis content can't be shown\nWe take extra care with some cybersecurity requests. If you're doing authorized security work, apply for Daybreak to get broader access.\n› Ask Codex anything\n? for shortcuts · 88% context left";
        let res = analyze_codex_screen(screen).expect("should detect daybreak block");
        assert_eq!(res.status.state, "blocked");
        assert_eq!(res.status.kind.as_deref(), Some("codex_daybreak"));
    }

    #[test]
    fn ignores_stale_codex_daybreak_when_newer_response_follows() {
        let screen = "This content can't be shown\nWe take extra care with some cybersecurity requests. Apply for Daybreak to get broader access.\n› Please continue with the unit test fix.\nSure, I updated src/main.rs and all tests pass.\n› Ask Codex anything";
        assert!(analyze_codex_screen(screen).is_none());
    }

    #[test]
    fn retain_addresses_and_suppress_pruning_keep_maps_bounded() {
        let mut st = CodexScreenState::default();
        for i in 0..220u64 {
            st.clear_on_user_input(&format!("t{}", i), 1_000 + i);
        }
        // Trigger pruning once past 200 with newer timestamps
        st.clear_on_user_input("live", 50_000);
        assert!(st.suppress_until_ms.len() <= 2);

        let keep: std::collections::HashSet<String> = ["live".to_string()].into_iter().collect();
        st.retain_addresses(&keep);
        assert!(st.suppress_until_ms.contains_key("live"));
    }

    #[test]
    fn detects_codex_file_edit_and_trust_approval_prompts() {
        let edit_screen = "Proposed patch to src/app.rs\nDo you want to make this edit?\n› 1. Yes, allow\n  2. No, cancel (esc)";
        let res = analyze_codex_screen(edit_screen).expect("should detect edit approval");
        assert_eq!(res.status.state, "blocked");
        assert_eq!(res.status.kind.as_deref(), Some("permission"));

        let trust_screen = "Trust this directory?\n› 1. Yes, continue\n  2. No, exit";
        let trust_res = analyze_codex_screen(trust_screen).expect("should detect trust prompt");
        assert_eq!(trust_res.status.state, "blocked");
        assert_eq!(trust_res.status.kind.as_deref(), Some("permission"));
    }

    #[test]
    fn ignores_yes_continue_in_normal_chat_or_above_idle_composer() {
        let normal_chat = "User: Yes, continue with the refactor please.\nWorking on tests...";
        assert!(analyze_codex_screen(normal_chat).is_none());

        let prose_with_edit_and_dir =
            "I will edit src/main.rs in this directory.\nYes, continue implementing the helper.";
        assert!(analyze_codex_screen(prose_with_edit_and_dir).is_none());

        let stale_trust = "Trust this directory?\n› 1. Yes, continue\n› Ask Codex anything\n? for shortcuts";
        assert!(analyze_codex_screen(stale_trust).is_none());
    }

    #[test]
    fn detects_wrapper_launched_codex_without_false_positive_on_folder_or_title() {
        use crate::herdr::types::Foreground;

        let wrapped_node = Terminal {
            address: "t1".into(),
            argv: vec!["pwsh.exe".into()],
            foreground: Some(Foreground {
                pid: 42,
                name: "node.exe".into(),
                argv: vec![
                    "node.exe".into(),
                    "C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js".into(),
                ],
                cwd: "C:\\repo".into(),
            }),
            ..Default::default()
        };
        assert!(is_codex_terminal(&wrapped_node));

        let wrapped_cmd = Terminal {
            address: "t2".into(),
            argv: vec!["cmd.exe".into(), "/c".into(), "codex.cmd".into()],
            ..Default::default()
        };
        assert!(is_codex_terminal(&wrapped_cmd));

        let claude_in_codex_repo = Terminal {
            address: "t3".into(),
            argv: vec!["claude".into()],
            cwd: "C:\\repos\\fix-codex-submit".into(),
            title: "Fix codex submit bug | fix-codex-submit".into(),
            foreground: Some(Foreground {
                pid: 99,
                name: "claude.exe".into(),
                argv: vec!["claude.exe".into(), "--permission-mode".into(), "auto".into()],
                cwd: "C:\\repos\\fix-codex-submit".into(),
            }),
            ..Default::default()
        };
        assert!(!is_codex_terminal(&claude_in_codex_repo));
    }
}
