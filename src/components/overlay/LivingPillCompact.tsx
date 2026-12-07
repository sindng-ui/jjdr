import React, { useEffect, useRef } from "react";
import { ChevronDown, Sparkles, X } from "lucide-react";
import type { BgOverlayPayload } from "../../types/domain";
import { focusMainFromOverlay } from "../../services/tauriBridge";
import {
  dismissLivingPillSession,
  resizeOverlayWindow,
} from "../../services/tauriCompanionBridge";

interface LivingPillCompactProps {
  payload: BgOverlayPayload;
  onExpand: () => void;
}

/**
 * 308x44px Dynamic Island-style persistent status capsule while jjdr is in the
 * background. Zero-Blur, non-activating, click to expand, double-click to open.
 */
export const LivingPillCompact = React.memo(function LivingPillCompact({
  payload,
  onExpand,
}: LivingPillCompactProps) {
  const running = payload.running_count ?? 0;
  const pending = (payload.needs_you_count ?? 0) + (payload.ready_count ?? 0);
  const outPr = payload.outgoing_pr_count ?? 0;
  const inRev = payload.incoming_review_count ?? 0;
  const hasPr = outPr > 0 || inRev > 0;

  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
    };
  }, []);

  const handleClick = () => {
    if (clickTimerRef.current !== null) return;
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      onExpand();
      void resizeOverlayWindow("expanded", payload.position).catch(() => {});
    }, 190);
  };

  const handleDoubleClick = () => {
    if (clickTimerRef.current !== null) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    void focusMainFromOverlay(payload.card_key || "", payload.address || "").catch(
      () => {}
    );
  };

  const handleHide = (e: React.MouseEvent) => {
    e.stopPropagation();
    void dismissLivingPillSession().catch(() => {});
  };

  return (
    <div className="w-screen h-screen p-1 flex items-center justify-center bg-transparent select-none overflow-hidden">
      <div
        role="button"
        tabIndex={0}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        className="w-full h-full rounded-full px-3 flex items-center justify-between gap-2 cursor-pointer shadow-lg"
        style={{
          background: "var(--modal-bg)",
          border: `1px solid ${
            pending > 0
              ? "var(--action-border)"
              : payload.review_attention
              ? "var(--accent-border)"
              : "var(--modal-border)"
          }`,
        }}
        title="클릭하여 펼치기 · 더블클릭하여 jjdr 열기"
      >
        <div className="flex items-center gap-2 min-w-0">
          {pending > 0 ? (
            <span
              className="jjdr-overlay-beacon w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: "var(--action-fg)" }}
            />
          ) : running > 0 ? (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: "var(--ready-fg)" }}
            />
          ) : (
            <Sparkles
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--ready-fg)" }}
            />
          )}

          <span
            className="text-[11px] font-bold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {pending > 0
              ? `${pending} 대기`
              : running > 0
              ? `${running} 일하는중`
              : "Chill"}
          </span>

          {hasPr && (
            <span
              className="text-[10px] font-mono-code font-semibold shrink-0"
              style={{
                color: payload.review_attention
                  ? "var(--accent)"
                  : "var(--text-muted)",
              }}
            >
              · 📤 {outPr} 📥 {inRev}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <ChevronDown
            className="w-3.5 h-3.5"
            style={{ color: "var(--text-muted)" }}
          />
          <button
            type="button"
            onClick={handleHide}
            title="이번 백그라운드 동안 숨기기"
            className="p-0.5 rounded-full hover:bg-black/20 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
});
