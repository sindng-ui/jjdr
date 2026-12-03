use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::json;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{mpsc, Mutex};

use crate::herdr::client::{HerdrClient, HerdrError};
use crate::herdr::protocol::{Frame, FrameKind};
use crate::herdr::types::AttachResult;
use crate::AppState;

pub const TERM_CLOSED_EVENT: &str = "jjdr:term-closed";
/// Number of scrollback history lines requested from `herdr-core` on `terminal.attach`.
/// With binary Channels, 16MB early-frame buffering, 100ms switch debounce, and generation cancellation,
/// 20,000 lines restores long AI CLI sessions up to the daemon's buffer limit while keeping tab switches snappy.
pub const ATTACH_HISTORY_LINES: u32 = 20_000;
const INITIAL_BURST_CHUNK_LIMIT: usize = 262_144;
const STEADY_STREAM_CHUNK_LIMIT: usize = 16_384;

#[derive(Debug, Clone, Serialize)]
pub struct TermClosedEvent {
    pub channel: u32,
    pub address: String,
}

pub struct AttachManager {
    active_channels: Mutex<HashMap<u32, String>>,
    credit_txs: Mutex<HashMap<u32, mpsc::UnboundedSender<u32>>>,
    last_sizes: Mutex<HashMap<u32, (u16, u16)>>,
    last_focus: Mutex<HashMap<u32, bool>>,
    typed_prompt_chars: Mutex<HashMap<u32, usize>>,
    generation: AtomicU64,
}

impl AttachManager {
    pub fn new() -> Self {
        Self {
            active_channels: Mutex::new(HashMap::new()),
            credit_txs: Mutex::new(HashMap::new()),
            last_sizes: Mutex::new(HashMap::new()),
            last_focus: Mutex::new(HashMap::new()),
            typed_prompt_chars: Mutex::new(HashMap::new()),
            generation: AtomicU64::new(0),
        }
    }

    pub fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Lazily connect the dedicated stream pipe (`hc connect`) so heavy terminal output
    /// never head-of-line blocks control RPCs (`events.subscribe`, `terminal.list`, `doc.set`).
    pub async fn ensure_stream_connected(
        &self,
        stream_client: &Arc<HerdrClient>,
        control_client: &Arc<HerdrClient>,
    ) -> Result<(), String> {
        if stream_client.is_connected().await {
            return Ok(());
        }
        if control_client.is_connected().await {
            stream_client
                .connect_fast()
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        } else {
            stream_client
                .connect()
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
    }

    /// Synchronously detach all channels (used on app exit / reconnect).
    pub async fn detach_all(&self, client: &Arc<HerdrClient>) {
        let channels = self.take_all_channels().await;
        for ch in channels {
            let _ = client.send_frame(Frame::close(ch)).await;
            client.unregister_channel(ch).await;
        }
    }

    /// Non-blocking detach so switching cards rapidly never stalls on closing old channels.
    pub async fn detach_all_background(&self, client: &Arc<HerdrClient>) {
        let channels = self.take_all_channels().await;
        if channels.is_empty() {
            return;
        }
        let client_bg = client.clone();
        tokio::spawn(async move {
            for ch in channels {
                let _ = client_bg.send_frame(Frame::close(ch)).await;
                client_bg.unregister_channel(ch).await;
            }
        });
    }

    async fn take_all_channels(&self) -> Vec<u32> {
        let mut guard = self.active_channels.lock().await;
        let keys: Vec<u32> = guard.keys().copied().collect();
        guard.clear();
        drop(guard);
        self.credit_txs.lock().await.clear();
        self.last_sizes.lock().await.clear();
        self.last_focus.lock().await.clear();
        self.typed_prompt_chars.lock().await.clear();
        keys
    }

    pub async fn detach(&self, client: &Arc<HerdrClient>, channel: u32) {
        self.active_channels.lock().await.remove(&channel);
        self.credit_txs.lock().await.remove(&channel);
        self.last_sizes.lock().await.remove(&channel);
        self.last_focus.lock().await.remove(&channel);
        self.typed_prompt_chars.lock().await.remove(&channel);
        let client_bg = client.clone();
        tokio::spawn(async move {
            let _ = client_bg.send_frame(Frame::close(channel)).await;
            client_bg.unregister_channel(channel).await;
        });
    }

    pub async fn acknowledge_bytes(&self, channel: u32, bytes: u32) {
        if bytes == 0 {
            return;
        }
        if let Some(tx) = self.credit_txs.lock().await.get(&channel).cloned() {
            let _ = tx.send(bytes);
        }
    }

    pub async fn address_for_channel(&self, channel: u32) -> Option<String> {
        self.active_channels.lock().await.get(&channel).cloned()
    }
}

#[tauri::command]
pub async fn attach_terminal(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    cols: u16,
    rows: u16,
    keep_existing: Option<bool>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<AttachResult, String> {
    let my_gen = state.attach.next_generation();
    let stream_client = state.stream_herdr.clone();

    if !keep_existing.unwrap_or(false) {
        state.attach.detach_all_background(&stream_client).await;
    }

    state
        .attach
        .ensure_stream_connected(&stream_client, &state.herdr)
        .await?;

    let norm_cols = cols.max(20);
    let norm_rows = rows.max(5);
    let attach_params = json!({
        "terminal": address,
        "cols": norm_cols,
        "rows": norm_rows,
        "history": ATTACH_HISTORY_LINES,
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

    // Drop stale attach if the user already flipped to a newer card.
    if !keep_existing.unwrap_or(false) && state.attach.current_generation() != my_gen {
        let client_bg = stream_client.clone();
        tokio::spawn(async move {
            let _ = client_bg.send_frame(Frame::close(channel)).await;
            client_bg.unregister_channel(channel).await;
        });
        return Ok(attach_res);
    }

    let mut rx = stream_client
        .register_channel(channel)
        .await
        .map_err(|e| e.to_string())?;

    let (credit_tx, mut credit_rx) = mpsc::unbounded_channel::<u32>();
    state
        .attach
        .active_channels
        .lock()
        .await
        .insert(channel, address.clone());
    state
        .attach
        .credit_txs
        .lock()
        .await
        .insert(channel, credit_tx);
    state
        .attach
        .last_sizes
        .lock()
        .await
        .insert(channel, (norm_cols, norm_rows));

    let client = stream_client;
    let attach_mgr = state.attach.clone();
    let addr_clone = address.clone();
    tokio::spawn(async move {
        let mut buf = Vec::<u8>::with_capacity(16384);
        let mut pending_credit: u32 = 0;
        let mut in_flight_bytes: u32 = 0;
        let started_at = tokio::time::Instant::now();
        let mut first_paint_done = false;
        let mut flush_deadline: Option<tokio::time::Instant> = None;
        let mut credit_deadline: Option<tokio::time::Instant> = None;

        loop {
            tokio::select! {
                maybe_frame = rx.recv() => {
                    match maybe_frame {
                        Some(frame) => match frame.kind {
                            FrameKind::Data => {
                                in_flight_bytes = in_flight_bytes.saturating_add(frame.payload.len() as u32);
                                buf.extend_from_slice(&frame.payload);
                                // Coalesce initial screen + scrollback dump into minimal chunks so tabs swap without scrolling flash
                                let chunk_limit = if first_paint_done {
                                    STEADY_STREAM_CHUNK_LIMIT
                                } else {
                                    INITIAL_BURST_CHUNK_LIMIT
                                };
                                if buf.len() >= chunk_limit {
                                    if !send_binary_chunk(&on_data, &mut buf) {
                                        break;
                                    }
                                    first_paint_done = true;
                                }
                                if !buf.is_empty() {
                                    if flush_deadline.is_none() {
                                        let delay = if first_paint_done {
                                            Duration::from_millis(16)
                                        } else {
                                            let target = started_at + Duration::from_millis(32);
                                            let now = tokio::time::Instant::now();
                                            if target > now { target - now } else { Duration::from_millis(16) }
                                        };
                                        flush_deadline = Some(tokio::time::Instant::now() + delay);
                                    }
                                } else {
                                    flush_deadline = None;
                                }
                            }
                            FrameKind::Close => {
                                if !buf.is_empty() {
                                    let _ = send_binary_chunk(&on_data, &mut buf);
                                }
                                let _ = app.emit_to("main", TERM_CLOSED_EVENT, TermClosedEvent { channel, address: addr_clone.clone() });
                                break;
                            }
                            _ => {}
                        },
                        None => {
                            if !buf.is_empty() {
                                let _ = send_binary_chunk(&on_data, &mut buf);
                            }
                            let _ = app.emit_to("main", TERM_CLOSED_EVENT, TermClosedEvent { channel, address: addr_clone.clone() });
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
                                credit_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(32));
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
                        // Allow up to 32ms for initial screen burst to coalesce into a single paint
                        if first_paint_done || started_at.elapsed() >= Duration::from_millis(32) {
                            if !send_binary_chunk(&on_data, &mut buf) {
                                break;
                            }
                            first_paint_done = true;
                        } else {
                            flush_deadline = Some(started_at + Duration::from_millis(32));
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
        attach_mgr.credit_txs.lock().await.remove(&channel);
        client.unregister_channel(channel).await;
    });

    Ok(attach_res)
}

fn send_binary_chunk(on_data: &Channel<InvokeResponseBody>, buf: &mut Vec<u8>) -> bool {
    let payload = std::mem::take(buf);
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

#[tauri::command]
pub async fn write_terminal_input(
    state: State<'_, AppState>,
    channel: u32,
    data: String,
) -> Result<(), String> {
    let has_enter = data.contains('\r') || data.contains('\n');
    let has_ctrl_c = data.contains('\x03');
    let has_ctrl_u = data.contains('\x15');
    // Standalone Esc only (ignore ANSI escape sequences like arrow keys `\x1b[A`)
    let is_standalone_esc = data == "\x1b";

    // Track whether printable characters were typed/pasted before Enter (ignores ANSI sequences)
    let unwrapped = data
        .strip_prefix("\x1b[200~")
        .map(|s| s.strip_suffix("\x1b[201~").unwrap_or(s))
        .unwrap_or_else(|| if data.starts_with('\x1b') { "" } else { data.as_str() });
    let mut submitted_non_empty_prompt = false;
    {
        let mut typed = state.attach.typed_prompt_chars.lock().await;
        let count = typed.entry(channel).or_insert(0);
        if has_ctrl_c || has_ctrl_u {
            *count = 0;
        } else {
            for ch in unwrapped.chars() {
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

    state
        .stream_herdr
        .send_frame(Frame::data(channel, data.into_bytes()))
        .await
        .map_err(|e| e.to_string())?;
    if has_enter || has_ctrl_c || is_standalone_esc {
        if let Some(addr) = state.attach.address_for_channel(channel).await {
            if has_ctrl_c {
                state.hub.notify_gemini_user_interrupted(&addr, false).await;
            } else if is_standalone_esc {
                state.hub.notify_gemini_user_interrupted(&addr, true).await;
            } else if has_enter {
                state.hub.notify_gemini_user_approved(&addr).await;
                if submitted_non_empty_prompt {
                    state.hub.notify_gemini_user_prompt_submitted(&addr).await;
                }
            }
        }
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
