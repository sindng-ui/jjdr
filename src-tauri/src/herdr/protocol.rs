use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const MAX_FRAME_PAYLOAD: usize = 16 * 1024 * 1024;
pub const RPC_CHANNEL: u32 = 0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    Data = 0,
    Credit = 1,
    Close = 2,
    Resize = 3,
    Focus = 4,
    Facts = 5,
    AutomaticInput = 6,
}

impl FrameKind {
    pub fn from_u8(v: u8) -> Result<Self, ProtocolError> {
        match v {
            0 => Ok(Self::Data),
            1 => Ok(Self::Credit),
            2 => Ok(Self::Close),
            3 => Ok(Self::Resize),
            4 => Ok(Self::Focus),
            5 => Ok(Self::Facts),
            6 => Ok(Self::AutomaticInput),
            other => Err(ProtocolError::UnknownFrameKind(other)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    pub channel: u32,
    pub kind: FrameKind,
    pub payload: Vec<u8>,
}

#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("unknown frame kind: {0}")]
    UnknownFrameKind(u8),
    #[error("frame payload too large: {0} bytes")]
    PayloadTooLarge(usize),
}

impl Frame {
    pub fn data(channel: u32, payload: Vec<u8>) -> Self {
        Self {
            channel,
            kind: FrameKind::Data,
            payload,
        }
    }

    pub fn credit(channel: u32, bytes_consumed: u32) -> Self {
        Self {
            channel,
            kind: FrameKind::Credit,
            payload: bytes_consumed.to_le_bytes().to_vec(),
        }
    }

    pub fn close(channel: u32) -> Self {
        Self {
            channel,
            kind: FrameKind::Close,
            payload: Vec::new(),
        }
    }

    pub fn resize(channel: u32, cols: u16, rows: u16) -> Self {
        let mut payload = Vec::with_capacity(4);
        payload.extend_from_slice(&cols.to_le_bytes());
        payload.extend_from_slice(&rows.to_le_bytes());
        Self {
            channel,
            kind: FrameKind::Resize,
            payload,
        }
    }

    pub fn focus(channel: u32, focused: bool) -> Self {
        Self {
            channel,
            kind: FrameKind::Focus,
            payload: vec![if focused { 1 } else { 0 }],
        }
    }
}

pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    frame: &Frame,
) -> Result<(), ProtocolError> {
    if frame.payload.len() > MAX_FRAME_PAYLOAD {
        return Err(ProtocolError::PayloadTooLarge(frame.payload.len()));
    }
    let mut header = [0u8; 9];
    header[0..4].copy_from_slice(&frame.channel.to_le_bytes());
    header[4] = frame.kind as u8;
    header[5..9].copy_from_slice(&(frame.payload.len() as u32).to_le_bytes());
    if frame.payload.len() <= 4096 {
        let mut combined = Vec::with_capacity(9 + frame.payload.len());
        combined.extend_from_slice(&header);
        combined.extend_from_slice(&frame.payload);
        writer.write_all(&combined).await?;
    } else {
        writer.write_all(&header).await?;
        writer.write_all(&frame.payload).await?;
    }
    writer.flush().await?;
    Ok(())
}

pub async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Frame, ProtocolError> {
    let mut header = [0u8; 9];
    reader.read_exact(&mut header).await?;
    let channel = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let kind = FrameKind::from_u8(header[4])?;
    let len = u32::from_le_bytes([header[5], header[6], header[7], header[8]]) as usize;
    if len > MAX_FRAME_PAYLOAD {
        return Err(ProtocolError::PayloadTooLarge(len));
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload).await?;
    }
    Ok(Frame {
        channel,
        kind,
        payload,
    })
}

/// Single-pass bulk-slice ANSI CSI / OSC escape stripper (fast-paths plain strings with 0 per-char decode).
pub fn strip_ansi(input: &str) -> String {
    let bytes = input.as_bytes();
    if !bytes.iter().any(|&b| b == 0x1b || b == b'\r') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        let chunk_start = i;
        while i < bytes.len() && bytes[i] != 0x1b && bytes[i] != b'\r' {
            i += 1;
        }
        if i > chunk_start {
            // Safe: 0x1b and 0x0d are single-byte ASCII and can never appear inside a UTF-8 continuation sequence.
            out.push_str(&input[chunk_start..i]);
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b'\r' {
            i += 1;
            continue;
        }
        // bytes[i] == 0x1b
        i += 1;
        if i >= bytes.len() {
            break;
        }
        match bytes[i] {
            b'[' => {
                // CSI sequence
                i += 1;
                while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
            }
            b']' => {
                // OSC sequence terminated by BEL or ST (ESC \)
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == 0x07 {
                        i += 1;
                        break;
                    }
                    if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
            }
            _ => {
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::duplex;

    #[tokio::test]
    async fn frame_roundtrip_all_kinds() {
        let (mut tx, mut rx) = duplex(64 * 1024);
        let frames = vec![
            Frame::data(0, br#"{"jsonrpc":"2.0","id":1}"#.to_vec()),
            Frame::credit(3, 8192),
            Frame::resize(7, 120, 40),
            Frame::focus(7, true),
            Frame::close(7),
        ];

        for f in &frames {
            write_frame(&mut tx, f).await.unwrap();
        }
        drop(tx);

        for expected in frames {
            let got = read_frame(&mut rx).await.unwrap();
            assert_eq!(got, expected);
        }
    }

    #[tokio::test]
    async fn frame_large_payload_roundtrip() {
        let (mut tx, mut rx) = duplex(128 * 1024);
        let payload = vec![0xAB; 65_536];
        let f = Frame::data(42, payload.clone());
        let writer = tokio::spawn(async move {
            write_frame(&mut tx, &f).await.unwrap();
        });
        let got = read_frame(&mut rx).await.unwrap();
        writer.await.unwrap();
        assert_eq!(got.channel, 42);
        assert_eq!(got.kind, FrameKind::Data);
        assert_eq!(got.payload, payload);
    }

    #[test]
    fn strip_ansi_removes_csi_and_osc() {
        let raw = "\x1b[32mPASS\x1b[0m \x1b]7501;state=done\x07hello\r\n";
        assert_eq!(strip_ansi(raw), "PASS hello\n");
    }

    #[test]
    fn strip_ansi_preserves_multibyte_utf8_and_fast_paths_plain_text() {
        assert_eq!(strip_ansi("형님 안녕 🚀"), "형님 안녕 🚀");
        let mixed = "\x1b[1;36m형님\x1b[0m 🚀 \x1b]0;title\x1b\\완료!\r\n";
        assert_eq!(strip_ansi(mixed), "형님 🚀 완료!\n");
    }

    #[test]
    fn smart_preview_filters_tui_chrome_and_keeps_answer() {
        let sample = "\
  ████   Antigravity CLI 1.5.15
  ████   simjaejun@gmail.com (Google AI Pro)
         Gemini 3.8 Flash (Medium)
         K:/Antigravity_Projects/gitbase/happytext
──────────────────────────────────────────────
> 현재 브랜치 이름을 말해라

● Ran 2 commands (git branch: failed) (ctrl+o to expand)

형님, 현재 작업 중인 브랜치는 main 브랜치입니다!
──────────────────────────────────────────────
> 
──────────────────────────────────────────────
? for shortcuts
auto · Gemini 3.8 Flash · medium
";
        let lines = extract_smart_preview_lines(sample, 6);
        assert!(lines.iter().any(|l| l.contains("현재 브랜치 이름을 말해라")));
        assert!(lines.iter().any(|l| l.contains("main 브랜치입니다")));
        assert!(!lines.iter().any(|l| l.contains("? for shortcuts")));
        assert!(!lines.iter().any(|l| l.contains("auto · Gemini")));
    }

    #[test]
    fn smart_preview_filters_modern_cli_footers() {
        let sample = "\
형님, 작업 완료했습니다!
──────────────────────────────────────────────
› Ask Codex anything
  gpt-5-codex · 84% context left · no sandbox · ? for help
  esc to cancel · press enter to send · ctrl+o to expand
  accept edits on (shift+tab to cycle)
";
        let lines = extract_smart_preview_lines(sample, 4);
        assert_eq!(lines, vec!["형님, 작업 완료했습니다!", "› Ask Codex anything"]);
    }
}

/// Extract meaningful conversation/output lines from interactive AI CLI TUIs
/// by stripping ANSI codes, box-drawing dividers, empty prompts, and footer status bars.
pub fn extract_smart_preview_lines(raw_text: &str, max_lines: usize) -> Vec<String> {
    let clean = strip_ansi(raw_text);
    extract_smart_preview_lines_from_clean(&clean, max_lines)
}

/// Zero-strip variant used when caller has already stripped ANSI escape sequences once.
/// Scans in reverse so we stop immediately once `max_lines` meaningful lines are collected (~80% skip).
pub fn extract_smart_preview_lines_from_clean(clean: &str, max_lines: usize) -> Vec<String> {
    if max_lines == 0 {
        return Vec::new();
    }
    let mut meaningful = Vec::<&str>::with_capacity(max_lines);
    let mut fallback = Vec::<&str>::with_capacity(max_lines);

    for raw_line in clean.lines().rev() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if fallback.len() < max_lines {
            fallback.push(trimmed);
        }
        if is_tui_chrome_line(trimmed) {
            continue;
        }
        meaningful.push(trimmed);
        if meaningful.len() >= max_lines {
            break;
        }
    }

    let source = if meaningful.is_empty() {
        &mut fallback
    } else {
        &mut meaningful
    };
    source.reverse();
    source.iter().map(|s| (*s).to_string()).collect()
}

#[inline]
fn contains_ascii_ci(haystack: &str, needle_lower: &str) -> bool {
    let h = haystack.as_bytes();
    let n = needle_lower.as_bytes();
    if n.is_empty() {
        return true;
    }
    if n.len() > h.len() {
        return false;
    }
    h.windows(n.len())
        .any(|w| w.iter().zip(n.iter()).all(|(&a, &b)| a.to_ascii_lowercase() == b))
}

#[inline]
fn starts_with_ascii_ci(haystack: &str, prefix_lower: &str) -> bool {
    let h = haystack.as_bytes();
    let p = prefix_lower.as_bytes();
    if p.len() > h.len() {
        return false;
    }
    h[..p.len()]
        .iter()
        .zip(p.iter())
        .all(|(&a, &b)| a.to_ascii_lowercase() == b)
}

fn is_tui_chrome_line(line: &str) -> bool {
    // 1. Pure divider / box-drawing / block-art lines (e.g. ────────, ████)
    let has_text_char = line.chars().any(|c| {
        c.is_alphanumeric()
            && !matches!(
                c,
                '─' | '━' | '═' | '│' | '┃' | '┌' | '┐' | '└' | '┘' | '╭' | '╮' | '╰' | '╯'
            )
    });
    if !has_text_char {
        return true;
    }

    // 2. Empty interactive prompt markers (">", "❯", "›", "$")
    let stripped_prompt = line.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '>' | '❯' | '›' | '»' | '$' | '│' | '┃')
    });
    if stripped_prompt.is_empty() {
        return true;
    }

    // 3. Common AI CLI TUI footer/hint/status bars (zero-allocation ASCII case-insensitive match)
    if contains_ascii_ci(line, "? for shortcuts")
        || contains_ascii_ci(line, "for shortcuts")
        || contains_ascii_ci(line, "? for help")
        || contains_ascii_ci(line, "shift+tab")
        || contains_ascii_ci(line, "esc to interrupt")
        || contains_ascii_ci(line, "esc to dismiss")
        || contains_ascii_ci(line, "esc to cancel")
        || contains_ascii_ci(line, "ctrl+c to exit")
        || contains_ascii_ci(line, "ctrl+o to expand")
        || contains_ascii_ci(line, "press enter to send")
        || contains_ascii_ci(line, "type your message")
        || contains_ascii_ci(line, "bypass permissions on")
        || contains_ascii_ci(line, "accept edits on")
        || contains_ascii_ci(line, "yolo mode")
        || contains_ascii_ci(line, "% context left")
        || contains_ascii_ci(line, "context left")
        || contains_ascii_ci(line, "no sandbox")
        || starts_with_ascii_ci(line, "auto · ")
        || starts_with_ascii_ci(line, "plan · ")
        || starts_with_ascii_ci(line, "accept-edits · ")
        || contains_ascii_ci(line, "ai: out of credit")
        || contains_ascii_ci(line, "antigravity cli ")
        || contains_ascii_ci(line, "(google ai pro)")
    {
        return true;
    }

    // 4. Lines dominated by block-art logo characters (e.g. "████  Antigravity...")
    let block_count = line
        .chars()
        .filter(|c| matches!(c, '█' | '▀' | '▄' | '▌' | '▐' | '░' | '▒' | '▓' | '■' | '□'))
        .count();
    if block_count >= 3 {
        return true;
    }

    false
}
