use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tracing::{info, warn};

use super::auto_approve::{AutoApproveAction, AUTO_APPROVE_STATUS_EVENT};
use super::client::{HerdrClient, HerdrError};
use super::events::{now_ms, TerminalStateHub, STATE_BATCH_EVENT};
use super::protocol::{Frame, FrameKind};
use super::state_gc::{should_sync_on_bg_wake, BG_SYNC_INTERVAL_SECS, FG_SYNC_INTERVAL_SECS};
use super::types::{StateBatchPayload, SubscribeResult};
use crate::store::projects::PersistenceStore;
use crate::team::diagnostics::TeamDiagnosticLog;

async fn flush_state_batch(
    hub: &TerminalStateHub,
    app: &AppHandle,
    client: &HerdrClient,
    last_connected: &mut Option<bool>,
) {
    let health = client.health().await;
    let health_changed = *last_connected != Some(health.connected);
    *last_connected = Some(health.connected);

    let full_sync = {
        let mut f = hub.full_sync_pending.write().await;
        let prev = *f;
        *f = false;
        prev
    };

    let dirty_addrs: Vec<String> = hub.dirty_terminals.write().await.drain().collect();
    let removed: Vec<String> = hub.removed_terminals.write().await.drain().collect();
    let dirty_prevs: Vec<String> = hub.dirty_previews.write().await.drain().collect();

    if !full_sync
        && !health_changed
        && dirty_addrs.is_empty()
        && removed.is_empty()
        && dirty_prevs.is_empty()
    {
        return;
    }

    let terminals = if full_sync {
        hub.terminals.read().await.values().cloned().collect()
    } else {
        let map = hub.terminals.read().await;
        dirty_addrs
            .iter()
            .filter_map(|a| map.get(a).cloned())
            .collect()
    };

    let previews = if full_sync {
        hub.previews.read().await.values().cloned().collect()
    } else {
        let map = hub.previews.read().await;
        dirty_prevs
            .iter()
            .filter_map(|a| map.get(a).cloned())
            .collect()
    };

    let payload = StateBatchPayload {
        full_sync,
        terminals,
        removed_addresses: removed,
        previews,
        health,
        seq: *hub.seq.read().await,
    };

    // Emit strictly to the main window so secondary overlay webviews never deserialize state batches
    let _ = app.emit_to("main", STATE_BATCH_EVENT, payload);
}

async fn process_auto_approve_batch(
    hub: &Arc<TerminalStateHub>,
    app: &AppHandle,
    client: &Arc<HerdrClient>,
    team_diagnostics: &Arc<TeamDiagnosticLog>,
) -> Option<u64> {
    if !hub.auto_approve.is_any_automation_enabled() || !client.is_connected().await {
        return None;
    }
    let (batch, auto_review_addrs, exhausted_auto_review) = {
        let map = hub.terminals.read().await;
        let b = hub.auto_approve.collect_due_batch(&map, now_ms());
        let ar: std::collections::HashSet<String> = b
            .targets
            .iter()
            .filter(|t| {
                map.get(&t.addr)
                    .map(|term| super::auto_approve::is_auto_review_terminal(term))
                    .unwrap_or(false)
            })
            .map(|t| t.addr.clone())
            .collect();
        let exh: Vec<(String, String)> = b
            .exhausted_addrs
            .iter()
            .filter_map(|addr| {
                let term = map.get(addr)?;
                if !super::auto_approve::is_auto_review_terminal(term) {
                    return None;
                }
                let msg = term
                    .status
                    .as_ref()
                    .and_then(|s| s.msg.clone())
                    .unwrap_or_else(|| "blocked prompt".to_string());
                Some((addr.clone(), msg))
            })
            .collect();
        (b, ar, exh)
    };
    for (addr, msg) in exhausted_auto_review {
        warn!("auto-approve attempts exhausted on auto-review terminal {}: {}", addr, msg);
        team_diagnostics.record(
            "auto_approve",
            "warn",
            &addr,
            0,
            "auto_approve_exhausted",
            Some(format!("동일 승인 프롬프트 3회 시도 후 미해제: {}", msg)),
        );
    }
    let mut next_wakeup = batch.next_wakeup_ms;
    if batch.targets.is_empty() {
        return next_wakeup;
    }
    let sem = Arc::new(tokio::sync::Semaphore::new(4));
    let mut join_set = tokio::task::JoinSet::new();
    for target in batch.targets {
        let c = client.clone();
        let s = sem.clone();
        join_set.spawn(async move {
            let _permit = s.acquire_owned().await.ok();
            let result = match target.action {
                AutoApproveAction::PermissionApprove => {
                    super::smart_approve::execute_smart_approve(&c, &target.addr).await
                }
                AutoApproveAction::CodexDaybreakContinue => {
                    super::smart_approve::execute_codex_daybreak_continue(&c, &target.addr)
                        .await
                        .map(|()| vec!["continue".to_string()])
                }
            };
            (target.addr, target.stamp, target.action, result)
        });
    }
    let mut failed_any = false;
    while let Some(joined) = join_set.join_next().await {
        let Ok((addr, stamp, action, result)) = joined else {
            continue;
        };
        match result {
            Ok(keys) => {
                info!(
                    "auto-approve sent keys {:?} to {} (action={:?})",
                    keys, addr, action
                );
                if auto_review_addrs.contains(&addr) {
                    team_diagnostics.record(
                        "auto_approve",
                        "info",
                        &addr,
                        0,
                        "smart_approve_keys_sent",
                        Some(format!("keys={:?} action={:?}", keys, action)),
                    );
                }
                hub.notify_gemini_user_approved(&addr).await;
                hub.notify_codex_user_input(&addr).await;
                let hub_delayed = hub.clone();
                let addr_delayed = addr.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    hub_delayed.mark_preview_force_recheck(&addr_delayed);
                    hub_delayed.request_preview_urgent(addr_delayed);
                });
                let st = hub.auto_approve.record_success();
                let _ = app.emit_to("main", AUTO_APPROVE_STATUS_EVENT, &st);
            }
            Err(err) => {
                warn!("auto-approve failed for {}: {}", addr, err);
                if auto_review_addrs.contains(&addr) {
                    team_diagnostics.record(
                        "auto_approve",
                        "warn",
                        &addr,
                        0,
                        "smart_approve_failed",
                        Some(err),
                    );
                }
                hub.auto_approve
                    .rollback_failed_attempt(&addr, &stamp, action);
                failed_any = true;
            }
        }
    }
    if failed_any {
        next_wakeup = Some(next_wakeup.map_or(2_500, |ms| ms.min(2_500)));
    }
    next_wakeup
}

/// Spawn the background connection + `events.subscribe` + 30ms coalescing emitter loop.
pub fn spawn_herdr_supervisor(
    app: AppHandle,
    client: Arc<HerdrClient>,
    hub: Arc<TerminalStateHub>,
    store: Arc<PersistenceStore>,
    team_diagnostics: Arc<TeamDiagnosticLog>,
) {
    hub.start_preview_worker(client.clone());

    let app_emit = app.clone();
    let client_emit = client.clone();
    let hub_emit = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_connected: Option<bool> = None;
        // Perform one immediate initial flush, then sleep silently until state changes.
        hub_emit.notify_dirty();
        loop {
            hub_emit.dirty_notify.notified().await;
            tokio::time::sleep(Duration::from_millis(30)).await;
            flush_state_batch(&hub_emit, &app_emit, &client_emit, &mut last_connected).await;
        }
    });

    // Dedicated Auto-Approve worker decoupled from `flush_batch` so slow `terminal.read`/
    // `terminal.keys` RPCs can never head-of-line stall UI state batches.
    let app_aa = app.clone();
    let client_aa = client.clone();
    let hub_aa = hub.clone();
    let diag_aa = team_diagnostics.clone();
    let wakeup_scheduled = Arc::new(AtomicBool::new(false));
    tauri::async_runtime::spawn(async move {
        loop {
            hub_aa.auto_approve_notify.notified().await;
            tokio::time::sleep(Duration::from_millis(40)).await;
            if let Some(delay_ms) =
                process_auto_approve_batch(&hub_aa, &app_aa, &client_aa, &diag_aa).await
            {
                if !wakeup_scheduled.swap(true, Ordering::AcqRel) {
                    let hub_w = hub_aa.clone();
                    let flag = wakeup_scheduled.clone();
                    let clamped = delay_ms.clamp(200, 10_000);
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(clamped)).await;
                        flag.store(false, Ordering::Release);
                        hub_w.auto_approve_notify.notify_one();
                    });
                }
            }
        }
    });

    // Periodic lightweight sync (8s foreground, 30s background power-save; cooldown-guarded focus restore sync)
    let hub_prev = hub.clone();
    let client_prev = client.clone();
    let store_prev = store.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_sync_ms: u64 = 0;
        loop {
            let bg_power_save = store_prev.is_bg_power_save_enabled().await;
            let interval_secs = if bg_power_save
                && hub_prev.is_main_in_background()
                && !hub_prev.is_any_auto_approve_enabled()
            {
                BG_SYNC_INTERVAL_SECS
            } else {
                FG_SYNC_INTERVAL_SECS
            };
            let woke_by_focus = tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(interval_secs)) => false,
                _ = hub_prev.bg_wake.wake_notifier().notified() => true,
            };
            if woke_by_focus && !should_sync_on_bg_wake(bg_power_save, last_sync_ms, now_ms()) {
                continue;
            }
            if !client_prev.is_connected().await {
                continue;
            }
            last_sync_ms = now_ms();
            hub_prev.sync_terminals_now(&client_prev).await;
            if hub_prev.is_any_auto_approve_enabled()
                && hub_prev.has_pending_auto_approve_candidates().await
            {
                hub_prev.auto_approve_notify.notify_one();
            }
        }
    });

    let hub_sup = hub.clone();
    tauri::async_runtime::spawn(async move {
        let mut backoff_ms: u64 = 500;
        loop {
            let mut permanent_err = false;
            match client.connect().await {
                Ok(_hello) => {
                    backoff_ms = 500;
                    store.clear_doc_versions().await;
                    hub_sup.mark_reconnect_attempt();
                    if let Err(err) = run_subscribe_session(&app, &client, &hub_sup, &store).await {
                        warn!("herdr subscribe session ended: {}", err);
                    }
                    client
                        .set_disconnected_error(
                            "Connection to herdr-core lost; reconnecting...".into(),
                            None,
                        )
                        .await;
                    store.clear_doc_versions().await;
                    *hub_sup.full_sync_pending.write().await = true;
                    hub_sup.notify_dirty();
                }
                Err(err) => {
                    warn!("herdr connect attempt failed: {}", err);
                    permanent_err = matches!(err, HerdrError::HcNotFound)
                        || matches!(&err, HerdrError::Protocol(msg) if msg.contains("os error 5") || msg.contains("elevated"));
                    *hub_sup.full_sync_pending.write().await = true;
                    hub_sup.notify_dirty();
                    hub_sup.mark_reconnect_attempt();
                }
            }
            let sleep_ms = if permanent_err { 60_000 } else { backoff_ms };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(sleep_ms)) => {
                    backoff_ms = if permanent_err { 60_000 } else { (backoff_ms * 2).min(8000) };
                }
                _ = hub_sup.reconnect_notify.notified() => {
                    backoff_ms = 500;
                }
            }
        }
    });
}

async fn run_subscribe_session(
    app: &AppHandle,
    client: &Arc<HerdrClient>,
    hub: &Arc<TerminalStateHub>,
    store: &Arc<PersistenceStore>,
) -> Result<(), String> {
    let res = client
        .call("events.subscribe", json!({}))
        .await
        .map_err(|e| e.to_string())?;

    let sub: SubscribeResult = serde_json::from_value(res).map_err(|e| e.to_string())?;
    let channel = sub
        .channel
        .ok_or_else(|| "events.subscribe returned no framed channel".to_string())?;

    let mut rx = client
        .register_channel(channel)
        .await
        .map_err(|e| e.to_string())?;

    info!(
        "Subscribed to herdr-core events on channel {} ({} live terminals)",
        channel,
        sub.terminals.len()
    );
    hub.apply_full_snapshot(sub.terminals, sub.seq).await;

    let mut line_buf = Vec::<u8>::new();
    let mut uncredited_bytes: u32 = 0;

    while let Some(frame) = rx.recv().await {
        match frame.kind {
            FrameKind::Data => {
                uncredited_bytes = uncredited_bytes.saturating_add(frame.payload.len() as u32);
                line_buf.extend_from_slice(&frame.payload);

                let mut read_pos = 0usize;
                while let Some(rel_pos) = line_buf[read_pos..].iter().position(|&b| b == b'\n') {
                    let end = read_pos + rel_pos;
                    let trimmed = std::str::from_utf8(&line_buf[read_pos..end])
                        .unwrap_or("")
                        .trim();
                    if !trimmed.is_empty() {
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            hub.apply_event(&val, app, store).await;
                        }
                    }
                    read_pos = end + 1;
                }
                if read_pos > 0 {
                    line_buf.drain(..read_pos);
                    if line_buf.is_empty() && line_buf.capacity() > 262_144 {
                        line_buf.shrink_to(16_384);
                    }
                }

                if uncredited_bytes >= 4096 {
                    let _ = client
                        .send_frame(Frame::credit(channel, uncredited_bytes))
                        .await;
                    uncredited_bytes = 0;
                }
            }
            FrameKind::Close => {
                info!("herdr-core closed events channel {}", channel);
                break;
            }
            _ => {}
        }
    }

    client.unregister_channel(channel).await;
    Ok(())
}
