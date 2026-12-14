/// Parsed OSC 0 terminal window-title status emitted by Gemini CLI (`windowTitle.ts`).
///
/// Gemini CLI v0.71+ continuously writes its authoritative React `streamingState` and
/// shell inactivity state to stdout via `\x1b]0;...\x07`, which `herdr-core` captures
/// in `Terminal::title` and broadcasts over `events.subscribe` (`event: "title"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeminiTitleSignal {
    /// `✦` (`\u{2726}`, `streamingState === "responding"`) or `⏲` (`\u{23F2}`, `isSilentWorking`).
    Working,
    /// `✋` (`\u{270B}`, `isConfirming || waiting_for_confirmation || inactivityStatus === "action_required"`).
    /// Note: Also emitted when a running interactive shell pauses for 30s after output,
    /// so it must veto `done` without blindly forcing `blocked(permission)`.
    ActionRequired,
    /// `◇` (`\u{25C7}`, `streamingState === "idle"`).
    Ready,
    /// Empty, static (`Gemini CLI (...)`), or disabled (`hideWindowTitle: true`).
    Unknown,
}

impl GeminiTitleSignal {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::ActionRequired => "action_required",
            Self::Ready => "ready",
            Self::Unknown => "unknown",
        }
    }

    pub fn is_busy(self) -> bool {
        matches!(self, Self::Working | Self::ActionRequired)
    }

    pub fn is_known(self) -> bool {
        !matches!(self, Self::Unknown)
    }
}

/// Parse a `herdr-core` `Terminal::title` string into a `GeminiTitleSignal` in O(1).
pub fn parse_gemini_title(title: &str) -> GeminiTitleSignal {
    let trimmed = title.trim_start();
    match trimmed.chars().next() {
        Some('\u{2726}') | Some('\u{23F2}') => GeminiTitleSignal::Working,
        Some('\u{270B}') => GeminiTitleSignal::ActionRequired,
        Some('\u{25C7}') => GeminiTitleSignal::Ready,
        _ => GeminiTitleSignal::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_dynamic_gemini_cli_osc0_title_prefixes() {
        assert_eq!(
            parse_gemini_title("\u{2726}  Working\u{2026} (jjdr)                                                           "),
            GeminiTitleSignal::Working
        );
        assert_eq!(
            parse_gemini_title("\u{2726}  Investigating auth middleware (jjdr)"),
            GeminiTitleSignal::Working
        );
        assert_eq!(
            parse_gemini_title("\u{23F2}  Working\u{2026} (jjdr)"),
            GeminiTitleSignal::Working
        );
        assert_eq!(
            parse_gemini_title("\u{270B}  Action Required (jjdr)"),
            GeminiTitleSignal::ActionRequired
        );
        assert_eq!(
            parse_gemini_title("\u{25C7}  Ready (jjdr)                                                             "),
            GeminiTitleSignal::Ready
        );
    }

    #[test]
    fn returns_unknown_for_static_empty_or_non_gemini_titles() {
        assert_eq!(parse_gemini_title(""), GeminiTitleSignal::Unknown);
        assert_eq!(parse_gemini_title("   "), GeminiTitleSignal::Unknown);
        assert_eq!(
            parse_gemini_title("Gemini CLI (jjdr)"),
            GeminiTitleSignal::Unknown
        );
        assert_eq!(
            parse_gemini_title("Administrator: Windows PowerShell"),
            GeminiTitleSignal::Unknown
        );
    }

    #[test]
    fn signal_helpers_classify_busy_and_known_accurately() {
        assert!(GeminiTitleSignal::Working.is_busy());
        assert!(GeminiTitleSignal::Working.is_known());
        assert_eq!(GeminiTitleSignal::Working.as_str(), "working");

        assert!(GeminiTitleSignal::ActionRequired.is_busy());
        assert!(GeminiTitleSignal::ActionRequired.is_known());
        assert_eq!(GeminiTitleSignal::ActionRequired.as_str(), "action_required");

        assert!(!GeminiTitleSignal::Ready.is_busy());
        assert!(GeminiTitleSignal::Ready.is_known());
        assert_eq!(GeminiTitleSignal::Ready.as_str(), "ready");

        assert!(!GeminiTitleSignal::Unknown.is_busy());
        assert!(!GeminiTitleSignal::Unknown.is_known());
        assert_eq!(GeminiTitleSignal::Unknown.as_str(), "unknown");
    }
}
