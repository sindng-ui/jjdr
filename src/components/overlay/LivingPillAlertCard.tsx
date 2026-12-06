import React, { useState } from "react";
import {
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  Minimize2,
  SendHorizontal,
  ShieldAlert,
} from "lucide-react";
import type { BgOverlayPayload, PillSmartChip } from "../../types/domain";
import {
  dismissBgOverlay,
  focusMainFromOverlay,
  hideBgOverlay,
} from "../../services/tauriBridge";
import {
  overlayQuickReply,
  resizeOverlayWindow,
  setOverlayInteractiveFocus,
} from "../../services/tauriCompanionBridge";

interface LivingPillAlertCardProps {
  payload: BgOverlayPayload;
  onCollapseToPill: () => void;
}

/**
 * 488x176px expanded Living Pill alert banner with one-click Smart Chips
 * (non-activating) and an optional 1-line Quick Reply input that temporarily
 * enables keyboard focus via `setOverlayInteractiveFocus`.
 */
export const LivingPillAlertCard = React.memo(function LivingPillAlertCard({
  payload,
  onCollapseToPill,
}: LivingPillAlertCardProps) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const isUrgent = payload.bucket === "needs_you";
  const accentColor = isUrgent ? "var(--action-fg)" : "var(--ready-fg)";
  const chips = payload.smart_chips ?? [];

  const handleOpen = () => {
    if (payload.is_preview && payload.card_key === "__preview__") {
      void hideBgOverlay().catch(() => {});
      return;
    }
    void focusMainFromOverlay(payload.card_key, payload.address).catch(() => {});
  };

  const handleCollapse = (e: React.MouseEvent) => {
    e.stopPropagation();
    void setOverlayInteractiveFocus(false).catch(() => {});
    if (payload.is_preview) {
      void hideBgOverlay().catch(() => {});
      return;
    }
    onCollapseToPill();
    // Collapse in-place to pill without hiding/clearing the window (eliminates hide->show flicker)
    void dismissBgOverlay(payload.stamp, true).catch(() => {});
  };

  const handleChip = async (e: React.MouseEvent, chip: PillSmartChip) => {
    e.stopPropagation();
    if (busy || payload.is_preview || !payload.address) return;
    setBusy(true);
    try {
      await overlayQuickReply(payload.address, chip.text ?? null, chip.keys ?? null);
      onCollapseToPill();
      void resizeOverlayWindow("pill", payload.position).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  const handleSendReply = async () => {
    const clean = draft.trim();
    if (!clean || busy || !payload.address) return;
    setBusy(true);
    try {
      await overlayQuickReply(payload.address, clean, null);
      setDraft("");
      setReplyOpen(false);
      void setOverlayInteractiveFocus(false).catch(() => {});
      onCollapseToPill();
      void resizeOverlayWindow("pill", payload.position).catch(() => {});
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-screen h-screen p-2 flex items-center justify-center bg-transparent select-none overflow-hidden">
      <div
        role="button"
        tabIndex={0}
        onClick={handleOpen}
        className="w-full h-full rounded-[18px] overflow-hidden flex flex-col justify-between p-3 cursor-pointer shadow-xl"
        style={{
          background: "var(--modal-bg)",
          border: `1px solid ${
            isUrgent ? "var(--action-border)" : "var(--ready-border)"
          }`,
        }}
      >
        {/* Top Row: Badge + Title + Controls */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5">
              {isUrgent ? (
                <ShieldAlert
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: accentColor }}
                />
              ) : (
                <CheckCircle2
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: accentColor }}
                />
              )}
              <span
                className="text-[10px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded-full"
                style={{
                  background: isUrgent ? "var(--action-soft)" : "var(--ready-soft)",
                  color: accentColor,
                }}
              >
                {payload.badge}
              </span>
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: payload.project_color }}
              />
              <span
                className="text-xs font-extrabold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {payload.branch}
              </span>
            </div>
            <div
              className="text-[11px] line-clamp-2 leading-snug"
              style={{ color: "var(--text-secondary)" }}
            >
              {payload.message}
            </div>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center gap-1 shrink-0"
          >
            {payload.pending_count > 1 && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-mono-code font-bold"
                style={{
                  background: "var(--input-bg)",
                  color: "var(--text-muted)",
                }}
              >
                <BellRing className="w-2.5 h-2.5" />
                {payload.pending_count}
              </span>
            )}
            <button
              type="button"
              onClick={handleCollapse}
              title="캡슐로 축소"
              className="p-1 rounded-full hover:bg-black/20 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Bottom Row: Smart Chips + Quick Reply Toggle / Input */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="flex items-center gap-1.5 pt-1"
        >
          {replyOpen ? (
            <div
              className="flex-1 flex items-center gap-1.5 rounded-xl px-2.5 py-1"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--accent-border)",
              }}
            >
              <input
                type="text"
                autoFocus
                value={draft}
                disabled={busy}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => {
                  void setOverlayInteractiveFocus(false).catch(() => {});
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendReply();
                  } else if (e.key === "Escape") {
                    setReplyOpen(false);
                    void setOverlayInteractiveFocus(false).catch(() => {});
                  }
                }}
                placeholder="1줄 답장 후 Enter..."
                className="flex-1 min-w-0 bg-transparent text-xs outline-none"
                style={{ color: "var(--text-primary)" }}
              />
              <button
                type="button"
                disabled={!draft.trim() || busy}
                onClick={() => void handleSendReply()}
                className="p-1 rounded-lg cursor-pointer disabled:opacity-40"
                style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <SendHorizontal className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1.5 flex-1 min-w-0 overflow-x-auto">
                {chips.slice(0, 3).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    disabled={busy}
                    onClick={(e) => void handleChip(e, chip)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0 hover:opacity-90 disabled:opacity-50"
                    style={{
                      background:
                        chip.tone === "action"
                          ? "var(--action-soft)"
                          : chip.tone === "ready"
                          ? "var(--ready-soft)"
                          : "var(--pill-bg)",
                      color:
                        chip.tone === "action"
                          ? "var(--action-fg)"
                          : chip.tone === "ready"
                          ? "var(--ready-fg)"
                          : "var(--text-secondary)",
                      border: "1px solid var(--divider)",
                    }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {payload.can_quick_reply && !payload.is_preview && (
                <button
                  type="button"
                  onClick={() => {
                    setReplyOpen(true);
                    void setOverlayInteractiveFocus(true).catch(() => {});
                  }}
                  className="px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
                  style={{
                    background: "var(--accent-soft)",
                    color: "var(--accent)",
                    border: "1px solid var(--accent-border)",
                  }}
                >
                  답장
                </button>
              )}

              <button
                type="button"
                onClick={handleOpen}
                className="inline-flex items-center gap-0.5 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer shrink-0"
                style={{
                  background: "var(--pill-bg)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--pill-border)",
                }}
              >
                <span>열기</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
});
