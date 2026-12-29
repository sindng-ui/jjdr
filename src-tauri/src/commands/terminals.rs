use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::git::worktree::normalize_path;
use crate::herdr::auto_approve::{AutoApproveStatus, AUTO_APPROVE_STATUS_EVENT};
use crate::herdr::client::HerdrClient;
use crate::herdr::naming::{is_recoverable_name_error, sanitize_herdr_name};
use crate::herdr::types::Terminal;
use crate::AppState;

pub use super::attach::AttachManager;

pub const MAX_SHELLS_PER_WORKTREE: usize = 2;
/// Extended RPC timeout for `terminal.run` during worktree creation & AI CLI launch so
/// slow Defender/HDD cold-starts do not prematurely fail with the default 20s RPC timeout.
pub const TERMINAL_RUN_RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

fn is_plain_shell_bin(raw_bin: &str) -> bool {
    let bin = raw_bin
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(raw_bin)
        .to_lowercase();
    let bin = bin
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat");
    matches!(
        bin,
        "" | "shell" | "pwsh" | "powershell" | "cmd" | "bash" | "zsh" | "sh" | "fish"
    )
}

fn is_plain_shell_argv(argv: &[String]) -> bool {
    argv.is_empty() || is_plain_shell_bin(&argv[0])
}

fn is_plain_shell_terminal(t: &Terminal) -> bool {
    if let Some(agent) = t.labels.get("jjdr.agent") {
        return is_plain_shell_bin(agent);
    }
    is_plain_shell_argv(&t.argv)
}

#[derive(Debug, Deserialize)]
pub struct LaunchSessionInput {
    pub project_id: Option<String>,
    pub cwd: String,
    pub branch: Option<String>,
    pub argv: Vec<String>,
    pub initial_prompt: Option<String>,
    pub name: Option<String>,
    pub autonomous: Option<bool>,
    #[serde(default)]
    pub standalone: Option<bool>,
}

/// Flatten line breaks in CLI prompt arguments so Windows `.cmd`/`.bat` npm wrappers
/// (e.g. `gemini.CMD`, `codex.CMD`, `claude.CMD`) never fail with CVE-2024-24576
/// batch-file newline rejections.
pub fn sanitize_argv_prompt(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(trimmed);
    }
    out
}

/// Normalize CLI flags for interactive herdr-core execution and default autonomous (YOLO) mode.
pub fn normalize_agent_argv(
    argv: Vec<String>,
    initial_prompt: Option<String>,
    autonomous: bool,
) -> Vec<String> {
    normalize_agent_argv_with_options(argv, initial_prompt, autonomous, false, "bypass")
}

/// Normalize CLI flags for interactive execution with an explicit Codex YOLO mode
/// (`"bypass"` or `"workspace_write"`).
pub fn normalize_agent_argv_with_codex_mode(
    argv: Vec<String>,
    initial_prompt: Option<String>,
    autonomous: bool,
    codex_yolo_mode: &str,
) -> Vec<String> {
    normalize_agent_argv_with_options(argv, initial_prompt, autonomous, false, codex_yolo_mode)
}

/// Normalize CLI argv specifically for unattended auto-review workers.
/// Uses Claude Code's `--permission-mode auto` (safety-classifier auto mode) instead of
/// `--dangerously-skip-permissions --permission-mode bypassPermissions`.
pub fn normalize_auto_review_agent_argv(
    argv: Vec<String>,
    initial_prompt: Option<String>,
) -> Vec<String> {
    normalize_agent_argv_with_options(argv, initial_prompt, true, true, "bypass")
}

fn normalize_agent_argv_with_options(
    mut argv: Vec<String>,
    initial_prompt: Option<String>,
    autonomous: bool,
    claude_auto_mode: bool,
    codex_yolo_mode: &str,
) -> Vec<String> {
    if argv.is_empty() {
        return argv;
    }

    // Double-defense: if a caller passed a combined command string such as
    // `["codex --no-daemon"]` instead of pre-tokenized argv, split it unless it
    // points to an existing executable path containing spaces.
    if argv.len() == 1
        && argv[0].contains(char::is_whitespace)
        && !std::path::Path::new(&argv[0]).exists()
    {
        let split: Vec<String> = argv[0].split_whitespace().map(String::from).collect();
        if !split.is_empty() {
            argv = split;
        }
    }

    let bin = argv[0]
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(&argv[0])
        .to_lowercase();
    let bin = bin
        .trim_end_matches(".exe")
        .trim_end_matches(".cmd")
        .trim_end_matches(".bat")
        .to_string();

    if bin == "codex" {
        // Normalize any legacy `--dangerously-*` flag on Codex:
        // - In autonomous mode, replace with `--approve-for-me` (deduplicated).
        // - In Safe Mode (`autonomous == false`), strip it so `codex --no-daemon --no-alt-screen` stays safe.
        let mut sanitized = Vec::with_capacity(argv.len() + 3);
        let mut seen_approve = false;
        let mut seen_no_alt_screen = false;
        for (idx, tok) in argv.into_iter().enumerate() {
            if idx > 0 && tok.to_ascii_lowercase().starts_with("--dangerously-") {
                if autonomous && !seen_approve {
                    sanitized.push("--approve-for-me".into());
                    seen_approve = true;
                }
                continue;
            }
            if idx > 0 && tok == "--approve-for-me" {
                if !autonomous {
                    continue;
                }
                if seen_approve {
                    continue;
                }
                seen_approve = true;
            }
            if idx > 0 && tok == "--no-alt-screen" {
                if seen_no_alt_screen {
                    continue;
                }
                seen_no_alt_screen = true;
            }
            sanitized.push(tok);
        }
        argv = sanitized;
        if !argv.iter().any(|a| a == "--no-daemon") {
            argv.push("--no-daemon".into());
        }
        if !seen_no_alt_screen {
            let insert_idx = argv.iter().position(|a| a == "--no-daemon").map(|i| i + 1).unwrap_or(argv.len());
            argv.insert(insert_idx, "--no-alt-screen".into());
        }
    }

    if autonomous {
        match bin.as_str() {
            "agy" => {
                if !argv.iter().any(|a| a == "--dangerously-skip-permissions") {
                    argv.push("--dangerously-skip-permissions".into());
                }
            }
            "claude" => {
                if !claude_auto_mode && !argv.iter().any(|a| a == "--dangerously-skip-permissions") {
                    argv.push("--dangerously-skip-permissions".into());
                }
                if !argv
                    .iter()
                    .any(|a| a == "--permission-mode" || a.starts_with("--permission-mode="))
                {
                    argv.push("--permission-mode".into());
                    argv.push(if claude_auto_mode {
                        "auto".into()
                    } else {
                        "bypassPermissions".into()
                    });
                }
            }
            "gemini" => {
                if !argv.iter().any(|a| a == "-y" || a == "--yolo") {
                    argv.push("-y".into());
                }
            }
            "codex" => {
                let has_approve = argv
                    .iter()
                    .any(|a| a == "--approve-for-me" || a == "--yolo");
                if codex_yolo_mode == "workspace_write" {
                    if !has_approve {
                        let has_sandbox = argv.iter().any(|a| {
                            a == "--sandbox" || a == "-s" || a.starts_with("--sandbox=")
                        });
                        if !has_sandbox {
                            argv.push("--sandbox".into());
                            argv.push("workspace-write".into());
                        }
                        let has_approval = argv.iter().any(|a| {
                            a == "--ask-for-approval"
                                || a == "-a"
                                || a.starts_with("--ask-for-approval=")
                        });
                        if !has_approval {
                            argv.push("--ask-for-approval".into());
                            argv.push("never".into());
                        }
                    }
                } else if !has_approve {
                    argv.push("--approve-for-me".into());
                }
            }
            _ => {}
        }
    }

    if let Some(prompt) = initial_prompt
        .map(|p| sanitize_argv_prompt(&p))
        .filter(|p| !p.is_empty())
    {
        if bin == "agy" && !argv.iter().any(|a| a == "-i" || a == "--prompt-interactive") {
            argv.push("-i".into());
        }
        argv.push(prompt);
    }

    argv
}

/// Invoke `terminal.run` with sanitized `name`, falling back cleanly without `name`
/// if herdr-core rejects the name (invalid syntax or duplicate session name).
pub async fn call_terminal_run_safe(
    client: &HerdrClient,
    mut params: serde_json::Value,
    raw_name: Option<&str>,
) -> Result<serde_json::Value, String> {
    let sanitized = raw_name.and_then(sanitize_herdr_name);
    if let Some(ref name) = sanitized {
        params["name"] = json!(name);
    }

    match client
        .call_with_timeout("terminal.run", params.clone(), TERMINAL_RUN_RPC_TIMEOUT)
        .await
    {
        Ok(res) => Ok(res),
        Err(err) => {
            let err_str = err.to_string();
            if sanitized.is_some() && is_recoverable_name_error(&err_str) {
                if let Some(obj) = params.as_object_mut() {
                    obj.remove("name");
                }
                client
                    .call_with_timeout("terminal.run", params, TERMINAL_RUN_RPC_TIMEOUT)
                    .await
                    .map_err(|e| e.to_string())
            } else {
                Err(err_str)
            }
        }
    }
}

#[tauri::command]
pub async fn launch_session(
    state: State<'_, AppState>,
    input: LaunchSessionInput,
) -> Result<String, String> {
    let cwd = if input.cwd.trim().is_empty() {
        dirs::home_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string())
    } else {
        input.cwd
    };

    let is_plain_shell = is_plain_shell_argv(&input.argv);
    let norm_cwd = normalize_path(&cwd);

    // Enforce max 2 live shells per worktree when launching inside a project worktree
    let mut existing_live_shells = 0usize;
    if is_plain_shell && input.project_id.is_some() {
        let map = state.hub.terminals.read().await;
        for t in map.values() {
            if t.state != "live" || !is_plain_shell_terminal(t) {
                continue;
            }
            let same_wt = t
                .labels
                .get("jjdr.worktree")
                .map(|w| normalize_path(w) == norm_cwd)
                .unwrap_or_else(|| normalize_path(&t.cwd) == norm_cwd);
            if same_wt {
                existing_live_shells += 1;
            }
        }
        if existing_live_shells >= MAX_SHELLS_PER_WORKTREE {
            return Err(format!(
                "한 Worktree당 PowerShell(터미널)은 최대 {}개까지 열 수 있습니다.",
                MAX_SHELLS_PER_WORKTREE
            ));
        }
    }

    let autonomous = input.autonomous.unwrap_or(true);
    let argv = if input.argv.is_empty() {
        Vec::new()
    } else if is_plain_shell {
        input.argv
    } else {
        let codex_yolo_mode = state.store.get_settings().await.codex_yolo_mode;
        normalize_agent_argv_with_codex_mode(
            input.argv,
            input.initial_prompt,
            autonomous,
            &codex_yolo_mode,
        )
    };

    let mut labels = serde_json::Map::new();
    labels.insert("jjdr.worktree".into(), json!(norm_cwd));
    labels.insert(
        "jjdr.agent".into(),
        json!(if is_plain_shell { "shell" } else { argv[0].as_str() }),
    );
    if let Some(pid) = input.project_id {
        labels.insert("jjdr.project".into(), json!(pid));
    }
    if let Some(br) = input.branch {
        labels.insert("jjdr.branch".into(), json!(br));
    }
    if input.standalone.unwrap_or(false) {
        labels.insert("jjdr.role".into(), json!("standalone_shell"));
    }

    let is_gemini = !is_plain_shell
        && argv
            .first()
            .map(|a| {
                a.replace('\\', "/")
                    .rsplit('/')
                    .next()
                    .unwrap_or(a)
                    .trim_end_matches(".exe")
                    .trim_end_matches(".cmd")
                    .trim_end_matches(".bat")
                    .eq_ignore_ascii_case("gemini")
            })
            .unwrap_or(false);
    let gemini_tag = if is_gemini {
        Some(uuid::Uuid::new_v4().to_string())
    } else {
        None
    };
    if let Some(ref tag) = gemini_tag {
        labels.insert("jjdr.gemini_tag".into(), json!(tag));
    }

    let mut params = json!({
        "cwd": cwd,
        "labels": labels,
        "outlive_parent": true,
        "no_parent": true,
        "keep": true,
        "wait": false
    });
    if let Some(tag) = gemini_tag {
        params["env"] = json!({ "JJDR_GEMINI_ADDR": tag });
    }
    if !argv.is_empty() {
        params["argv"] = json!(argv);
    }

    let effective_name = input.name.map(|n| {
        if is_plain_shell && existing_live_shells > 0 {
            format!("{}-{}", n, existing_live_shells + 1)
        } else {
            n
        }
    });

    let res = call_terminal_run_safe(&state.herdr, params, effective_name.as_deref()).await?;

    let address = res
        .get("terminal")
        .and_then(|t| t.get("address"))
        .or_else(|| res.get("address"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let hub = state.hub.clone();
    let herdr = state.herdr.clone();
    tokio::spawn(async move {
        hub.sync_terminals_now(&herdr).await;
    });

    Ok(address)
}

#[tauri::command]
pub async fn send_terminal_text(
    state: State<'_, AppState>,
    address: String,
    text: String,
    force: Option<bool>,
) -> Result<(), String> {
    let non_empty = !text.trim().is_empty();
    let force_flag = force.unwrap_or(false);

    // For live attached Codex sessions (Alt+W Flow split & terminal drawer), send via
    // bracketed paste + Right (\x1b[C) + standalone `\r` so Codex PasteBurst never swallows Enter.
    if non_empty && force_flag {
        let is_live_codex = {
            let map = state.hub.terminals.read().await;
            map.get(&address)
                .map(|t| t.state == "live" && crate::herdr::codex_screen::is_codex_terminal(t))
                .unwrap_or(false)
        };
        if is_live_codex {
            if let Some(ch) = state.attach.channel_for_address(&address).await {
                if crate::herdr::codex_submit::send_codex_attached_prompt_with_enter(
                    &state.attach,
                    &state.stream_herdr,
                    &state.herdr,
                    &address,
                    ch,
                    &text,
                )
                .await?
                {
                    state.hub.notify_codex_user_input(&address).await;
                    return Ok(());
                }
            }
        }
    }

    state
        .herdr
        .call(
            "terminal.send",
            json!({
                "terminal": address,
                "text": text,
                "force": force_flag
            }),
        )
        .await
        .map_err(|e| e.to_string())?;
    if non_empty {
        state.hub.notify_gemini_user_prompt_submitted(&address).await;
        state.hub.notify_codex_user_input(&address).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn send_terminal_keys(
    state: State<'_, AppState>,
    address: String,
    keys: Vec<String>,
) -> Result<(), String> {
    let sent_enter = keys.iter().any(|k| {
        let low = k.trim().to_lowercase();
        low == "enter" || low == "return" || k.contains('\r') || k.contains('\n')
    });
    state
        .herdr
        .call(
            "terminal.keys",
            json!({
                "terminal": address,
                "keys": keys
            }),
        )
        .await
        .map_err(|e| e.to_string())?;
    if sent_enter {
        state.hub.notify_gemini_user_approved(&address).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn submit_ai_terminal_enter(
    state: State<'_, AppState>,
    address: String,
    flush_paste_burst: Option<bool>,
) -> Result<(), String> {
    crate::herdr::codex_submit::submit_ai_terminal_enter(
        &state.attach,
        &state.stream_herdr,
        &state.herdr,
        &address,
        flush_paste_burst.unwrap_or(false),
    )
    .await?;
    state.hub.notify_gemini_user_approved(&address).await;
    state.hub.notify_codex_user_input(&address).await;
    Ok(())
}

#[tauri::command]
pub async fn approve_terminal(
    state: State<'_, AppState>,
    address: String,
) -> Result<Vec<String>, String> {
    let keys = crate::herdr::smart_approve::execute_smart_approve(&state.herdr, &address).await?;
    state.hub.notify_gemini_user_approved(&address).await;
    state.hub.notify_codex_user_input(&address).await;
    Ok(keys)
}

#[tauri::command]
pub async fn get_auto_approve_status(
    state: State<'_, AppState>,
) -> Result<AutoApproveStatus, String> {
    Ok(state.hub.auto_approve_status())
}

#[tauri::command]
pub async fn set_auto_approve_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<AutoApproveStatus, String> {
    let st = state.hub.set_auto_approve_enabled(enabled);
    let _ = app.emit_to("main", AUTO_APPROVE_STATUS_EVENT, &st);
    let local_dir = state.store.local_dir().clone();
    let cfg = crate::herdr::auto_approve::PersistedAutoApprove {
        enabled: st.enabled,
        codex_daybreak_auto_continue: st.codex_daybreak_auto_continue,
        scope: st.scope,
    };
    let _ = tokio::task::spawn_blocking(move || {
        if let Err(err) =
            crate::herdr::auto_approve::save_persisted_auto_approve_config(&local_dir, cfg)
        {
            tracing::warn!("Failed to persist auto_approve state: {}", err);
        }
    })
    .await;
    Ok(st)
}

#[tauri::command]
pub async fn set_codex_daybreak_auto_continue(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<AutoApproveStatus, String> {
    let st = state.hub.set_codex_daybreak_auto_continue(enabled);
    let _ = app.emit_to("main", AUTO_APPROVE_STATUS_EVENT, &st);
    let local_dir = state.store.local_dir().clone();
    let cfg = crate::herdr::auto_approve::PersistedAutoApprove {
        enabled: st.enabled,
        codex_daybreak_auto_continue: st.codex_daybreak_auto_continue,
        scope: st.scope,
    };
    let _ = tokio::task::spawn_blocking(move || {
        if let Err(err) =
            crate::herdr::auto_approve::save_persisted_auto_approve_config(&local_dir, cfg)
        {
            tracing::warn!("Failed to persist auto_approve state: {}", err);
        }
    })
    .await;
    Ok(st)
}

#[tauri::command]
pub async fn set_auto_approve_scope(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: crate::herdr::auto_approve::AutoApproveScope,
) -> Result<AutoApproveStatus, String> {
    let st = state.hub.set_auto_approve_scope(scope);
    let _ = app.emit_to("main", AUTO_APPROVE_STATUS_EVENT, &st);
    let local_dir = state.store.local_dir().clone();
    let cfg = crate::herdr::auto_approve::PersistedAutoApprove {
        enabled: st.enabled,
        codex_daybreak_auto_continue: st.codex_daybreak_auto_continue,
        scope: st.scope,
    };
    let _ = tokio::task::spawn_blocking(move || {
        if let Err(err) =
            crate::herdr::auto_approve::save_persisted_auto_approve_config(&local_dir, cfg)
        {
            tracing::warn!("Failed to persist auto_approve state: {}", err);
        }
    })
    .await;
    Ok(st)
}

#[tauri::command]
pub async fn interrupt_terminal(
    state: State<'_, AppState>,
    address: String,
) -> Result<(), String> {
    state
        .herdr
        .call("terminal.interrupt", json!({ "terminal": address }))
        .await
        .map_err(|e| e.to_string())?;
    state.hub.notify_gemini_user_interrupted(&address, false).await;
    state.hub.notify_codex_user_input(&address).await;
    Ok(())
}

#[tauri::command]
pub async fn kill_terminal(
    state: State<'_, AppState>,
    address: String,
    remove: Option<bool>,
) -> Result<(), String> {
    let _ = state
        .herdr
        .call("terminal.kill", json!({ "terminal": address }))
        .await;
    if remove.unwrap_or(true) {
        let _ = state
            .herdr
            .call("terminal.rm", json!({ "terminal": address }))
            .await;
    }
    Ok(())
}

/// Terminates and removes all AI & shell terminals across all worktrees
/// without deleting any git worktrees, branches, or files on disk.
#[tauri::command]
pub async fn kill_all_terminals(state: State<'_, AppState>) -> Result<usize, String> {
    let (all_addrs, live_count) = {
        let map = state.hub.terminals.read().await;
        let live = map.values().filter(|t| t.state == "live").count();
        let addrs: Vec<String> = map.keys().cloned().collect();
        (addrs, live)
    };

    state.attach.detach_all(&state.stream_herdr).await;

    if !all_addrs.is_empty() {
        let mut set = tokio::task::JoinSet::new();
        for addr in all_addrs {
            let h = state.herdr.clone();
            set.spawn(async move {
                let _ = h.call("terminal.kill", json!({ "terminal": addr })).await;
                let _ = h.call("terminal.rm", json!({ "terminal": addr })).await;
            });
        }
        while set.join_next().await.is_some() {}
    }

    state.hub.sync_terminals_now(&state.herdr).await;
    Ok(live_count)
}

#[tauri::command]
pub async fn popout_external_terminal(address: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let wt = std::process::Command::new("wt.exe")
            .args(["hc", "attach", &address])
            .spawn();
        if wt.is_err() {
            std::process::Command::new("cmd")
                .args(["/C", "start", "hc", "attach", &address])
                .spawn()
                .map_err(|e| format!("Failed to open external terminal: {}", e))?;
        }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = address;
        Err("External terminal popout is currently configured for Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        normalize_agent_argv, normalize_agent_argv_with_codex_mode,
        normalize_auto_review_agent_argv,
    };

    #[test]
    fn claude_adds_bypass_permission_mode_and_skip_permissions() {
        let out = normalize_agent_argv(vec!["claude".into()], None, true);
        assert_eq!(
            out,
            vec![
                "claude",
                "--dangerously-skip-permissions",
                "--permission-mode",
                "bypassPermissions"
            ]
        );
    }

    #[test]
    fn claude_does_not_duplicate_existing_permission_mode() {
        let out = normalize_agent_argv(
            vec![
                "claude".into(),
                "--continue".into(),
                "--permission-mode=acceptEdits".into(),
            ],
            None,
            true,
        );
        assert_eq!(
            out,
            vec![
                "claude",
                "--continue",
                "--permission-mode=acceptEdits",
                "--dangerously-skip-permissions"
            ]
        );
    }

    #[test]
    fn flattens_multiline_initial_prompt_for_windows_cmd_batch_safety() {
        let out = normalize_agent_argv(
            vec!["gemini".into()],
            Some("Line 1\r\n\n  Line 2  \rLine 3".into()),
            true,
        );
        assert_eq!(out, vec!["gemini", "-y", "Line 1 Line 2 Line 3"]);
        assert!(out.iter().all(|a| !a.contains('\n') && !a.contains('\r')));
    }

    #[test]
    fn auto_review_claude_enables_auto_permission_mode_without_skip_permissions() {
        let out = normalize_auto_review_agent_argv(
            vec![
                "claude".into(),
                "--continue".into(),
                "--model".into(),
                "claude-sonnet-4-5".into(),
            ],
            Some("Read .jjdr-review/prompt-12.md".into()),
        );
        assert_eq!(
            out,
            vec![
                "claude",
                "--continue",
                "--model",
                "claude-sonnet-4-5",
                "--permission-mode",
                "auto",
                "Read .jjdr-review/prompt-12.md",
            ]
        );
    }

    #[test]
    fn auto_review_claude_preserves_explicit_permission_mode() {
        let out = normalize_auto_review_agent_argv(
            vec!["claude".into(), "--permission-mode=acceptEdits".into()],
            None,
        );
        assert_eq!(out, vec!["claude", "--permission-mode=acceptEdits"]);
    }

    #[test]
    fn whitespace_only_multiline_prompt_is_omitted() {
        let out = normalize_agent_argv(vec!["gemini".into()], Some(" \r\n \t \n ".into()), true);
        assert_eq!(out, vec!["gemini", "-y"]);
    }

    #[test]
    fn codex_single_token_with_spaces_is_split_and_receives_approve_for_me_flags() {
        let out = normalize_agent_argv(vec!["codex --no-daemon".into()], None, true);
        assert_eq!(out, vec!["codex", "--no-daemon", "--no-alt-screen", "--approve-for-me"]);

        // Legacy `--dangerously-*` is forcibly replaced with `--approve-for-me` and keeps inline `--no-alt-screen`
        let replaced = normalize_agent_argv(
            vec![
                "codex".into(),
                "--no-daemon".into(),
                "--no-alt-screen".into(),
                "--no-alt-screen".into(),
                "--dangerously-bypass-approvals-and-sandbox".into(),
            ],
            None,
            true,
        );
        assert_eq!(replaced, vec!["codex", "--no-daemon", "--no-alt-screen", "--approve-for-me"]);

        // Safe Mode (`autonomous: false`) keeps `codex --no-daemon --no-alt-screen` without `--approve-for-me`
        let safe = normalize_agent_argv(
            vec![
                "codex".into(),
                "--dangerously-bypass-approvals-and-sandbox".into(),
            ],
            None,
            false,
        );
        assert_eq!(safe, vec!["codex", "--no-daemon", "--no-alt-screen"]);
    }

    #[test]
    fn codex_workspace_write_mode_applies_policy_compatible_flags() {
        let out = normalize_agent_argv_with_codex_mode(
            vec!["codex".into()],
            None,
            true,
            "workspace_write",
        );
        assert_eq!(
            out,
            vec![
                "codex",
                "--no-daemon",
                "--no-alt-screen",
                "--sandbox",
                "workspace-write",
                "--ask-for-approval",
                "never"
            ]
        );

        let preserved = normalize_agent_argv_with_codex_mode(
            vec!["codex".into(), "--sandbox=read-only".into()],
            None,
            true,
            "workspace_write",
        );
        assert_eq!(
            preserved,
            vec![
                "codex",
                "--sandbox=read-only",
                "--no-daemon",
                "--no-alt-screen",
                "--ask-for-approval",
                "never"
            ]
        );
    }
}
