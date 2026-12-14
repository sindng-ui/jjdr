use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tokio::sync::Semaphore;
use tracing::debug;

use super::client::HerdrClient;
use super::events::{now_ms, TerminalStateHub};
use super::protocol::{extract_smart_preview_lines_from_clean, strip_ansi};
pub use super::state_gc::{fnv1a_64, should_skip_unchanged_screen, PREVIEW_READ_LINES};
use super::types::ReadResult;

const URGENT_COOLDOWN_MS: u64 = 500;
const NORMAL_COOLDOWN_MS: u64 = 3000;
const MAX_HASH_CACHE_ENTRIES: usize = 200;
const PREVIEW_CONCURRENCY_LIMIT: usize = 3;
const PREVIEW_FETCH_TIMEOUT_MS: u64 = 1_500;
const LARGE_ANSI_OFFLOAD_BYTES: usize = 8_192;

/// Evicts the oldest half of entries instead of wiping the entire cache at cap,
/// avoiding sudden all-terminal re-parse spikes when crossing `MAX_HASH_CACHE_ENTRIES`.
fn evict_oldest_half_entries(
    last_fetched: &mut HashMap<String, u64>,
    last_raw_sig: &mut HashMap<String, (usize, u64)>,
) {
    let mut entries: Vec<(String, u64)> = last_fetched
        .iter()
        .map(|(k, &ts)| (k.clone(), ts))
        .collect();
    entries.sort_unstable_by_key(|(_, ts)| *ts);
    let drop_count = entries.len() / 2;
    for (addr, _) in entries.into_iter().take(drop_count) {
        last_fetched.remove(&addr);
        last_raw_sig.remove(&addr);
    }
}

/// Background worker that fetches lightweight screen previews for live terminals.
/// Uses bounded concurrency (`Semaphore(3)`), 1.5s timeout, `biased; select!` priority,
/// and offloads large (>8KB) ANSI stripping to `spawn_blocking`.
pub fn spawn_preview_worker(hub: Arc<TerminalStateHub>, client: Arc<HerdrClient>) {
    tauri::async_runtime::spawn(async move {
        let Some((mut urgent_rx, mut normal_rx)) = hub.take_preview_rxs().await else {
            return;
        };

        let caches = Arc::new(Mutex::new((
            HashMap::<String, u64>::new(),
            HashMap::<String, (usize, u64)>::new(),
        )));
        let sem = Arc::new(Semaphore::new(PREVIEW_CONCURRENCY_LIMIT));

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

            hub.mark_preview_dequeued(&addr, is_urgent);

            let now = now_ms();
            let cooldown = if is_urgent {
                URGENT_COOLDOWN_MS
            } else {
                NORMAL_COOLDOWN_MS
            };
            {
                let Ok(mut guard) = caches.lock() else {
                    continue;
                };
                let (ref mut last_fetched, ref mut last_raw_sig) = *guard;
                if let Some(&prev) = last_fetched.get(&addr) {
                    let elapsed = now.saturating_sub(prev);
                    if elapsed < cooldown {
                        if is_urgent {
                            hub.schedule_delayed_preview(addr, (cooldown - elapsed).max(50));
                        }
                        continue;
                    }
                }
                if last_fetched.len() > MAX_HASH_CACHE_ENTRIES {
                    evict_oldest_half_entries(last_fetched, last_raw_sig);
                }
                last_fetched.insert(addr.clone(), now);
            }

            let Ok(permit) = sem.clone().acquire_owned().await else {
                break;
            };
            let hub_c = hub.clone();
            let client_c = client.clone();
            let caches_c = caches.clone();
            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                let read_fut = client_c.call(
                    "terminal.read",
                    json!({ "terminal": addr, "lines": PREVIEW_READ_LINES }),
                );
                match tokio::time::timeout(Duration::from_millis(PREVIEW_FETCH_TIMEOUT_MS), read_fut).await {
                    Ok(Ok(val)) => {
                        if let Ok(read_res) = serde_json::from_value::<ReadResult>(val) {
                            let sig = (read_res.text.len(), fnv1a_64(read_res.text.as_bytes()));
                            let force_recheck = hub_c.take_preview_force_recheck(&addr);
                            {
                                let Ok(mut guard) = caches_c.lock() else {
                                    return;
                                };
                                let (ref mut last_fetched, ref mut last_raw_sig) = *guard;
                                if !force_recheck
                                    && should_skip_unchanged_screen(last_raw_sig.get(&addr).copied(), sig)
                                {
                                    return;
                                }
                                if last_raw_sig.len() > MAX_HASH_CACHE_ENTRIES {
                                    evict_oldest_half_entries(last_fetched, last_raw_sig);
                                }
                                last_raw_sig.insert(addr.clone(), sig);
                            }

                            let (clean, lines) = if read_res.text.len() > LARGE_ANSI_OFFLOAD_BYTES {
                                let raw = read_res.text;
                                match tokio::task::spawn_blocking(move || {
                                    let c = strip_ansi(&raw);
                                    let l = extract_smart_preview_lines_from_clean(&c, 16);
                                    (c, l)
                                })
                                .await
                                {
                                    Ok(pair) => pair,
                                    Err(_) => return,
                                }
                            } else {
                                let c = strip_ansi(&read_res.text);
                                let l = extract_smart_preview_lines_from_clean(&c, 16);
                                (c, l)
                            };

                            hub_c.apply_gemini_screen_fallback_clean(&addr, &clean).await;
                            hub_c.apply_codex_screen_fallback_clean(&addr, &clean).await;
                            hub_c.update_preview_if_changed(addr, lines).await;
                        }
                    }
                    Ok(Err(e)) => {
                        debug!("preview fetch skipped for {}: {}", addr, e);
                    }
                    Err(_) => {
                        debug!("preview fetch timed out for {}", addr);
                    }
                }
            });
        }
    });
}

pub fn extract_preview_lines(raw_text: &str, max_lines: usize) -> Vec<String> {
    let clean = strip_ansi(raw_text);
    extract_smart_preview_lines_from_clean(&clean, max_lines)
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

    #[test]
    fn skips_unchanged_screen_signatures() {
        let sig = (42, fnv1a_64(b"same screen"));
        assert!(!should_skip_unchanged_screen(None, sig));
        assert!(should_skip_unchanged_screen(Some(sig), sig));
        assert!(!should_skip_unchanged_screen(Some((41, sig.1)), sig));
    }
}
