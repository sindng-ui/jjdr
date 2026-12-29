use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::{mpsc, Mutex};

use super::client::HerdrClient;
use super::protocol::Frame;

/// Manages per-channel stream state and Flow-Control credit pipes for attached PTYs.
pub struct AttachManager {
    pub active_channels: Mutex<HashMap<u32, String>>,
    pub channel_tokens: Mutex<HashMap<u32, u64>>,
    pub credit_txs: Mutex<HashMap<u32, mpsc::UnboundedSender<u32>>>,
    pub last_sizes: Mutex<HashMap<u32, (u16, u16)>>,
    pub last_focus: Mutex<HashMap<u32, bool>>,
    pub typed_prompt_chars: Mutex<HashMap<u32, usize>>,
    pub input_write_lock: Mutex<()>,
    generation: AtomicU64,
    primary_generation: AtomicU64,
    split_generation: AtomicU64,
}

impl Default for AttachManager {
    fn default() -> Self {
        Self::new()
    }
}

impl AttachManager {
    pub fn new() -> Self {
        Self {
            active_channels: Mutex::new(HashMap::new()),
            channel_tokens: Mutex::new(HashMap::new()),
            credit_txs: Mutex::new(HashMap::new()),
            last_sizes: Mutex::new(HashMap::new()),
            last_focus: Mutex::new(HashMap::new()),
            typed_prompt_chars: Mutex::new(HashMap::new()),
            input_write_lock: Mutex::new(()),
            generation: AtomicU64::new(0),
            primary_generation: AtomicU64::new(0),
            split_generation: AtomicU64::new(0),
        }
    }

    pub fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub fn next_slot_generation(&self, is_split: bool) -> u64 {
        if is_split {
            self.split_generation.fetch_add(1, Ordering::SeqCst) + 1
        } else {
            self.primary_generation.fetch_add(1, Ordering::SeqCst) + 1
        }
    }

    pub fn current_slot_generation(&self, is_split: bool) -> u64 {
        if is_split {
            self.split_generation.load(Ordering::SeqCst)
        } else {
            self.primary_generation.load(Ordering::SeqCst)
        }
    }

    pub async fn active_stream_count(&self) -> usize {
        self.active_channels.lock().await.len()
    }

    /// Non-blocking check whether any active PTY attach channel is currently bound to `addr`.
    /// Returns `false` if lock is momentarily contended (safe fallback; never blocks caller).
    pub fn is_address_attached_nonblocking(&self, addr: &str) -> bool {
        self.active_channels
            .try_lock()
            .map(|map| map.values().any(|a| a == addr))
            .unwrap_or(false)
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

    /// Non-blocking detach so switching cards rapidly never stalls on closing old channels,
    /// while executing Frame::close + unregister synchronously before returning so a subsequent
    /// attach reusing the same channel ID can never race against a stale close task.
    pub async fn detach_all_background(&self, client: &Arc<HerdrClient>) {
        let channels = self.take_all_channels().await;
        for ch in channels {
            let _ = client.send_frame(Frame::close(ch)).await;
            client.unregister_channel(ch).await;
        }
    }

    async fn take_all_channels(&self) -> Vec<u32> {
        let mut guard = self.active_channels.lock().await;
        let keys: Vec<u32> = guard.keys().copied().collect();
        guard.clear();
        drop(guard);
        self.channel_tokens.lock().await.clear();
        self.credit_txs.lock().await.clear();
        self.last_sizes.lock().await.clear();
        self.last_focus.lock().await.clear();
        self.typed_prompt_chars.lock().await.clear();
        keys
    }

    pub async fn detach(&self, client: &Arc<HerdrClient>, channel: u32) {
        self.cleanup_channel_maps(channel).await;
        let _ = client.send_frame(Frame::close(channel)).await;
        client.unregister_channel(channel).await;
    }

    pub async fn register_channel_maps(
        &self,
        channel: u32,
        token: u64,
        address: String,
        credit_tx: mpsc::UnboundedSender<u32>,
        size: (u16, u16),
    ) {
        self.channel_tokens.lock().await.insert(channel, token);
        self.active_channels.lock().await.insert(channel, address);
        self.credit_txs.lock().await.insert(channel, credit_tx);
        self.last_sizes.lock().await.insert(channel, size);
    }

    pub async fn is_channel_token_current(&self, channel: u32, token: u64) -> bool {
        self.channel_tokens.lock().await.get(&channel).copied() == Some(token)
    }

    pub async fn cleanup_channel_maps(&self, channel: u32) {
        self.channel_tokens.lock().await.remove(&channel);
        self.active_channels.lock().await.remove(&channel);
        self.credit_txs.lock().await.remove(&channel);
        self.last_sizes.lock().await.remove(&channel);
        self.last_focus.lock().await.remove(&channel);
        self.typed_prompt_chars.lock().await.remove(&channel);
    }

    /// Cleanup channel state maps only when `token` still owns `channel`.
    /// Prevents a stale reader task exiting asynchronously from wiping a reused channel ID.
    pub async fn cleanup_channel_maps_if_token(&self, channel: u32, token: u64) -> bool {
        let mut tokens = self.channel_tokens.lock().await;
        if tokens.get(&channel).copied() != Some(token) {
            return false;
        }
        tokens.remove(&channel);
        drop(tokens);
        self.active_channels.lock().await.remove(&channel);
        self.credit_txs.lock().await.remove(&channel);
        self.last_sizes.lock().await.remove(&channel);
        self.last_focus.lock().await.remove(&channel);
        self.typed_prompt_chars.lock().await.remove(&channel);
        true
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

    /// Returns the newest (highest ID) active stream channel currently bound to `addr`.
    pub async fn channel_for_address(&self, addr: &str) -> Option<u32> {
        self.active_channels
            .lock()
            .await
            .iter()
            .filter(|(_, a)| a.as_str() == addr)
            .map(|(&ch, _)| ch)
            .max()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cleanup_channel_maps_evicts_all_five_maps_for_target_channel_only() {
        let mgr = AttachManager::new();
        let (tx1, _rx1) = mpsc::unbounded_channel::<u32>();
        let (tx2, _rx2) = mpsc::unbounded_channel::<u32>();

        {
            let mut active = mgr.active_channels.lock().await;
            active.insert(1, "addr-1".into());
            active.insert(2, "addr-2".into());
        }
        {
            let mut credits = mgr.credit_txs.lock().await;
            credits.insert(1, tx1);
            credits.insert(2, tx2);
        }
        {
            let mut sizes = mgr.last_sizes.lock().await;
            sizes.insert(1, (120, 30));
            sizes.insert(2, (80, 24));
        }
        {
            let mut focus = mgr.last_focus.lock().await;
            focus.insert(1, true);
            focus.insert(2, false);
        }
        {
            let mut typed = mgr.typed_prompt_chars.lock().await;
            typed.insert(1, 12);
            typed.insert(2, 3);
        }

        mgr.cleanup_channel_maps(1).await;

        assert!(!mgr.active_channels.lock().await.contains_key(&1));
        assert!(!mgr.credit_txs.lock().await.contains_key(&1));
        assert!(!mgr.last_sizes.lock().await.contains_key(&1));
        assert!(!mgr.last_focus.lock().await.contains_key(&1));
        assert!(!mgr.typed_prompt_chars.lock().await.contains_key(&1));

        assert_eq!(
            mgr.active_channels.lock().await.get(&2).map(String::as_str),
            Some("addr-2")
        );
        assert!(mgr.credit_txs.lock().await.contains_key(&2));
        assert_eq!(mgr.last_sizes.lock().await.get(&2).copied(), Some((80, 24)));
        assert_eq!(mgr.last_focus.lock().await.get(&2).copied(), Some(false));
        assert_eq!(mgr.typed_prompt_chars.lock().await.get(&2).copied(), Some(3));
    }

    #[test]
    fn slot_generations_increment_independently_for_primary_and_split() {
        let mgr = AttachManager::new();
        assert_eq!(mgr.current_slot_generation(false), 0);
        assert_eq!(mgr.current_slot_generation(true), 0);

        let p1 = mgr.next_slot_generation(false);
        let p2 = mgr.next_slot_generation(false);
        let s1 = mgr.next_slot_generation(true);

        assert_eq!(p1, 1);
        assert_eq!(p2, 2);
        assert_eq!(s1, 1);
        assert_eq!(mgr.current_slot_generation(false), 2);
        assert_eq!(mgr.current_slot_generation(true), 1);
    }

    #[tokio::test]
    async fn cleanup_channel_maps_if_token_ignores_stale_task_after_channel_reuse() {
        let mgr = AttachManager::new();
        let (tx1, _rx1) = mpsc::unbounded_channel::<u32>();
        let (tx2, _rx2) = mpsc::unbounded_channel::<u32>();

        mgr.register_channel_maps(1, 10, "addr-old".into(), tx1, (80, 24))
            .await;
        // Simulate channel ID 1 being reused by a newer attach (token=11)
        mgr.register_channel_maps(1, 11, "addr-new".into(), tx2, (120, 40))
            .await;

        // Stale task with token=10 exits late -> must NOT wipe channel 1
        assert!(!mgr.cleanup_channel_maps_if_token(1, 10).await);
        assert_eq!(mgr.address_for_channel(1).await.as_deref(), Some("addr-new"));
        assert!(mgr.credit_txs.lock().await.contains_key(&1));

        // Current owner with token=11 cleans up cleanly
        assert!(mgr.cleanup_channel_maps_if_token(1, 11).await);
        assert!(mgr.address_for_channel(1).await.is_none());
        assert!(!mgr.credit_txs.lock().await.contains_key(&1));
    }

    #[tokio::test]
    async fn channel_for_address_returns_newest_matching_channel() {
        let mgr = AttachManager::new();
        let (tx1, _rx1) = mpsc::unbounded_channel::<u32>();
        let (tx2, _rx2) = mpsc::unbounded_channel::<u32>();
        let (tx3, _rx3) = mpsc::unbounded_channel::<u32>();

        mgr.register_channel_maps(2, 1, "codex-1".into(), tx1, (120, 40))
            .await;
        mgr.register_channel_maps(5, 2, "codex-1".into(), tx2, (120, 40))
            .await;
        mgr.register_channel_maps(7, 3, "other-1".into(), tx3, (120, 40))
            .await;

        assert_eq!(mgr.channel_for_address("codex-1").await, Some(5));
        assert_eq!(mgr.channel_for_address("other-1").await, Some(7));
        assert_eq!(mgr.channel_for_address("missing").await, None);
    }
}
