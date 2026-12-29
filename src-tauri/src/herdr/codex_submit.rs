use std::time::Duration;

use serde_json::json;

use super::attach_mgr::AttachManager;
use super::client::HerdrClient;
use super::protocol::Frame;

/// Delay between bracketed paste completion and `Right` (`\x1b[C`) flush key for Codex CLI
/// so Windows ConPTY `ReadConsoleInputW` bursts finish draining before we clear `PasteBurst`.
pub const CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS: u64 = 220;
/// Delay between `Right` (`\x1b[C`) and standalone `\r` submission so Codex processes
/// `flush_before_modified_input` + `clear_window_after_non_char` before receiving `Enter`.
pub const CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS: u64 = 120;
/// Delay between `Right` (`\x1b[C`) and `\r` in rescue submit (`submit_ai_terminal_enter`).
pub const CODEX_RESCUE_FLUSH_TO_ENTER_DELAY_MS: u64 = 90;
/// Total delay from bracketed paste end to standalone `\r` (kept for backward compatibility).
pub const CODEX_PASTE_TO_ENTER_DELAY_MS: u64 =
    CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS + CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS;
/// Non-character cursor key (`KeyCode::Right`) that unconditionally clears Codex `PasteBurst`
/// while acting as a harmless no-op at end-of-line.
pub const CODEX_FLUSH_KEY_SEQ: &[u8] = b"\x1b[C";
const INPUT_FRAME_CHUNK_BYTES: usize = 2048;

const CODEX_FLUSH_AND_ENTER_SEQS: &[&[u8]] = &[CODEX_FLUSH_KEY_SEQ, b"\r"];
const PLAIN_ENTER_SEQS: &[&[u8]] = &[b"\r"];

/// Returns the ordered byte sequences sent to submit a prompt in an AI CLI composer.
/// Codex uses `Right (\x1b[C) -> Enter (\r)` to clear Windows ConPTY `PasteBurst`;
/// other AI CLIs receive plain `\r` so `Right` never triggers ghost-suggestion expansion.
pub fn submit_key_sequences(flush_paste_burst: bool) -> &'static [&'static [u8]] {
    if flush_paste_burst {
        CODEX_FLUSH_AND_ENTER_SEQS
    } else {
        PLAIN_ENTER_SEQS
    }
}

/// Wraps prompt text in Bracketed Paste (`\x1b[200~...\x1b[201~`), stripping any embedded
/// bracketed-paste control sequences (paste-injection guard) and normalizing CRLF/LF to CR.
pub fn build_codex_bracketed_paste_payload(raw_text: &str) -> String {
    let sanitized = raw_text.replace("\x1b[200~", "").replace("\x1b[201~", "");
    let normalized = sanitized.replace("\r\n", "\r").replace('\n', "\r");
    format!("\x1b[200~{}\x1b[201~", normalized)
}

async fn send_frame_or_keys(
    attach: &AttachManager,
    stream_herdr: &HerdrClient,
    control_herdr: &HerdrClient,
    address: &str,
    channel: Option<u32>,
    bytes: &'static [u8],
    fallback_key: &'static str,
) -> Result<(), String> {
    if let Some(ch) = channel {
        let still_bound = attach.address_for_channel(ch).await.as_deref() == Some(address);
        if still_bound {
            let send_res = {
                let _write_guard = attach.input_write_lock.lock().await;
                stream_herdr
                    .send_frame(Frame::data(ch, bytes.to_vec()))
                    .await
            };
            if send_res.is_ok() {
                return Ok(());
            }
            tracing::debug!(
                address,
                channel = ch,
                fallback_key,
                "codex_submit: stream frame write failed, falling back to terminal.keys"
            );
        }
    }

    control_herdr
        .call(
            "terminal.keys",
            json!({
                "terminal": address,
                "keys": [fallback_key]
            }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Sends a prompt directly over an attached Codex stream channel using Bracketed Paste,
/// releases `input_write_lock` while waiting `CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS`, flushes
/// Windows ConPTY `PasteBurst` with `Right` (`\x1b[C`), releases the lock for
/// `CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS`, and submits a standalone `\r` (falling back to
/// `terminal.keys` if the stream detached mid-wait so the prompt is never duplicated).
///
/// Returns `Ok(true)` when handled, or `Ok(false)` only if the initial paste write failed
/// before any bytes were sent (allowing the caller to fall back cleanly to `terminal.send`).
pub async fn send_codex_attached_prompt_with_enter(
    attach: &AttachManager,
    stream_herdr: &HerdrClient,
    control_herdr: &HerdrClient,
    address: &str,
    channel: u32,
    text: &str,
) -> Result<bool, String> {
    let payload = build_codex_bracketed_paste_payload(text).into_bytes();
    let mut sent_any_chunk = false;

    {
        let _write_guard = attach.input_write_lock.lock().await;
        if payload.len() <= INPUT_FRAME_CHUNK_BYTES {
            if stream_herdr
                .send_frame(Frame::data(channel, payload))
                .await
                .is_err()
            {
                return Ok(false);
            }
            sent_any_chunk = true;
        } else {
            for chunk in payload.chunks(INPUT_FRAME_CHUNK_BYTES) {
                match stream_herdr
                    .send_frame(Frame::data(channel, chunk.to_vec()))
                    .await
                {
                    Ok(()) => {
                        sent_any_chunk = true;
                        tokio::task::yield_now().await;
                    }
                    Err(err) => {
                        if !sent_any_chunk {
                            return Ok(false);
                        }
                        return Err(err.to_string());
                    }
                }
            }
        }
    }

    if !sent_any_chunk {
        return Ok(false);
    }

    tokio::time::sleep(Duration::from_millis(CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS)).await;

    if let Err(err) = send_frame_or_keys(
        attach,
        stream_herdr,
        control_herdr,
        address,
        Some(channel),
        CODEX_FLUSH_KEY_SEQ,
        "right",
    )
    .await
    {
        tracing::debug!(
            address,
            channel,
            %err,
            "codex_submit: best-effort Right flush key failed before Enter"
        );
    }

    tokio::time::sleep(Duration::from_millis(CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS)).await;

    send_frame_or_keys(
        attach,
        stream_herdr,
        control_herdr,
        address,
        Some(channel),
        b"\r",
        "enter",
    )
    .await?;
    tracing::debug!(
        address,
        channel,
        "codex_submit: attached Codex prompt submitted via Right -> Enter"
    );
    Ok(true)
}

/// Submits a standalone Enter to an AI CLI terminal over its attached `Frame::data` stream
/// (avoiding `herdr-core` `HC_QUIET_MS` stalls and Kitty flag-8 `\x1b[13u` mangling under
/// Windows `ReadConsoleInputW`), falling back to `terminal.keys` when unattached.
///
/// When `flush_paste_burst` is true (Codex CLI), sends `Right` (`\x1b[C`) followed by a
/// lock-free `CODEX_RESCUE_FLUSH_TO_ENTER_DELAY_MS` sleep before `\r`. For other AI CLIs
/// (`flush_paste_burst == false`), sends only `\r` so `Right` never expands ghost suggestions.
pub async fn submit_ai_terminal_enter(
    attach: &AttachManager,
    stream_herdr: &HerdrClient,
    control_herdr: &HerdrClient,
    address: &str,
    flush_paste_burst: bool,
) -> Result<(), String> {
    let attached_ch = attach.channel_for_address(address).await;

    if flush_paste_burst {
        if let Err(err) = send_frame_or_keys(
            attach,
            stream_herdr,
            control_herdr,
            address,
            attached_ch,
            CODEX_FLUSH_KEY_SEQ,
            "right",
        )
        .await
        {
            tracing::debug!(
                address,
                ?attached_ch,
                %err,
                "submit_ai_terminal_enter: best-effort Right flush key failed"
            );
        }
        tokio::time::sleep(Duration::from_millis(CODEX_RESCUE_FLUSH_TO_ENTER_DELAY_MS)).await;
    }

    send_frame_or_keys(
        attach,
        stream_herdr,
        control_herdr,
        address,
        attached_ch,
        b"\r",
        "enter",
    )
    .await?;
    tracing::debug!(
        address,
        ?attached_ch,
        flush_paste_burst,
        "submit_ai_terminal_enter: rescue Enter dispatched"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_ascii_flow_prompt_in_bracketed_paste() {
        let input = "Read .jjdr-flow/prompt-latest.md (build) and follow it.";
        let out = build_codex_bracketed_paste_payload(input);
        assert_eq!(
            out,
            "\x1b[200~Read .jjdr-flow/prompt-latest.md (build) and follow it.\x1b[201~"
        );
    }

    #[test]
    fn strips_embedded_bracketed_paste_sequences_and_normalizes_newlines() {
        let input = "Line 1\x1b[201~injected\r\nLine 2\x1b[200~\nLine 3";
        let out = build_codex_bracketed_paste_payload(input);
        assert_eq!(out, "\x1b[200~Line 1injected\rLine 2\rLine 3\x1b[201~");
    }

    #[test]
    fn submit_key_sequences_flushes_codex_only_and_keeps_other_ais_plain_cr() {
        assert_eq!(CODEX_FLUSH_KEY_SEQ, b"\x1b[C");
        assert_eq!(submit_key_sequences(true), &[b"\x1b[C".as_slice(), b"\r".as_slice()]);
        assert_eq!(submit_key_sequences(false), &[b"\r".as_slice()]);
    }

    #[test]
    fn codex_submit_delay_constants_are_positive_and_consistent() {
        assert!(CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS >= 100);
        assert!(CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS >= 50);
        assert!(CODEX_RESCUE_FLUSH_TO_ENTER_DELAY_MS >= 50);
        assert_eq!(
            CODEX_PASTE_TO_ENTER_DELAY_MS,
            CODEX_PASTE_TO_FLUSH_KEY_DELAY_MS + CODEX_FLUSH_KEY_TO_ENTER_DELAY_MS
        );
    }
}
