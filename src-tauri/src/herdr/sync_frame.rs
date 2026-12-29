//! Zero-allocation DEC Mode 2026 (Synchronized Output) frame boundary tracker.
//! Tracks `\x1b[?2026h` (begin) and `\x1b[?2026l` (end) across arbitrary PTY chunk
//! boundaries so `attach.rs` coalesces complete synchronized TUI redraw frames into
//! a single IPC transfer instead of splitting them mid-frame.

pub const SYNC_BEGIN_SEQ: &[u8] = b"\x1b[?2026h";
pub const SYNC_END_SEQ: &[u8] = b"\x1b[?2026l";
/// Upper byte cap for buffering a single DEC-2026 synchronized frame (aligned with herdr-core 256 KiB credit window).
pub const SYNC_FRAME_MAX_BYTES: usize = 262_144;
/// Maximum hold duration (ms) waiting for `\x1b[?2026l` before forcing a safe flush.
pub const SYNC_FRAME_MAX_WAIT_MS: u64 = 48;

const SEQ_LEN: usize = 8;
const TAIL_CAP: usize = SEQ_LEN - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncFeedOutcome {
    /// True if the stream is currently inside an unclosed `\x1b[?2026h` block.
    pub in_sync: bool,
    /// True if at least one `\x1b[?2026h` sequence completed during this chunk.
    pub saw_sync_begin: bool,
    /// True if at least one `\x1b[?2026l` sequence completed during this chunk.
    pub saw_sync_end: bool,
}

#[derive(Debug, Default)]
pub struct SyncFrameTracker {
    in_sync: bool,
    tail: [u8; TAIL_CAP],
    tail_len: usize,
}

impl SyncFrameTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_in_sync(&self) -> bool {
        self.in_sync
    }

    pub fn reset(&mut self) {
        self.in_sync = false;
        self.tail_len = 0;
    }

    /// Scans `chunk` in O(N) with zero heap allocation, including markers split across
    /// the boundary between the previous chunk's tail and the start of `chunk`.
    pub fn feed(&mut self, chunk: &[u8]) -> SyncFeedOutcome {
        let mut saw_begin = false;
        let mut saw_end = false;

        if chunk.is_empty() {
            return SyncFeedOutcome {
                in_sync: self.in_sync,
                saw_sync_begin: false,
                saw_sync_end: false,
            };
        }

        // 1. Check sequences that started in the saved tail and complete inside `chunk`.
        if self.tail_len > 0 {
            let head_take = chunk.len().min(TAIL_CAP);
            let mut bridge = [0u8; TAIL_CAP * 2];
            bridge[..self.tail_len].copy_from_slice(&self.tail[..self.tail_len]);
            bridge[self.tail_len..self.tail_len + head_take].copy_from_slice(&chunk[..head_take]);
            let bridge_len = self.tail_len + head_take;
            if bridge_len >= SEQ_LEN {
                let max_start = self.tail_len.min(bridge_len - SEQ_LEN + 1);
                let mut i = 0usize;
                while i < max_start {
                    if bridge[i] == 0x1b {
                        let slice = &bridge[i..i + SEQ_LEN];
                        if slice == SYNC_BEGIN_SEQ {
                            self.in_sync = true;
                            saw_begin = true;
                            i += SEQ_LEN;
                            continue;
                        } else if slice == SYNC_END_SEQ {
                            self.in_sync = false;
                            saw_end = true;
                            i += SEQ_LEN;
                            continue;
                        }
                    }
                    i += 1;
                }
            }
        }

        // 2. Scan wholly contained sequences inside `chunk`.
        if chunk.len() >= SEQ_LEN {
            let limit = chunk.len() - SEQ_LEN + 1;
            let mut i = 0usize;
            while i < limit {
                if chunk[i] == 0x1b {
                    let slice = &chunk[i..i + SEQ_LEN];
                    if slice == SYNC_BEGIN_SEQ {
                        self.in_sync = true;
                        saw_begin = true;
                        i += SEQ_LEN;
                        continue;
                    } else if slice == SYNC_END_SEQ {
                        self.in_sync = false;
                        saw_end = true;
                        i += SEQ_LEN;
                        continue;
                    }
                }
                i += 1;
            }
        }

        // 3. Save up to the last 7 bytes across `tail + chunk` for the next call.
        if chunk.len() >= TAIL_CAP {
            self.tail.copy_from_slice(&chunk[chunk.len() - TAIL_CAP..]);
            self.tail_len = TAIL_CAP;
        } else {
            let keep_prev = self.tail_len.min(TAIL_CAP - chunk.len());
            if keep_prev > 0 {
                let src_start = self.tail_len - keep_prev;
                self.tail.copy_within(src_start..self.tail_len, 0);
            }
            self.tail[keep_prev..keep_prev + chunk.len()].copy_from_slice(chunk);
            self.tail_len = keep_prev + chunk.len();
        }

        SyncFeedOutcome {
            in_sync: self.in_sync,
            saw_sync_begin: saw_begin,
            saw_sync_end: saw_end,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_single_chunk_complete_sync_frame() {
        let mut t = SyncFrameTracker::new();
        let out = t.feed(b"\x1b[?2026h\x1b[HHello\x1b[?2026l");
        assert!(!out.in_sync);
        assert!(out.saw_sync_begin);
        assert!(out.saw_sync_end);
        assert!(!t.is_in_sync());
    }

    #[test]
    fn tracks_multi_chunk_split_sync_frame() {
        let mut t = SyncFrameTracker::new();
        let o1 = t.feed(b"\x1b[?2026h\x1b[HTop rows");
        assert!(o1.in_sync);
        assert!(o1.saw_sync_begin);
        assert!(!o1.saw_sync_end);

        let o2 = t.feed(b"Middle rows");
        assert!(o2.in_sync);
        assert!(!o2.saw_sync_begin);
        assert!(!o2.saw_sync_end);

        let o3 = t.feed(b"Bottom rows\x1b[?2026l");
        assert!(!o3.in_sync);
        assert!(!o3.saw_sync_begin);
        assert!(o3.saw_sync_end);
    }

    #[test]
    fn detects_markers_split_across_chunk_boundaries() {
        let mut t = SyncFrameTracker::new();
        let o1 = t.feed(b"prefix\x1b[?20");
        assert!(!o1.in_sync);

        let o2 = t.feed(b"26hframe body\x1b[?202");
        assert!(o2.in_sync);
        assert!(o2.saw_sync_begin);
        assert!(!o2.saw_sync_end);

        let o3 = t.feed(b"6lafter");
        assert!(!o3.in_sync);
        assert!(o3.saw_sync_end);
    }

    #[test]
    fn handles_close_then_reopen_in_same_chunk() {
        let mut t = SyncFrameTracker::new();
        let _ = t.feed(b"\x1b[?2026hframe1");
        let o2 = t.feed(b"end1\x1b[?2026l\x1b[?2026hstart2");
        assert!(o2.in_sync);
        assert!(o2.saw_sync_begin);
        assert!(o2.saw_sync_end);
    }

    #[test]
    fn ignores_plain_interactive_echo() {
        let mut t = SyncFrameTracker::new();
        let out = t.feed(b"abc \x1b[32mgreen\x1b[0m");
        assert!(!out.in_sync);
        assert!(!out.saw_sync_begin);
        assert!(!out.saw_sync_end);
    }
}
