//! Pure normalization helpers for `herdr-core` `events.subscribe` notifications
//! and Codex 12 Hz Braille spinner title suppression.

use serde_json::{Map, Value};

use super::types::{Status, Terminal};

/// Extracts the event kind from an unwrapped `herdr-core` event object,
/// prioritizing `hc`'s canonical `type` field over legacy `event` / `kind`.
pub fn extract_event_kind(val: &Value) -> &str {
    val.get("type")
        .or_else(|| val.get("event"))
        .or_else(|| val.get("kind"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
}

/// Extracts the terminal address from an unwrapped `herdr-core` event object.
pub fn extract_event_address(val: &Value) -> Option<String> {
    val.get("address")
        .or_else(|| val.get("terminal"))
        .and_then(|v| v.as_str())
        .map(String::from)
}

/// Extracts a terminal lifecycle state (`"live"` or `"finished"`) from an unwrapped
/// `herdr-core` event, strictly ignoring non-lifecycle OSC 7501 status words (`"done"`,
/// `"idle"`, `"working"`, `"blocked"`, `"error"`) carried by `turn`/`status` events so
/// `term.state` is never clobbered away from `"live"`.
pub fn parse_terminal_lifecycle_state(kind: &str, raw: &Value) -> Option<&'static str> {
    match kind {
        "finished" => Some("finished"),
        "created" | "restarted" => Some("live"),
        "status" | "turn" | "title" | "labels" | "size" | "foreground" | "keep" | "lost" => None,
        _ => match raw.get("state").and_then(|v| v.as_str()) {
            Some("live") => Some("live"),
            Some("finished") => Some("finished"),
            _ => None,
        },
    }
}

fn normalize_created_terminal_state(kind: &str, term: &mut Terminal) {
    if kind == "created" && !matches!(term.state.as_str(), "live" | "finished") {
        term.state = "live".to_string();
    }
}

/// Extracts a full `Terminal` object from either legacy `{"terminal": {...}}` payloads
/// or `hc 0.1.17` `created` events where `params.data` itself is the `Terminal` JSON.
pub fn extract_created_or_full_terminal(kind: &str, raw: &Value) -> Option<Terminal> {
    if let Some(term_val) = raw.get("terminal").filter(|v| v.is_object()) {
        if let Ok(mut term) = serde_json::from_value::<Terminal>(term_val.clone()) {
            normalize_created_terminal_state(kind, &mut term);
            return Some(term);
        }
    }
    if kind == "created" {
        if raw.get("address").and_then(|v| v.as_str()).is_some() {
            if let Ok(mut term) = serde_json::from_value::<Terminal>(raw.clone()) {
                normalize_created_terminal_state(kind, &mut term);
                return Some(term);
            }
        } else if let Some(addr) = raw.get("terminal").and_then(|v| v.as_str()) {
            if let Some(obj) = raw.as_object() {
                let mut patched = obj.clone();
                patched.insert("address".to_string(), Value::String(addr.to_string()));
                if let Ok(mut term) = serde_json::from_value::<Terminal>(Value::Object(patched)) {
                    normalize_created_terminal_state(kind, &mut term);
                    return Some(term);
                }
            }
        }
    }
    None
}

/// Returns true when two optional `Status` snapshots carry identical observable fields.
pub fn is_same_status(a: Option<&Status>, b: Option<&Status>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => {
            x.state == y.state && x.app == y.app && x.kind == y.kind && x.msg == y.msg
        }
        _ => false,
    }
}

/// Returns true when an incremental `events.subscribe` update produces no observable state change
/// (or is a Codex-style Braille spinner-only title tick on a non-Gemini terminal) and should not
/// mark `dirty_terminals` or emit `jjdr:state-batch`.
pub fn should_suppress_incremental_noop(
    kind: &str,
    core_unchanged: bool,
    title_unchanged: bool,
    braille_spinner_only: bool,
) -> bool {
    if !core_unchanged {
        return false;
    }
    if title_unchanged && matches!(kind, "status" | "turn" | "title") {
        return true;
    }
    braille_spinner_only && kind == "title"
}

/// Unwraps `hc` JSON-RPC 2.0 event notifications (`{"jsonrpc":"2.0","method":"event","params":{...,"data":{...}}}`)
/// into a flat event object compatible with `TerminalStateHub::apply_event`, while remaining
/// 100% backward-compatible with legacy flat event objects.
pub fn unwrap_herdr_event(raw: &Value) -> Value {
    let inner = raw
        .get("params")
        .and_then(|v| v.as_object())
        .or_else(|| raw.as_object());

    let Some(inner_obj) = inner else {
        return raw.clone();
    };

    let Some(data_obj) = inner_obj.get("data").and_then(|v| v.as_object()) else {
        return Value::Object(inner_obj.clone());
    };

    let mut merged = Map::with_capacity(inner_obj.len() + data_obj.len());
    for (k, v) in inner_obj {
        if k == "data" {
            continue;
        }
        merged.insert(k.clone(), v.clone());
    }

    // Preserve string terminal address when `data.terminal` carries a full Terminal object (e.g. `created`).
    let outer_term_addr = inner_obj
        .get("terminal")
        .and_then(|v| v.as_str())
        .map(String::from);
    let has_outer_event_type = merged.contains_key("type")
        || merged.contains_key("event")
        || merged.contains_key("kind");

    for (k, v) in data_obj {
        if k == "seq" && merged.contains_key("seq") {
            continue;
        }
        if matches!(k.as_str(), "type" | "event" | "kind") && has_outer_event_type {
            continue;
        }
        if k == "terminal" && v.is_object() {
            if let Some(ref addr) = outer_term_addr {
                merged
                    .entry("address".to_string())
                    .or_insert_with(|| Value::String(addr.clone()));
            }
            merged.insert(k.clone(), v.clone());
            continue;
        }
        merged.insert(k.clone(), v.clone());
    }

    Value::Object(merged)
}

#[inline]
fn is_braille_spinner_char(ch: char) -> bool {
    ('\u{2800}'..='\u{28FF}').contains(&ch)
}

/// Strips leading whitespace and Unicode Braille Pattern spinner glyphs (`U+2800..=U+28FF`)
/// followed by whitespace (e.g., `"⠧ happytext"` -> `"happytext"`).
pub fn strip_leading_braille_spinner(title: &str) -> &str {
    let mut s = title.trim_start();
    let mut stripped_any = false;
    while let Some(ch) = s.chars().next() {
        if is_braille_spinner_char(ch) {
            s = &s[ch.len_utf8()..];
            stripped_any = true;
        } else {
            break;
        }
    }
    if stripped_any {
        s.trim_start()
    } else {
        s
    }
}

/// Returns true when `prev` -> `next` only toggles or cycles a leading Braille spinner glyph
/// without changing the underlying title text. Used on non-Gemini terminals (notably Codex CLI)
/// to avoid firing 12 Hz `jjdr:state-batch` / Web Worker delta storms while Codex is working.
pub fn is_braille_spinner_only_title_change(prev: &str, next: &str) -> bool {
    if prev == next {
        return false;
    }
    let prev_has_braille = prev
        .trim_start()
        .chars()
        .next()
        .is_some_and(is_braille_spinner_char);
    let next_has_braille = next
        .trim_start()
        .chars()
        .next()
        .is_some_and(is_braille_spinner_char);
    if !prev_has_braille && !next_has_braille {
        return false;
    }
    strip_leading_braille_spinner(prev) == strip_leading_braille_spinner(next)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        extract_created_or_full_terminal, extract_event_address, extract_event_kind,
        is_braille_spinner_only_title_change, is_same_status, parse_terminal_lifecycle_state,
        should_suppress_incremental_noop, strip_leading_braille_spinner, unwrap_herdr_event,
    };
    use crate::herdr::types::Status;

    #[test]
    fn unwraps_hc_jsonrpc_status_title_turn_finished_removed_doc_and_missed_events() {
        let status_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 8,
                "terminal": "t1",
                "type": "status",
                "data": {
                    "status": { "app": "codex", "msg": "Working", "state": "working" },
                    "status_ms": 1700000000000u64
                }
            }
        }));
        assert_eq!(status_ev.get("seq").and_then(|v| v.as_u64()), Some(8));
        assert_eq!(status_ev.get("type").and_then(|v| v.as_str()), Some("status"));
        assert_eq!(status_ev.get("terminal").and_then(|v| v.as_str()), Some("t1"));
        assert_eq!(
            status_ev.pointer("/status/state").and_then(|v| v.as_str()),
            Some("working")
        );
        assert_eq!(
            status_ev.get("status_ms").and_then(|v| v.as_u64()),
            Some(1700000000000)
        );

        let title_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 9,
                "terminal": "t1",
                "type": "title",
                "data": { "title": "⠧ happytext" }
            }
        }));
        assert_eq!(title_ev.get("title").and_then(|v| v.as_str()), Some("⠧ happytext"));
        assert_eq!(title_ev.get("type").and_then(|v| v.as_str()), Some("title"));

        let created_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 10,
                "terminal": "t2",
                "type": "created",
                "data": {
                    "terminal": { "address": "t2", "state": "live", "title": "codex" }
                }
            }
        }));
        assert!(created_ev.get("terminal").is_some_and(|v| v.is_object()));
        assert_eq!(created_ev.get("address").and_then(|v| v.as_str()), Some("t2"));

        let doc_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 11,
                "type": "doc",
                "data": { "name": "projects", "version": 42 }
            }
        }));
        assert_eq!(doc_ev.get("type").and_then(|v| v.as_str()), Some("doc"));
        assert_eq!(doc_ev.get("name").and_then(|v| v.as_str()), Some("projects"));
        assert_eq!(doc_ev.get("version").and_then(|v| v.as_u64()), Some(42));
    }

    #[test]
    fn preserves_legacy_flat_events_and_ignores_non_event_rpc_responses() {
        let flat = json!({ "seq": 3, "type": "turn", "terminal": "t1", "turn": 5 });
        let out = unwrap_herdr_event(&flat);
        assert_eq!(out.get("turn").and_then(|v| v.as_u64()), Some(5));
        assert_eq!(out.get("seq").and_then(|v| v.as_u64()), Some(3));

        let rpc_res = json!({ "jsonrpc": "2.0", "id": 1, "result": { "ok": true } });
        let out_res = unwrap_herdr_event(&rpc_res);
        assert!(out_res.get("type").is_none());
        assert!(out_res.get("event").is_none());
        assert!(out_res.get("kind").is_none());
    }

    #[test]
    fn detects_braille_spinner_only_title_mutations_without_hiding_real_changes() {
        assert_eq!(strip_leading_braille_spinner("⠧ happytext"), "happytext");
        assert_eq!(strip_leading_braille_spinner("  ⠏  happytext"), "happytext");
        assert_eq!(strip_leading_braille_spinner("happytext"), "happytext");

        assert!(is_braille_spinner_only_title_change("⠧ happytext", "⠏ happytext"));
        assert!(is_braille_spinner_only_title_change("happytext", "⠋ happytext"));
        assert!(is_braille_spinner_only_title_change("⠋ happytext", "happytext"));

        assert!(!is_braille_spinner_only_title_change("⠧ happytext", "⠧ happytext"));
        assert!(!is_braille_spinner_only_title_change("⠧ repoA", "⠧ repoB"));
        assert!(!is_braille_spinner_only_title_change("◇ Ready", "✦ Working"));
        assert!(!is_braille_spinner_only_title_change("repoA", "repoB"));
    }

    #[test]
    fn compares_status_equality_and_suppresses_redundant_status_or_braille_ticks() {
        let s1 = Status {
            state: "working".into(),
            app: Some("codex".into()),
            kind: None,
            msg: Some("Thinking".into()),
            progress: None,
            title: None,
        };
        let s2 = s1.clone();
        let mut s3 = s1.clone();
        s3.state = "done".into();

        assert!(is_same_status(None, None));
        assert!(is_same_status(Some(&s1), Some(&s2)));
        assert!(!is_same_status(Some(&s1), Some(&s3)));
        assert!(!is_same_status(Some(&s1), None));

        assert_eq!(
            extract_event_address(&json!({ "terminal": "t9" })),
            Some("t9".to_string())
        );
        assert_eq!(
            extract_event_address(&json!({ "address": "t8", "terminal": { "address": "t8" } })),
            Some("t8".to_string())
        );

        assert!(should_suppress_incremental_noop("status", true, true, false));
        assert!(should_suppress_incremental_noop("title", true, false, true));
        assert!(!should_suppress_incremental_noop("title", true, false, false));
        assert!(!should_suppress_incremental_noop("status", false, true, false));
        assert!(!should_suppress_incremental_noop("finished", true, true, false));
    }

    #[test]
    fn turn_and_status_events_never_clobber_terminal_lifecycle_state() {
        let turn_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 20,
                "terminal": "t5g",
                "type": "turn",
                "data": { "turn": 1, "state": "done" }
            }
        }));
        assert_eq!(parse_terminal_lifecycle_state("turn", &turn_ev), None);

        let status_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 21,
                "terminal": "t5g",
                "type": "status",
                "data": { "state": "done", "status": { "app": "antigravity", "state": "done" } }
            }
        }));
        assert_eq!(parse_terminal_lifecycle_state("status", &status_ev), None);

        assert_eq!(
            parse_terminal_lifecycle_state("finished", &json!({ "exit_code": 0 })),
            Some("finished")
        );
        assert_eq!(
            parse_terminal_lifecycle_state("restarted", &json!({})),
            Some("live")
        );
        assert_eq!(
            parse_terminal_lifecycle_state("custom", &json!({ "state": "done" })),
            None
        );
        assert_eq!(
            parse_terminal_lifecycle_state("custom", &json!({ "state": "live" })),
            Some("live")
        );
        assert_eq!(
            parse_terminal_lifecycle_state("custom", &json!({ "state": "finished" })),
            Some("finished")
        );
    }

    #[test]
    fn extracts_hc_017_created_terminal_when_data_is_terminal_object_directly() {
        let created_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 1,
                "terminal": "t1",
                "type": "created",
                "data": {
                    "address": "t1",
                    "argv": ["agy", "--dangerously-skip-permissions"],
                    "cwd": "K:/repo-wt-1",
                    "state": "live",
                    "labels": { "jjdr.agent": "agy" },
                    "created_ms": 1798630786181u64,
                    "cols": 200,
                    "rows": 120,
                    "screen": "exact"
                }
            }
        }));
        let term = extract_created_or_full_terminal("created", &created_ev)
            .expect("should parse hc 0.1.17 created terminal");
        assert_eq!(term.address, "t1");
        assert_eq!(term.state, "live");
        assert_eq!(term.labels.get("jjdr.agent").map(String::as_str), Some("agy"));
    }

    #[test]
    fn outer_params_type_is_never_hijacked_by_data_kind_or_event() {
        let ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 44,
                "terminal": "t7",
                "type": "status",
                "data": {
                    "kind": "permission",
                    "event": "custom_inner",
                    "state": "blocked",
                    "status": { "app": "codex", "state": "blocked", "kind": "permission" }
                }
            }
        }));
        assert_eq!(extract_event_kind(&ev), "status");
        assert_eq!(ev.get("kind"), None);
        assert_eq!(ev.get("event"), None);
        assert_eq!(parse_terminal_lifecycle_state("status", &ev), None);
        assert_eq!(parse_terminal_lifecycle_state("created", &json!({})), Some("live"));
    }

    #[test]
    fn created_event_normalizes_missing_state_and_string_terminal_address() {
        let missing_state_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 45,
                "terminal": "t9",
                "type": "created",
                "data": {
                    "argv": ["codex", "--no-daemon"],
                    "cwd": "K:/repo-wt-9",
                    "labels": { "jjdr.agent": "codex" }
                }
            }
        }));
        let term = extract_created_or_full_terminal("created", &missing_state_ev)
            .expect("should recover address from outer terminal string and default state to live");
        assert_eq!(term.address, "t9");
        assert_eq!(term.state, "live");

        let bad_state_ev = unwrap_herdr_event(&json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": 46,
                "terminal": "t10",
                "type": "created",
                "data": {
                    "terminal": {
                        "address": "t10",
                        "state": "idle",
                        "cwd": "K:/repo-wt-10"
                    }
                }
            }
        }));
        let term2 = extract_created_or_full_terminal("created", &bad_state_ev)
            .expect("should normalize non-lifecycle state on created terminal");
        assert_eq!(term2.address, "t10");
        assert_eq!(term2.state, "live");
    }
}
