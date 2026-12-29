use std::time::Duration;

use serde_json::json;

use super::attach_mgr::AttachManager;
use super::client::HerdrClient;
use super::protocol::Frame;

/// Delay between bracketed paste completion and standalone `\r` submission for Codex CLI
/// so Windows ConPTY `ReadConsoleInputW` bursts and Codex `PasteBurst` flush cleanly
/// without converting Enter into an embedded newline inside the composer.
pub const CODEX_PASTE_TO_ENTER_DELAY_MS: u64 = 280;
const INPUT_FRAME_CHUNK_BYTES: usize = 2048;

/// Wraps prompt text in Bracketed Paste (`\x1b[200~...\x1b[201~`), stripping any embedded
/// bracketed-paste control sequences (paste-injection guard) and normalizing CRLF/LF to CR.
pub fn build_codex_bracketed_paste_payload(raw_text: &str) -> String {
    let sanitized = raw_text.replace("\x1b[200~", "").replace("\x1b[201~", "");
    let normalized = sanitized.replace("\r\n", "\r").replace('\n', "\r");
    format!("\x1b[200~{}\x1b[201~", normalized)
}

/// Sends a prompt directly over an attached Codex stream channel using Bracketed Paste,
/// releases `input_write_lock` while waiting `CODEX_PASTE_TO_ENTER_DELAY_MS`, then submits
/// a standalone `\r` (falling back to `terminal.keys(["enter"])` if the stream closed mid-wait
/// so the prompt is never duplicated).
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

    tokio::time::sleep(Duration::from_millis(CODEX_PASTE_TO_ENTER_DELAY_MS)).await;

    let still_bound = attach
        .address_for_channel(channel)
        .await
        .as_deref()
        == Some(address);
    if still_bound {
        let send_enter_res = {
            let _write_guard = attach.input_write_lock.lock().await;
            stream_herdr
                .send_frame(Frame::data(channel, b"\r".to_vec()))
                .await
        };
        if send_enter_res.is_ok() {
            return Ok(true);
        }
    }

    control_herdr
        .call(
            "terminal.keys",
            json!({
                "terminal": address,
                "keys": ["enter"]
            }),
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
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
}
