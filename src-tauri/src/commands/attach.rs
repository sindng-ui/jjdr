use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::mpsc;

pub use crate::herdr::attach_mgr::AttachManager;
use crate::herdr::client::HerdrError;
use crate::herdr::protocol::{Frame, FrameKind};
use crate::herdr::sync_frame::{
    clamp_non_sync_deadline, should_flush_completed_sync, SyncFrameTracker,
    SYNC_FRAME_MAX_BYTES, SYNC_FRAME_MAX_WAIT_MS,
};
use crate::herdr::types::AttachResult;
use crate::store::projects::{
    DEFAULT_TERMINAL_ATTACH_HISTORY_LINES, MAX_TERMINAL_ATTACH_HISTORY_LINES,
    MIN_TERMINAL_ATTACH_HISTORY_LINES,
};
use crate::AppState;

pub const TERM_CLOSED_EVENT: &str = "jjdr:term-closed";
/// Default number of scrollback history lines requested from `herdr-core` on `terminal.attach`.
/// Configurable via Settings (`terminal_attach_history_lines`, 2,000..=20,000, default 10,000).
pub const ATTACH_HISTORY_LINES: u32 = DEFAULT_TERMINAL_ATTACH_HISTORY_LINES;
const INITIAL_BURST_CHUNK_LIMIT: usize = 262_144;
const STEADY_STREAM_CHUNK_LIMIT: usize = 16_384;
const INITIAL_BURST_FLUSH_MS: u64 = 12;
const LEADING_EDGE_MAX_BYTES: usize = 4_096;
const LEADING_EDGE_IDLE_MS: u64 = 12;

#[derive(Debug, Clone, Serialize)]
pub struct TermClosedEvent {
    pub channel: u32,
    pub address: String,
}

#[tauri::command]
pub async fn attach_terminal(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    cols: u16,
    rows: u16,
    keep_existing: Option<bool>,
    reset_stream: Option<bool>,
    slot: Option<String>,
    prev_channel: Option<u32>,
    history_lines_override: Option<u32>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<AttachResult, String> {
    let is_split = matches!(slot.as_deref(), Some("split"));
    let my_gen = state.attach.next_generation();
    let my_slot_gen = state.attach.next_slot_generation(is_split);
    let stream_client = state.stream_herdr.clone();
    let should_reset_stream = reset_stream.unwrap_or(false);

    if should_reset_stream {
        state.attach.detach_all(&stream_client).await;
        stream_client.disconnect().await;
    } else if let Some(old_ch) = prev_channel {
        state.attach.detach(&stream_client, old_ch).await;
    } else if !keep_existing.unwrap_or(false) {
        state.attach.detach_all_background(&stream_client).await;
    }

    state
        .attach
        .ensure_stream_connected(&stream_client, &state.herdr)
        .await?;

    let norm_cols = cols.max(20);
    let norm_rows = rows.max(5);
    let configured_history = state
        .store
        .get_settings()
        .await
        .terminal_attach_history_lines;
    let clamped_history = if configured_history == 0 {
        ATTACH_HISTORY_LINES
    } else {
        configured_history.clamp(
            MIN_TERMINAL_ATTACH_HISTORY_LINES,
            MAX_TERMINAL_ATTACH_HISTORY_LINES,
        )
    };
    let history_lines = match history_lines_override {
        Some(h) if h > 0 => h.min(clamped_history).max(100),
        _ => clamped_history,
    };
    let attach_params = json!({
        "terminal": address,
        "cols": norm_cols,
        "rows": norm_rows,
        "history": history_lines,
        "display": {
            "bg": "#0e1322",
            "fg": "#eef2ff",
            "cursor": "#818cf8"
        }
    });

    stream_client.prepare_for_attach().await;

    // Retry once with a fresh stream pipe if the dedicated pipe dropped, stalled, or timed out.
    let val = match stream_client
        .call("terminal.attach", attach_params.clone())
        .await
    {
        Ok(v) => v,
        Err(HerdrError::NotConnected | HerdrError::Timeout | HerdrError::Io(_)) => {
            stream_client.disconnect().await;
            stream_client
                .connect_fast()
                .await
                .map_err(|e| e.to_string())?;
            stream_client.prepare_for_attach().await;
            stream_client
                .call("terminal.attach", attach_params)
                .await
                .map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    };

    let attach_res: AttachResult = serde_json::from_value(val).map_err(|e| e.to_string())?;
    let channel = attach_res.channel;

    // Drop stale attach synchronously if a newer attach superseded this slot
    // (works even when keep_existing == true so Ctrl+Tab spamming never floods the pipe).
    let slot_superseded = state.attach.current_slot_generation(is_split) != my_slot_gen;
    let legacy_superseded =
        !keep_existing.unwrap_or(false) && state.attach.current_generation() != my_gen;
    if slot_superseded || legacy_superseded {
        let _ = stream_client.send_frame(Frame::close(channel)).await;
        stream_client.unregister_channel(channel).await;
        return Ok(attach_res);
    }

    let mut rx = stream_client
        .register_channel_with_token(channel, my_gen)
        .await
        .map_err(|e| e.to_string())?;

    let (credit_tx, mut credit_rx) = mpsc::unbounded_channel::<u32>();
    state
        .attach
        .register_channel_maps(
            channel,
            my_gen,
            address.clone(),
            credit_tx,
            (norm_cols, norm_rows),
        )
        .await;

    let client = stream_client.clone();
    let attach_mgr = state.attach.clone();
    let addr_clone = address.clone();
    if should_reset_stream {
        let nudge_client = stream_client.clone();
        let nudge_mgr = state.attach.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(80)).await;
            if nudge_mgr.address_for_channel(channel).await.is_none() {
                return;
            }
            let nudge_cols = norm_cols.saturating_sub(1).max(20);
            let _ = nudge_client
                .send_frame(Frame::resize(channel, nudge_cols, norm_rows))
                .await;
            tokio::time::sleep(Duration::from_millis(70)).await;
            if nudge_mgr.address_for_channel(channel).await.is_none() {
                return;
            }
            let _ = nudge_client
                .send_frame(Frame::resize(channel, norm_cols, norm_rows))
                .await;
        });
    }
    tokio::spawn(async move {
        let mut buf = Vec::<u8>::with_capacity(16384);
        let mut pending_credit: u32 = 0;
        let mut in_flight_bytes: u32 = 0;
        let started_at = tokio::time::Instant::now();
        let mut last_sent_at =
            tokio::time::Instant::now() - Duration::from_millis(LEADING_EDGE_IDLE_MS);
        let mut first_paint_done = false;
        let mut flush_deadline: Option<tokio::time::Instant> = None;
        let mut credit_deadline: Option<tokio::time::Instant> = None;
        let mut sync_tracker = SyncFrameTracker::new();
        let mut sync_started_at: Option<tokio::time::Instant> = None;

        loop {
            tokio::select! {
                maybe_frame = rx.recv() => {
                    match maybe_frame {
                        Some(frame) => match frame.kind {
                            FrameKind::Data => {
                                in_flight_bytes = in_flight_bytes.saturating_add(frame.payload.len() as u32);
                                buf.extend_from_slice(&frame.payload);
                                let sync = sync_tracker.feed(&frame.payload);
                                let now = tokio::time::Instant::now();
                                if sync.in_sync {
                                    if sync_started_at.is_none() {
                                        sync_started_at = Some(now);
                                    }
                                } else {
                                    sync_started_at = None;
                                }

                                // Coalesce initial screen + scrollback dump into minimal chunks so tabs swap without scrolling flash,
                                // and hold open DEC-2026 (?2026h..?2026l) TUI redraw frames intact until ?2026l closes.
                                let chunk_limit = if first_paint_done {
                                    STEADY_STREAM_CHUNK_LIMIT
                                } else {
                                    INITIAL_BURST_CHUNK_LIMIT
                                };
                                let should_flush_now = if sync.in_sync {
                                    let sync_timed_out = sync_started_at.is_some_and(|s| {
                                        now.saturating_duration_since(s)
                                            >= Duration::from_millis(SYNC_FRAME_MAX_WAIT_MS)
                                    });
                                    buf.len() >= SYNC_FRAME_MAX_BYTES || sync_timed_out
                                } else {
                                    let completed_sync_frame = should_flush_completed_sync(
                                        first_paint_done,
                                        sync.saw_sync_end,
                                        buf.len(),
                                    );
                                    let leading_edge_echo = first_paint_done
                                        && !sync.saw_sync_begin
                                        && buf.len() <= LEADING_EDGE_MAX_BYTES
                                        && last_sent_at.elapsed()
                                            >= Duration::from_millis(LEADING_EDGE_IDLE_MS);
                                    completed_sync_frame
                                        || buf.len() >= chunk_limit
                                        || leading_edge_echo
                                };
                                if should_flush_now {
                                    if !send_binary_chunk(&on_data, &mut buf) {
                                        break;
                                    }
                                    first_paint_done = true;
                                    last_sent_at = now;
                                    if sync.in_sync {
                                        sync_started_at = Some(now);
                                    }
                                }
                                if !buf.is_empty() {
                                    if sync.in_sync {
                                        let sync_dl = sync_started_at.unwrap_or(now)
                                            + Duration::from_millis(SYNC_FRAME_MAX_WAIT_MS);
                                        flush_deadline = Some(sync_dl);
                                    } else {
                                        let normal_deadline = if first_paint_done {
                                            now + Duration::from_millis(16)
                                        } else {
                                            let target = started_at
                                                + Duration::from_millis(INITIAL_BURST_FLUSH_MS);
                                            if target > now {
                                                target
                                            } else {
                                                now + Duration::from_millis(8)
                                            }
                                        };
                                        flush_deadline = Some(clamp_non_sync_deadline(
                                            flush_deadline,
                                            normal_deadline,
                                        ));
                                    }
                                } else {
                                    flush_deadline = None;
                                }
                            }
                            FrameKind::Close => {
                                if !buf.is_empty() {
                                    let _ = send_binary_chunk(&on_data, &mut buf);
                                }
                                if attach_mgr.is_channel_token_current(channel, my_gen).await {
                                    let _ = app.emit_to("main", TERM_CLOSED_EVENT, TermClosedEvent { channel, address: addr_clone.clone() });
                                }
                                break;
                            }
                            _ => {}
                        },
                        None => {
                            if !buf.is_empty() {
                                let _ = send_binary_chunk(&on_data, &mut buf);
                            }
                            if attach_mgr.is_channel_token_current(channel, my_gen).await {
                                let _ = app.emit_to("main", TERM_CLOSED_EVENT, TermClosedEvent { channel, address: addr_clone.clone() });
                            }
                            break;
                        }
                    }
                }
                // True end-to-end backpressure: only return Frame::credit to herdr-core once xterm.js finishes parsing bytes
                maybe_acked = credit_rx.recv() => {
                    match maybe_acked {
                        Some(acked) => {
                            in_flight_bytes = in_flight_bytes.saturating_sub(acked);
                            pending_credit = pending_credit.saturating_add(acked);
                            if pending_credit >= 8192 || in_flight_bytes == 0 {
                                let _ = client.send_frame(Frame::credit(channel, pending_credit)).await;
                                pending_credit = 0;
                                credit_deadline = None;
                            } else if credit_deadline.is_none() {
                                credit_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(16));
                            }
                        }
                        None => break,
                    }
                }
                _ = async {
                    match flush_deadline {
                        Some(dl) => tokio::time::sleep_until(dl).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    flush_deadline = None;
                    if !buf.is_empty() {
                        // Allow up to INITIAL_BURST_FLUSH_MS (12ms) for initial screen burst to coalesce cleanly
                        if first_paint_done || started_at.elapsed() >= Duration::from_millis(INITIAL_BURST_FLUSH_MS) {
                            if !send_binary_chunk(&on_data, &mut buf) {
                                break;
                            }
                            first_paint_done = true;
                            let now = tokio::time::Instant::now();
                            last_sent_at = now;
                            if sync_tracker.is_in_sync() {
                                sync_started_at = Some(now);
                            }
                        } else {
                            flush_deadline = Some(started_at + Duration::from_millis(INITIAL_BURST_FLUSH_MS));
                        }
                    }
                }
                _ = async {
                    match credit_deadline {
                        Some(dl) => tokio::time::sleep_until(dl).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    credit_deadline = None;
                    if pending_credit > 0 {
                        let _ = client.send_frame(Frame::credit(channel, pending_credit)).await;
                        pending_credit = 0;
                    }
                }
            }
        }
        if attach_mgr.cleanup_channel_maps_if_token(channel, my_gen).await {
            client.unregister_channel_if_token(channel, my_gen).await;
        }
    });

    Ok(attach_res)
}

fn send_binary_chunk(on_data: &Channel<InvokeResponseBody>, buf: &mut Vec<u8>) -> bool {
    let payload = std::mem::replace(buf, Vec::with_capacity(STEADY_STREAM_CHUNK_LIMIT));
    on_data.send(InvokeResponseBody::Raw(payload)).is_ok()
}

#[tauri::command]
pub async fn ack_terminal_bytes(
    state: State<'_, AppState>,
    channel: u32,
    bytes: u32,
) -> Result<(), String> {
    state.attach.acknowledge_bytes(channel, bytes).await;
    Ok(())
}

#[tauri::command]
pub async fn detach_terminal(state: State<'_, AppState>, channel: u32) -> Result<(), String> {
    state.attach.detach(&state.stream_herdr, channel).await;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TerminalInputKind {
    User,
    DropDuplicateFocus,
    DropMouseHover,
    AutomaticReply,
}

fn is_unpressed_hover_cb(cb: u32) -> bool {
    (cb & 96) == 32 && (cb & 3) == 3
}

/// Zero-allocation detector for unpressed `?1003h` mouse hover motion events
/// in SGR (`\x1b[<Cb;Cx;CyM`, possibly concatenated) or X10 (`\x1b[M<cb><x><y>`) format.
fn is_unpressed_mouse_hover_sequence(b: &[u8]) -> bool {
    if b.len() < 6 || b[0] != 0x1b || b[1] != b'[' {
        return false;
    }
    if b[2] == b'M' {
        return b.len() == 6 && b[3] >= 32 && is_unpressed_hover_cb((b[3] - 32) as u32);
    }
    if b[2] != b'<' {
        return false;
    }
    let mut i = 0usize;
    let mut matched_any = false;
    while i < b.len() {
        if i + 6 > b.len() || b[i] != 0x1b || b[i + 1] != b'[' || b[i + 2] != b'<' {
            return false;
        }
        i += 3;
        let cb_start = i;
        let mut cb: u32 = 0;
        while i < b.len() && b[i].is_ascii_digit() {
            cb = cb.saturating_mul(10).saturating_add((b[i] - b'0') as u32);
            i += 1;
        }
        if i == cb_start || i >= b.len() || b[i] != b';' || !is_unpressed_hover_cb(cb) {
            return false;
        }
        i += 1;
        let x_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == x_start || i >= b.len() || b[i] != b';' {
            return false;
        }
        i += 1;
        let y_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == y_start || i >= b.len() || b[i] != b'M' {
            return false;
        }
        i += 1;
        matched_any = true;
    }
    matched_any
}

/// Zero-allocation classifier separating real user keystrokes from xterm.js automatic
/// terminal query replies, duplicate `?1004h` focus sequences (already delivered via `Frame::focus`),
/// and unpressed `?1003h` mouse hover motion storms.
pub(crate) fn classify_terminal_input_kind(data: &str) -> TerminalInputKind {
    let b = data.as_bytes();
    if b.len() < 3 || b[0] != 0x1b {
        return TerminalInputKind::User;
    }

    // 1. Pure focus in/out sequences (`\x1b[I` / `\x1b[O`, possibly repeated)
    if b.len() % 3 == 0
        && b.chunks_exact(3)
            .all(|c| c[0] == 0x1b && c[1] == b'[' && (c[2] == b'I' || c[2] == b'O'))
    {
        return TerminalInputKind::DropDuplicateFocus;
    }

    // 1b. Unpressed `?1003h` mouse hover motion (SGR or X10)
    if is_unpressed_mouse_hover_sequence(b) {
        return TerminalInputKind::DropMouseHover;
    }

    // 2. CSI automatic query replies
    if b[1] == b'[' {
        let body = &b[2..];
        let last = *body.last().unwrap_or(&0);
        // DSR OK: `\x1b[0n`
        if body == b"0n" {
            return TerminalInputKind::AutomaticReply;
        }
        // CPR / Extended CPR: `\x1b[r;cR` or `\x1b[?r;cR`
        if last == b'R' {
            let digits_part = body.strip_prefix(b"?").unwrap_or(body);
            let inner = &digits_part[..digits_part.len().saturating_sub(1)];
            if let Some(semi) = inner.iter().position(|&ch| ch == b';') {
                let left = &inner[..semi];
                let right = &inner[semi + 1..];
                if !left.is_empty()
                    && !right.is_empty()
                    && left.iter().all(|c| c.is_ascii_digit())
                    && right.iter().all(|c| c.is_ascii_digit())
                {
                    return TerminalInputKind::AutomaticReply;
                }
            }
            return TerminalInputKind::User;
        }
        // DA1 / DA2 / DA3: `\x1b[?...c`, `\x1b[>...c`, `\x1b[=...c`
        if last == b'c' && body.len() >= 2 && matches!(body[0], b'?' | b'>' | b'=') {
            let inner = &body[1..body.len() - 1];
            if inner.iter().all(|&c| c.is_ascii_digit() || c == b';') {
                return TerminalInputKind::AutomaticReply;
            }
            return TerminalInputKind::User;
        }
        // DECRQM: `\x1b[?...$y` or `\x1b[...$y`
        if body.len() >= 3 && body.ends_with(b"$y") {
            let digits_part = body.strip_prefix(b"?").unwrap_or(body);
            let inner = &digits_part[..digits_part.len() - 2];
            if !inner.is_empty() && inner.iter().all(|&c| c.is_ascii_digit() || c == b';') {
                return TerminalInputKind::AutomaticReply;
            }
            return TerminalInputKind::User;
        }
        // XTWINOPS size reports: `\x1b[4;h;wt`, `\x1b[6;h;wt`, `\x1b[8;r;ct`
        if last == b't' && body.len() >= 6 && matches!(body[0], b'4' | b'6' | b'8') && body[1] == b';'
        {
            let rest = &body[2..body.len() - 1];
            if let Some(semi) = rest.iter().position(|&ch| ch == b';') {
                let a = &rest[..semi];
                let c = &rest[semi + 1..];
                if !a.is_empty()
                    && !c.is_empty()
                    && a.iter().all(|x| x.is_ascii_digit())
                    && c.iter().all(|x| x.is_ascii_digit())
                {
                    return TerminalInputKind::AutomaticReply;
                }
            }
            return TerminalInputKind::User;
        }
        return TerminalInputKind::User;
    }

    // 3. OSC 10/11/12 RGB color replies: `\x1b]10;rgb:...(\x07|\x1b\\)`
    if b[1] == b']' && (b.starts_with(b"\x1b]10;rgb:") || b.starts_with(b"\x1b]11;rgb:") || b.starts_with(b"\x1b]12;rgb:")) {
        let content = if let Some(stripped) = b.strip_suffix(b"\x07") {
            &stripped[9..]
        } else if let Some(stripped) = b.strip_suffix(b"\x1b\\") {
            &stripped[9..]
        } else {
            return TerminalInputKind::User;
        };
        if !content.is_empty()
            && content
                .iter()
                .all(|&c| c.is_ascii_hexdigit() || c == b'/')
        {
            return TerminalInputKind::AutomaticReply;
        }
        return TerminalInputKind::User;
    }

    // 4. DCS DECRQSS replies: `\x1bP0$r...\x1b\\` or `\x1bP1$r...\x1b\\`
    if b.len() >= 7
        && (b.starts_with(b"\x1bP0$r") || b.starts_with(b"\x1bP1$r"))
        && b.ends_with(b"\x1b\\")
    {
        let inner = &b[5..b.len() - 2];
        if inner.iter().all(|&c| (0x20..=0x7e).contains(&c)) {
            return TerminalInputKind::AutomaticReply;
        }
    }

    TerminalInputKind::User
}

#[tauri::command]
pub async fn write_terminal_input(
    state: State<'_, AppState>,
    channel: u32,
    data: String,
) -> Result<(), String> {
    const INPUT_FRAME_CHUNK_BYTES: usize = 2048;

    match classify_terminal_input_kind(&data) {
        TerminalInputKind::DropDuplicateFocus | TerminalInputKind::DropMouseHover => {
            return Ok(());
        }
        TerminalInputKind::AutomaticReply => {
            state
                .stream_herdr
                .send_frame(Frame::automatic_input(channel, data.into_bytes()))
                .await
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
        TerminalInputKind::User => {}
    }

    let is_bracketed_paste = data.starts_with("\x1b[200~");
    // Embedded newlines inside a bracketed paste are NOT Enter submissions!
    let has_enter = !is_bracketed_paste && (data.contains('\r') || data.contains('\n'));
    let has_ctrl_c = !is_bracketed_paste && data.contains('\x03');
    let has_ctrl_u = !is_bracketed_paste && data.contains('\x15');
    // Standalone Esc only (ignore ANSI escape sequences like arrow keys `\x1b[A`)
    let is_standalone_esc = data == "\x1b";

    // Track whether printable characters were typed/pasted before Enter (ignores ANSI sequences)
    let unwrapped = data
        .strip_prefix("\x1b[200~")
        .map(|s| s.strip_suffix("\x1b[201~").unwrap_or(s))
        .unwrap_or_else(|| if data.starts_with('\x1b') { "" } else { data.as_str() });
    let is_history_arrow = data == "\x1b[A" || data == "\x1b[B";
    let mut submitted_non_empty_prompt = false;
    {
        let _write_guard = state.attach.input_write_lock.lock().await;
        {
            let mut typed = state.attach.typed_prompt_chars.lock().await;
            let count = typed.entry(channel).or_insert(0);
            if has_ctrl_c || has_ctrl_u {
                *count = 0;
            } else if is_history_arrow {
                if *count == 0 {
                    *count = 1;
                }
            } else if is_bracketed_paste {
                // O(1) bounded scan for bracketed pastes (avoid iterating 20KB+ under mutex)
                for ch in unwrapped.chars().take(128) {
                    if !ch.is_control() && !ch.is_whitespace() {
                        *count = (*count + 1).min(64);
                        if *count >= 64 {
                            break;
                        }
                    }
                }
            } else {
                // Bound non-bracketed paste char scan under mutex to prevent stalling on multi-KB pastes
                for ch in unwrapped.chars().take(512) {
                    if ch == '\r' || ch == '\n' {
                        if *count > 0 {
                            submitted_non_empty_prompt = true;
                        }
                        *count = 0;
                    } else if ch == '\x7f' || ch == '\x08' {
                        *count = count.saturating_sub(1);
                    } else if !ch.is_control() && !ch.is_whitespace() {
                        *count = (*count + 1).min(64);
                    }
                }
            }
        }

        let bytes = data.into_bytes();
        if bytes.len() <= INPUT_FRAME_CHUNK_BYTES {
            state
                .stream_herdr
                .send_frame(Frame::data(channel, bytes))
                .await
                .map_err(|e| e.to_string())?;
        } else {
            for chunk in bytes.chunks(INPUT_FRAME_CHUNK_BYTES) {
                state
                    .stream_herdr
                    .send_frame(Frame::data(channel, chunk.to_vec()))
                    .await
                    .map_err(|e| e.to_string())?;
                tokio::task::yield_now().await;
            }
        }
    }

    // Decouple post-send status/overlay write locks from the keystroke IPC hot path
    // so Enter/Esc/Ctrl+C resolves immediately even while hub snapshots hold write locks.
    if has_enter || has_ctrl_c || is_standalone_esc {
        let attach = state.attach.clone();
        let hub = state.hub.clone();
        tokio::spawn(async move {
            if let Some(addr) = attach.address_for_channel(channel).await {
                hub.notify_codex_user_input(&addr).await;
                if has_ctrl_c {
                    hub.notify_gemini_user_interrupted(&addr, false).await;
                } else if is_standalone_esc {
                    hub.notify_gemini_user_interrupted(&addr, true).await;
                } else if has_enter {
                    hub.notify_gemini_user_approved(&addr).await;
                    if submitted_non_empty_prompt {
                        hub.notify_gemini_user_prompt_submitted(&addr).await;
                    }
                }
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn resize_terminal(
    state: State<'_, AppState>,
    channel: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let norm = (cols.max(20), rows.max(5));
    {
        let mut guard = state.attach.last_sizes.lock().await;
        if guard.get(&channel).copied() == Some(norm) {
            return Ok(());
        }
        guard.insert(channel, norm);
    }
    state
        .stream_herdr
        .send_frame(Frame::resize(channel, norm.0, norm.1))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn focus_terminal(
    state: State<'_, AppState>,
    channel: u32,
    focused: bool,
) -> Result<(), String> {
    {
        let mut guard = state.attach.last_focus.lock().await;
        if guard.get(&channel).copied() == Some(focused) {
            return Ok(());
        }
        guard.insert(channel, focused);
    }
    state
        .stream_herdr
        .send_frame(Frame::focus(channel, focused))
        .await
        .map_err(|e| e.to_string())
}

/// Sends a lightweight 1-column resize nudge (`cols-1 -> cols`) to force interactive TUIs
/// (Codex/Claude/Gemini) to repaint if an initial attach replayed zero bytes.
#[tauri::command]
pub async fn nudge_terminal_redraw(
    state: State<'_, AppState>,
    channel: u32,
) -> Result<(), String> {
    let size_opt = state.attach.last_sizes.lock().await.get(&channel).copied();
    let Some((cols, rows)) = size_opt else {
        return Ok(());
    };
    let nudge_cols = cols.saturating_sub(1).max(20);
    let _ = state
        .stream_herdr
        .send_frame(Frame::resize(channel, nudge_cols, rows))
        .await;
    tokio::time::sleep(Duration::from_millis(60)).await;
    if state.attach.address_for_channel(channel).await.is_some() {
        let _ = state
            .stream_herdr
            .send_frame(Frame::resize(channel, cols, rows))
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{classify_terminal_input_kind, TerminalInputKind};

    #[test]
    fn classifies_duplicate_focus_and_automatic_query_replies() {
        assert_eq!(
            classify_terminal_input_kind("\x1b[I"),
            TerminalInputKind::DropDuplicateFocus
        );
        assert_eq!(
            classify_terminal_input_kind("\x1b[O"),
            TerminalInputKind::DropDuplicateFocus
        );
        assert_eq!(
            classify_terminal_input_kind("\x1b[I\x1b[O"),
            TerminalInputKind::DropDuplicateFocus
        );

        for reply in [
            "\x1b[0n",
            "\x1b[12;34R",
            "\x1b[?1;1R",
            "\x1b[?1;2c",
            "\x1b[>0;276;0c",
            "\x1b[?2026;2$y",
            "\x1b[4;720;1280t",
            "\x1b[6;16;8t",
            "\x1b[8;40;120t",
            "\x1b]10;rgb:eeee/f2f2/ffff\x07",
            "\x1b]11;rgb:0e0e/1313/2222\x1b\\",
            "\x1bP1$r0m\x1b\\",
        ] {
            assert_eq!(
                classify_terminal_input_kind(reply),
                TerminalInputKind::AutomaticReply,
                "expected AutomaticReply for {:?}",
                reply
            );
        }
    }

    #[test]
    fn drops_unpressed_mouse_hover_sequences_while_preserving_clicks_drags_and_wheel() {
        for hover in [
            "\x1b[<35;10;20M",
            "\x1b[<39;10;20M",
            "\x1b[<51;10;20M",
            "\x1b[<63;10;20M",
            "\x1b[<35;10;20M\x1b[<35;11;20M",
            "\x1b[MC!!",
            "\x1b[MG!!",
        ] {
            assert_eq!(
                classify_terminal_input_kind(hover),
                TerminalInputKind::DropMouseHover,
                "expected DropMouseHover for {:?}",
                hover
            );
        }

        for preserve in [
            "\x1b[<0;12;34M",
            "\x1b[<0;12;34m",
            "\x1b[<35;10;20m",
            "\x1b[<32;12;34M",
            "\x1b[<33;12;34M",
            "\x1b[<34;12;34M",
            "\x1b[<64;10;20M",
            "\x1b[<65;10;20M",
            "\x1b[M@!!",
            "\x1b[<35;10;20Ma",
        ] {
            assert_eq!(
                classify_terminal_input_kind(preserve),
                TerminalInputKind::User,
                "expected User for {:?}",
                preserve
            );
        }
    }

    #[test]
    fn preserves_all_user_keystrokes_navigation_ime_and_pastes() {
        for input in [
            "a",
            "안녕하세요",
            "\r",
            "\x03",
            "\x1b",
            "\x1b[A",
            "\x1b[B",
            "\x1b[C",
            "\x1b[D",
            "\x1b[13;2u",
            "\x1b[200~hello world\x1b[201~",
            "\x1b[<0;12;34M",
            "\x1bOP",
        ] {
            assert_eq!(
                classify_terminal_input_kind(input),
                TerminalInputKind::User,
                "expected User for {:?}",
                input
            );
        }
    }
}
