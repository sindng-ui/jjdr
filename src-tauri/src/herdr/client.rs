use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot, Mutex, RwLock};
use tracing::{debug, info, warn};

use super::protocol::{read_frame, write_frame, Frame, FrameKind, RPC_CHANNEL};
use super::types::{HelloResult, HerdrHealth};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Error)]
pub enum HerdrError {
    #[error("hc binary not found in PATH")]
    HcNotFound,
    #[error("not connected to herdr-core")]
    NotConnected,
    #[error("RPC error ({code}): {message}")]
    Rpc {
        code: i64,
        message: String,
        kind: Option<String>,
        hint: Option<String>,
    },
    #[error("request timed out")]
    Timeout,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
}

const MAX_EARLY_CHANNELS: usize = 16;
const MAX_EARLY_FRAMES_PER_CHANNEL: usize = 4_096;
const MAX_EARLY_BYTES_PER_CHANNEL: usize = 4 * 1024 * 1024;
const MAX_TOTAL_EARLY_BYTES: usize = 8 * 1024 * 1024;
const EARLY_FRAME_TTL: Duration = Duration::from_secs(10);

type PendingRpcMap = std::sync::Mutex<HashMap<u64, oneshot::Sender<Result<Value, HerdrError>>>>;

/// RAII guard that synchronously removes a pending RPC waiter if `HerdrClient::call()` is cancelled
/// or timed out by an outer `tokio::time::timeout` (e.g., `preview.rs` 1.5s timeout).
struct PendingRpcGuard {
    pending: Arc<PendingRpcMap>,
    id: u64,
    active: bool,
}

impl PendingRpcGuard {
    fn new(pending: Arc<PendingRpcMap>, id: u64) -> Self {
        Self {
            pending,
            id,
            active: true,
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for PendingRpcGuard {
    fn drop(&mut self) {
        if self.active {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&self.id);
            }
        }
    }
}

#[derive(Default)]
struct EarlyFrameBuffer {
    pending: HashMap<u32, Vec<Frame>>,
    pending_bytes: HashMap<u32, usize>,
    pending_since: HashMap<u32, Instant>,
    total_pending_bytes: usize,
    closed: VecDeque<u32>,
}

impl EarlyFrameBuffer {
    fn prune_expired(&mut self, now: Instant) {
        let expired: Vec<u32> = self
            .pending_since
            .iter()
            .filter(|(_, &since)| now.saturating_duration_since(since) >= EARLY_FRAME_TTL)
            .map(|(&ch, _)| ch)
            .collect();
        for ch in expired {
            self.pending.remove(&ch);
            self.pending_since.remove(&ch);
            if let Some(bytes) = self.pending_bytes.remove(&ch) {
                self.total_pending_bytes = self.total_pending_bytes.saturating_sub(bytes);
            }
        }
    }

    fn push_frame(&mut self, frame: Frame, now: Instant) {
        self.prune_expired(now);
        let ch = frame.channel;
        if self.closed.contains(&ch) {
            return;
        }
        if !self.pending.contains_key(&ch) && self.pending.len() >= MAX_EARLY_CHANNELS {
            return;
        }
        let frame_len = frame.payload.len();
        let used_bytes = self.pending_bytes.get(&ch).copied().unwrap_or(0);
        if used_bytes.saturating_add(frame_len) > MAX_EARLY_BYTES_PER_CHANNEL
            || self.total_pending_bytes.saturating_add(frame_len) > MAX_TOTAL_EARLY_BYTES
        {
            return;
        }
        let entry = self.pending.entry(ch).or_default();
        if entry.len() >= MAX_EARLY_FRAMES_PER_CHANNEL {
            return;
        }
        entry.push(frame);
        self.pending_since.entry(ch).or_insert(now);
        self.pending_bytes
            .insert(ch, used_bytes.saturating_add(frame_len));
        self.total_pending_bytes = self.total_pending_bytes.saturating_add(frame_len);
    }

    fn take_channel(&mut self, ch: u32, now: Instant) -> Option<Vec<Frame>> {
        self.prune_expired(now);
        self.closed.retain(|&c| c != ch);
        self.pending_since.remove(&ch);
        if let Some(bytes) = self.pending_bytes.remove(&ch) {
            self.total_pending_bytes = self.total_pending_bytes.saturating_sub(bytes);
        }
        self.pending.remove(&ch)
    }

    fn remove_and_mark_closed(&mut self, ch: u32) {
        self.pending.remove(&ch);
        self.pending_since.remove(&ch);
        if let Some(bytes) = self.pending_bytes.remove(&ch) {
            self.total_pending_bytes = self.total_pending_bytes.saturating_sub(bytes);
        }
        if !self.closed.contains(&ch) {
            if self.closed.len() >= 64 {
                self.closed.pop_front();
            }
            self.closed.push_back(ch);
        }
    }

    fn clear_all(&mut self) {
        self.pending.clear();
        self.pending_bytes.clear();
        self.pending_since.clear();
        self.total_pending_bytes = 0;
        self.closed.clear();
    }
}

struct ActiveConnection {
    tx: mpsc::UnboundedSender<Frame>,
    data_tx: mpsc::UnboundedSender<Frame>,
    pending: Arc<PendingRpcMap>,
    channels: Arc<RwLock<HashMap<u32, (u64, mpsc::UnboundedSender<Frame>)>>>,
    early_frames: Arc<Mutex<EarlyFrameBuffer>>,
    child: Arc<Mutex<Option<Child>>>,
}

pub struct HerdrClient {
    conn: Arc<RwLock<Option<Arc<ActiveConnection>>>>,
    next_id: AtomicU64,
    health: RwLock<HerdrHealth>,
    connect_lock: Mutex<()>,
}

impl HerdrClient {
    pub fn new() -> Self {
        Self {
            conn: Arc::new(RwLock::new(None)),
            next_id: AtomicU64::new(1),
            health: RwLock::new(HerdrHealth::default()),
            connect_lock: Mutex::new(()),
        }
    }

    pub async fn health(&self) -> HerdrHealth {
        self.health.read().await.clone()
    }

    pub async fn is_connected(&self) -> bool {
        self.conn.read().await.is_some()
    }

    /// Check whether `hc` exists and attempt to ensure herdr-core daemon is running.
    pub async fn ensure_daemon(&self) -> Result<(), HerdrError> {
        let mut status_cmd = build_hc_command();
        status_cmd.args(["server", "status", "--json"]).kill_on_drop(true);
        let output = match tokio::time::timeout(Duration::from_secs(10), status_cmd.output()).await
        {
            Ok(Ok(out)) => out,
            Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => {
                self.set_health(HerdrHealth {
                    connected: false,
                    hc_found: false,
                    error: Some("hc CLI was not found in PATH.".into()),
                    hint: Some("Install herdr-core so `hc` is available in PATH.".into()),
                    ..Default::default()
                })
                .await;
                return Err(HerdrError::HcNotFound);
            }
            Ok(Err(err)) => return Err(HerdrError::Io(err)),
            Err(_) => return Err(HerdrError::Timeout),
        };

        if output.status.success() {
            return Ok(());
        }

        // Daemon might not be running yet; try starting it cleanly once.
        let stderr_text = String::from_utf8_lossy(&output.stderr).to_string();
        if stderr_text.contains("os error 5") || stderr_text.contains("elevated") {
            self.set_health(HerdrHealth {
                connected: false,
                hc_found: true,
                error: Some("Cannot access herdr-core pipe (permission/elevation mismatch).".into()),
                hint: Some(
                    "Ensure herdr-core and jjdr run under the same Windows privilege level."
                        .into(),
                ),
                ..Default::default()
            })
            .await;
            return Err(HerdrError::Protocol(stderr_text));
        }

        info!("herdr-core daemon not active; attempting `hc server start`");
        let mut start_cmd = build_hc_command();
        start_cmd.args(["server", "start"]).kill_on_drop(true);
        let _ = tokio::time::timeout(Duration::from_secs(10), start_cmd.output()).await;
        Ok(())
    }

    pub async fn connect(&self) -> Result<HelloResult, HerdrError> {
        self.connect_inner(true).await
    }

    /// Connect without spawning `hc server status` when another client already verified the daemon.
    pub async fn connect_fast(&self) -> Result<HelloResult, HerdrError> {
        match self.connect_inner(false).await {
            Ok(hello) => Ok(hello),
            Err(_) => self.connect_inner(true).await,
        }
    }

    async fn connect_inner(&self, check_daemon: bool) -> Result<HelloResult, HerdrError> {
        let _guard = self.connect_lock.lock().await;
        self.disconnect_inner().await;

        if check_daemon {
            self.ensure_daemon().await?;
        }

        let mut cmd = build_hc_command();
        cmd.args(["connect"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(HerdrError::HcNotFound);
            }
            Err(e) => return Err(HerdrError::Io(e)),
        };

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| HerdrError::Protocol("missing hc stdin".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HerdrError::Protocol("missing hc stdout".into()))?;
        let stderr = child.stderr.take();

        if let Some(err_stream) = stderr {
            tokio::spawn(async move {
                let mut reader = BufReader::new(err_stream);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    debug!("hc connect stderr: {}", line.trim());
                    line.clear();
                }
            });
        }

        // Plain-mode handshake requesting switch to framed binary mode.
        let hello_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let hello_req = json!({
            "jsonrpc": "2.0",
            "id": hello_id,
            "method": "hello",
            "params": {
                "framed": true
            }
        });
        let mut req_line = serde_json::to_string(&hello_req)?;
        req_line.push('\n');
        stdin.write_all(req_line.as_bytes()).await?;
        stdin.flush().await?;

        let mut buf_stdout = BufReader::new(stdout);
        let mut reply_line = String::new();
        let read_res = tokio::time::timeout(
            Duration::from_secs(8),
            buf_stdout.read_line(&mut reply_line),
        )
        .await;

        match read_res {
            Ok(Ok(0)) => {
                let _ = child.kill().await;
                let msg = "hc connect closed before hello reply".to_string();
                self.set_disconnected_error(msg.clone(), None).await;
                return Err(HerdrError::Protocol(msg));
            }
            Ok(Ok(_)) => {}
            Ok(Err(e)) => {
                let _ = child.kill().await;
                self.set_disconnected_error(e.to_string(), None).await;
                return Err(HerdrError::Io(e));
            }
            Err(_) => {
                let _ = child.kill().await;
                let msg = "Timed out waiting for herdr-core hello handshake".to_string();
                self.set_disconnected_error(msg.clone(), None).await;
                return Err(HerdrError::Timeout);
            }
        }

        let reply_val: Value = serde_json::from_str(reply_line.trim())?;
        if let Some(err) = reply_val.get("error") {
            let _ = child.kill().await;
            let parsed = parse_rpc_error(err);
            self.set_disconnected_error(parsed.to_string(), None).await;
            return Err(parsed);
        }

        let hello: HelloResult = serde_json::from_value(
            reply_val
                .get("result")
                .cloned()
                .ok_or_else(|| HerdrError::Protocol("missing hello result".into()))?,
        )?;

        if !hello.framed {
            let _ = child.kill().await;
            let msg = "herdr-core declined framed mode".to_string();
            self.set_disconnected_error(msg.clone(), None).await;
            return Err(HerdrError::Protocol(msg));
        }

        let (tx, mut ctrl_rx) = mpsc::unbounded_channel::<Frame>();
        let (data_tx, mut data_rx) = mpsc::unbounded_channel::<Frame>();
        let pending: Arc<PendingRpcMap> = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let channels: Arc<RwLock<HashMap<u32, (u64, mpsc::UnboundedSender<Frame>)>>> =
            Arc::new(RwLock::new(HashMap::new()));
        let early_frames: Arc<Mutex<EarlyFrameBuffer>> =
            Arc::new(Mutex::new(EarlyFrameBuffer::default()));
        let child_arc = Arc::new(Mutex::new(Some(child)));

        let active = Arc::new(ActiveConnection {
            tx,
            data_tx,
            pending: pending.clone(),
            channels: channels.clone(),
            early_frames: early_frames.clone(),
            child: child_arc.clone(),
        });

        // Writer loop: prioritize control frames (Credit/Resize/Focus/Close/RPC) over bulk PTY Data
        // so large clipboard pastes never head-of-line block output backpressure credits.
        tokio::spawn(async move {
            loop {
                let next_frame = tokio::select! {
                    biased;
                    ctrl = ctrl_rx.recv() => match ctrl {
                        Some(f) => Some(f),
                        None => data_rx.recv().await,
                    },
                    data = data_rx.recv() => match data {
                        Some(f) => Some(f),
                        None => ctrl_rx.recv().await,
                    },
                };
                let Some(frame) = next_frame else {
                    break;
                };
                if let Err(err) = write_frame(&mut stdin, &frame).await {
                    warn!("herdr framed writer ended: {}", err);
                    break;
                }
            }
        });

        // Reader loop
        let pending_r = pending.clone();
        let channels_r = channels.clone();
        let early_r = early_frames.clone();
        let conn_r = self.conn.clone();
        let active_r = active.clone();
        tokio::spawn(async move {
            loop {
                match read_frame(&mut buf_stdout).await {
                    Ok(frame) => {
                        if frame.channel == RPC_CHANNEL && frame.kind == FrameKind::Data {
                            handle_rpc_frame(&pending_r, &frame.payload).await;
                        } else {
                            // Hold channels.read across early_r.lock so register_channel (channels.write -> early_r.lock) is atomic.
                            let ch_guard = channels_r.read().await;
                            if let Some((_, ch_tx)) = ch_guard.get(&frame.channel) {
                                let _ = ch_tx.send(frame);
                            } else {
                                let mut early = early_r.lock().await;
                                early.push_frame(frame, Instant::now());
                            }
                        }
                    }
                    Err(err) => {
                        warn!("herdr framed reader ended: {}", err);
                        break;
                    }
                }
            }
            // Clear the active connection slot if this reader still owns it so subsequent
            // attach/RPC calls immediately detect disconnect and reconnect cleanly.
            {
                let mut conn_guard = conn_r.write().await;
                if let Some(current) = conn_guard.as_ref() {
                    if Arc::ptr_eq(current, &active_r) {
                        *conn_guard = None;
                    }
                }
            }
            // Explicitly kill the child process if still alive so broken pipes never leave orphan `hc connect`.
            {
                let mut child_guard = active_r.child.lock().await;
                if let Some(mut c) = child_guard.take() {
                    let _ = c.kill().await;
                }
            }
            // Wake up any awaiting RPC calls with disconnect error
            if let Ok(mut map) = pending_r.lock() {
                for (_, waiter) in map.drain() {
                    let _ = waiter.send(Err(HerdrError::NotConnected));
                }
            }
            channels_r.write().await.clear();
            let mut early = early_r.lock().await;
            early.clear_all();
        });

        *self.conn.write().await = Some(active);
        self.set_health(HerdrHealth {
            connected: true,
            hc_found: true,
            version: Some(hello.version.clone()),
            core_name: Some(hello.core.name.clone()),
            error: None,
            hint: None,
        })
        .await;

        info!(
            "Connected to herdr-core {} (core={})",
            hello.version, hello.core.name
        );
        Ok(hello)
    }

    pub async fn call(&self, method: &str, params: Value) -> Result<Value, HerdrError> {
        self.call_with_timeout(method, params, Duration::from_secs(20))
            .await
    }

    pub async fn call_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, HerdrError> {
        let active = self
            .conn
            .read()
            .await
            .clone()
            .ok_or(HerdrError::NotConnected)?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        let bytes = serde_json::to_vec(&req)?;

        let (resp_tx, resp_rx) = oneshot::channel();
        if let Ok(mut map) = active.pending.lock() {
            map.insert(id, resp_tx);
        }
        let mut guard = PendingRpcGuard::new(Arc::clone(&active.pending), id);

        if active.tx.send(Frame::data(RPC_CHANNEL, bytes)).is_err() {
            return Err(HerdrError::NotConnected);
        }

        match tokio::time::timeout(timeout, resp_rx).await {
            Ok(Ok(res)) => {
                guard.disarm();
                res
            }
            Ok(Err(_)) => {
                guard.disarm();
                Err(HerdrError::NotConnected)
            }
            Err(_) => Err(HerdrError::Timeout),
        }
    }

    pub async fn send_frame(&self, frame: Frame) -> Result<(), HerdrError> {
        let active = self
            .conn
            .read()
            .await
            .clone()
            .ok_or(HerdrError::NotConnected)?;
        let is_bulk_data = is_bulk_data_frame(&frame);
        let target_tx = if is_bulk_data {
            &active.data_tx
        } else {
            &active.tx
        };
        target_tx
            .send(frame)
            .map_err(|_| HerdrError::NotConnected)
    }

    /// Clear stale closed-channel hints before invoking `terminal.attach` so if `herdr-core`
    /// reuses a recently detached channel ID, early initial-screen frames arriving before
    /// `register_channel` are buffered instead of silently dropped.
    pub async fn prepare_for_attach(&self) {
        if let Some(active) = self.conn.read().await.clone() {
            let mut early = active.early_frames.lock().await;
            early.prune_expired(Instant::now());
            early.closed.clear();
        }
    }

    pub async fn register_channel(
        &self,
        channel: u32,
    ) -> Result<mpsc::UnboundedReceiver<Frame>, HerdrError> {
        self.register_channel_with_token(channel, 0).await
    }

    pub async fn register_channel_with_token(
        &self,
        channel: u32,
        token: u64,
    ) -> Result<mpsc::UnboundedReceiver<Frame>, HerdrError> {
        let active = self
            .conn
            .read()
            .await
            .clone()
            .ok_or(HerdrError::NotConnected)?;
        let (tx, rx) = mpsc::unbounded_channel();
        // Hold channels.write across early_frames flush + insert so no frame slips between them.
        let mut ch_guard = active.channels.write().await;
        let buffered = {
            let mut early = active.early_frames.lock().await;
            early.take_channel(channel, Instant::now())
        };
        if let Some(frames) = buffered {
            for f in frames {
                let _ = tx.send(f);
            }
        }
        ch_guard.insert(channel, (token, tx));
        Ok(rx)
    }

    pub async fn unregister_channel(&self, channel: u32) {
        if let Some(active) = self.conn.read().await.clone() {
            active.channels.write().await.remove(&channel);
            let mut early = active.early_frames.lock().await;
            early.remove_and_mark_closed(channel);
        }
    }

    /// Unregister a channel only if it is still owned by `token`.
    /// Prevents a finishing old attach task from evicting a newer attach that reused the same channel ID.
    pub async fn unregister_channel_if_token(&self, channel: u32, token: u64) {
        if let Some(active) = self.conn.read().await.clone() {
            let mut ch_guard = active.channels.write().await;
            let matches_owner = ch_guard
                .get(&channel)
                .map(|(cur_tok, _)| *cur_tok == token)
                .unwrap_or(false);
            if !matches_owner {
                return;
            }
            ch_guard.remove(&channel);
            let mut early = active.early_frames.lock().await;
            early.remove_and_mark_closed(channel);
        }
    }

    /// Gracefully disconnect only our `hc connect` bridge so herdr-core and all AI sessions keep running.
    pub async fn disconnect(&self) {
        let _guard = self.connect_lock.lock().await;
        self.disconnect_inner().await;
    }

    async fn disconnect_inner(&self) {
        let prev = self.conn.write().await.take();
        if let Some(active) = prev {
            active.channels.write().await.clear();
            let mut child_guard = active.child.lock().await;
            if let Some(mut c) = child_guard.take() {
                let _ = c.kill().await;
            }
        }
    }

    pub async fn set_disconnected_error(&self, error: String, hint: Option<String>) {
        let mut h = self.health.write().await;
        h.connected = false;
        h.error = Some(error);
        h.hint = hint;
    }

    async fn set_health(&self, health: HerdrHealth) {
        *self.health.write().await = health;
    }
}

async fn handle_rpc_frame(
    pending: &Arc<PendingRpcMap>,
    payload: &[u8],
) {
    let val: Value = match serde_json::from_slice(payload) {
        Ok(v) => v,
        Err(err) => {
            warn!("failed to parse RPC frame JSON: {}", err);
            return;
        }
    };

    if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
        let waiter = pending.lock().ok().and_then(|mut map| map.remove(&id));
        if let Some(tx) = waiter {
            if let Some(err_obj) = val.get("error") {
                let _ = tx.send(Err(parse_rpc_error(err_obj)));
            } else {
                let result = val.get("result").cloned().unwrap_or(Value::Null);
                let _ = tx.send(Ok(result));
            }
        }
    }
}

fn parse_rpc_error(err: &Value) -> HerdrError {
    let code = err.get("code").and_then(|v| v.as_i64()).unwrap_or(-32000);
    let message = err
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown RPC error")
        .to_string();
    let kind = err
        .get("data")
        .and_then(|d| d.get("kind"))
        .and_then(|v| v.as_str())
        .map(String::from);
    let hint = err
        .get("data")
        .and_then(|d| d.get("hint"))
        .and_then(|v| v.as_str())
        .map(String::from);
    HerdrError::Rpc {
        code,
        message,
        kind,
        hint,
    }
}

pub fn build_hc_command() -> Command {
    let mut cmd = Command::new("hc");
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Data frames at or below this size (interactive keystrokes, IME syllables, short
/// escape sequences) share the high-priority control queue so typing never starves
/// behind credit/resize/focus traffic or large pastes.
pub(crate) const BULK_DATA_THRESHOLD_BYTES: usize = 512;

pub(crate) fn is_bulk_data_frame(frame: &Frame) -> bool {
    frame.kind == FrameKind::Data
        && frame.channel != RPC_CHANNEL
        && frame.payload.len() > BULK_DATA_THRESHOLD_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_frame_buffer_enforces_global_cap_and_ttl_eviction() {
        let mut buf = EarlyFrameBuffer::default();
        let t0 = Instant::now();

        // Fill up to global 8 MiB ceiling across 3 channels (3 MiB + 3 MiB + 2 MiB = 8 MiB)
        buf.push_frame(Frame::data(1, vec![0u8; 3 * 1024 * 1024]), t0);
        buf.push_frame(Frame::data(2, vec![0u8; 3 * 1024 * 1024]), t0);
        buf.push_frame(Frame::data(3, vec![0u8; 2 * 1024 * 1024]), t0);
        assert_eq!(buf.total_pending_bytes, 8 * 1024 * 1024);

        // Additional frame exceeding 8 MiB global cap is rejected (never grows to 512 MiB)
        buf.push_frame(Frame::data(4, vec![0u8; 1024]), t0);
        assert!(!buf.pending.contains_key(&4));
        assert_eq!(buf.total_pending_bytes, 8 * 1024 * 1024);

        // After 10s TTL elapses, stale channels are evicted automatically and new channels succeed
        let t_later = t0 + EARLY_FRAME_TTL + Duration::from_millis(1);
        buf.push_frame(Frame::data(4, vec![1u8; 2048]), t_later);
        assert!(buf.pending.contains_key(&4));
        assert!(!buf.pending.contains_key(&1));
        assert_eq!(buf.total_pending_bytes, 2048);

        // Taking channel drains frames and zeroes total_pending_bytes
        let drained = buf.take_channel(4, t_later).expect("frames for ch 4");
        assert_eq!(drained.len(), 1);
        assert_eq!(buf.total_pending_bytes, 0);
    }

    #[test]
    fn pending_rpc_guard_removes_entry_synchronously_on_drop() {
        let map: Arc<PendingRpcMap> = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let (tx, _rx) = oneshot::channel();
        map.lock().unwrap().insert(42, tx);
        {
            let _guard = PendingRpcGuard::new(Arc::clone(&map), 42);
            assert!(map.lock().unwrap().contains_key(&42));
        }
        assert!(!map.lock().unwrap().contains_key(&42));

        // Disarmed guard leaves entry untouched (handled by normal response path)
        let (tx2, _rx2) = oneshot::channel();
        map.lock().unwrap().insert(99, tx2);
        {
            let mut guard = PendingRpcGuard::new(Arc::clone(&map), 99);
            guard.disarm();
        }
        assert!(map.lock().unwrap().contains_key(&99));
    }

    #[test]
    fn interactive_keystrokes_bypass_bulk_data_queue_while_large_pastes_use_it() {
        let ascii_key = Frame::data(7, vec![b'a']);
        assert!(!is_bulk_data_frame(&ascii_key));

        let hangul_syllable = Frame::data(7, "한글입력".as_bytes().to_vec());
        assert!(!is_bulk_data_frame(&hangul_syllable));

        let boundary_payload = Frame::data(7, vec![b'x'; BULK_DATA_THRESHOLD_BYTES]);
        assert!(!is_bulk_data_frame(&boundary_payload));

        let bulk_paste = Frame::data(7, vec![b'x'; BULK_DATA_THRESHOLD_BYTES + 1]);
        assert!(is_bulk_data_frame(&bulk_paste));

        let rpc_frame = Frame::data(RPC_CHANNEL, vec![b'x'; 2048]);
        assert!(!is_bulk_data_frame(&rpc_frame));
    }
}
