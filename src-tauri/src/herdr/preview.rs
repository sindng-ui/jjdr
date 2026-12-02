use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tracing::debug;

use super::client::HerdrClient;
use super::events::{now_ms, TerminalStateHub};
use super::protocol::extract_smart_preview_lines;
use super::types::ReadResult;

const URGENT_COOLDOWN_MS: u64 = 500;
const NORMAL_COOLDOWN_MS: u64 = 3000;
const MAX_HASH_CACHE_ENTRIES: usize = 200;

/// Fast non-cryptographic 64-bit FNV-1a hash for skipping unchanged raw screen payloads.
pub fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Background worker that fetches lightweight screen previews for live terminals.
/// Separates urgent status transitions from background polling (`biased; select!`)
/// and skips ANSI/Gemini parsing completely when the raw screen hash is unchanged.
pub fn spawn_preview_worker(hub: Arc<TerminalStateHub>, client: Arc<HerdrClient>) {
    tauri::async_runtime::spawn(async move {
        let Some((mut urgent_rx, mut normal_rx)) = hub.take_preview_rxs().await else {
            return;
        };

        let mut last_fetched: HashMap<String, u64> = HashMap::new();
        let mut last_raw_sig: HashMap<String, (usize, u64)> = HashMap::new();

        loop {
            let (addr, is_urgent) = tokio::select! {
                biased;
                maybe_u = urgent_rx.recv() => match maybe_u {
                    Some(a) => (a, true),
                    None => break,
                },
                maybe_n = normal_rx.recv() => match maybe_n {
                    Some(a) => (a, false),
                    None => break,
                },
            };

            let now = now_ms();
            let cooldown = if is_urgent {
                URGENT_COOLDOWN_MS
            } else {
                NORMAL_COOLDOWN_MS
            };
            if let Some(&prev) = last_fetched.get(&addr) {
                if now.saturating_sub(prev) < cooldown {
                    continue;
                }
            }
            if last_fetched.len() > MAX_HASH_CACHE_ENTRIES {
                last_fetched.clear();
            }
            last_fetched.insert(addr.clone(), now);

            let read_fut = client.call("terminal.read", json!({ "terminal": addr, "lines": 0 }));
            match tokio::time::timeout(Duration::from_secs(3), read_fut).await {
                Ok(Ok(val)) => {
                    if let Ok(read_res) = serde_json::from_value::<ReadResult>(val) {
                        let sig = (read_res.text.len(), fnv1a_64(read_res.text.as_bytes()));
                        if !is_urgent && last_raw_sig.get(&addr).copied() == Some(sig) {
                            continue;
                        }
                        if last_raw_sig.len() > MAX_HASH_CACHE_ENTRIES {
                            last_raw_sig.clear();
                        }
                        last_raw_sig.insert(addr.clone(), sig);

                        hub.apply_gemini_screen_fallback(&addr, &read_res.text).await;
                        let lines = extract_preview_lines(&read_res.text, 16);
                        hub.update_preview_if_changed(addr, lines).await;
                    }
                }
                Ok(Err(e)) => {
                    debug!("preview fetch skipped for {}: {}", addr, e);
                }
                Err(_) => {
                    debug!("preview fetch timed out for {}", addr);
                }
            }
        }
    });
}

pub fn extract_preview_lines(raw_text: &str, max_lines: usize) -> Vec<String> {
    extract_smart_preview_lines(raw_text, max_lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a_hash_is_deterministic_and_sensitive_to_edits() {
        let a = fnv1a_64(b"hello world");
        let b = fnv1a_64(b"hello world");
        let c = fnv1a_64(b"hello worle");
        assert_eq!(a, b);
        assert_ne!(a, c);
    }
}
