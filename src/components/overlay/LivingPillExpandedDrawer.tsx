import React from "react";
import { ArrowUpRight, ChevronUp, ExternalLink } from "lucide-react";
import type { BgOverlayPayload } from "../../types/domain";
import {
  focusMainFromOverlay,
  openExternalUrl,
} from "../../services/tauriBridge";
import { resizeOverlayWindow } from "../../services/tauriCompanionBridge";

interface LivingPillExpandedDrawerProps {
  payload: BgOverlayPayload;
  onCollapse: () => void;
}

/**
 * 390x360px lightweight dropdown drawer opened when the user clicks the
 * compact Living Pill capsule. Lists up to 5 running sessions + 4 reviews.
 */
export const LivingPillExpandedDrawer = React.memo(
  function LivingPillExpandedDrawer({
    payload,
    onCollapse,
  }: LivingPillExpandedDrawerProps) {
    const runningItems = payload.running_items ?? [];
    const reviewItems = payload.review_items ?? [];

    const handleCollapse = () => {
      onCollapse();
      void resizeOverlayWindow("pill", payload.position).catch(() => {});
    };

    return (
      <div className="w-screen h-screen p-2 flex items-center justify-center bg-transparent select-none overflow-hidden">
        <div
          className="w-full h-full rounded-[20px] p-3 flex flex-col gap-2.5 overflow-hidden shadow-xl"
          style={{
            background: "var(--modal-bg)",
            border: "1px solid var(--modal-border)",
          }}
        >
          {/* Header */}
          <div className="flex items-center justify-between shrink-0">
            <span
              className="text-xs font-extrabold"
              style={{ color: "var(--text-primary)" }}
            >
              jjdr Live Overview
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void focusMainFromOverlay("", "").catch(() => {})
                }
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold cursor-pointer"
                style={{
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <span>본창 열기</span>
                <ArrowUpRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={handleCollapse}
                title="캡슐로 접기"
                className="p-1 rounded-full hover:bg-black/20 cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Running List */}
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
            <div className="space-y-1">
              <div
                className="text-[10px] font-extrabold uppercase tracking-wider"
                style={{ color: "var(--text-muted)" }}
              >
                Working ({payload.running_count ?? runningItems.length})
              </div>
              {runningItems.length === 0 ? (
                <div
                  className="text-xs py-2 text-center rounded-xl"
                  style={{
                    background: "var(--input-bg)",
                    color: "var(--text-muted)",
                  }}
                >
                  실행 중인 AI가 없습니다 (Time to chill)
                </div>
              ) : (
                runningItems.map((item) => (
                  <button
                    key={item.address}
                    type="button"
                    onClick={() =>
                      void focusMainFromOverlay(
                        item.card_key,
                        item.address
                      ).catch(() => {})
                    }
                    className="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-white/[0.04] cursor-pointer space-y-0.5"
                    style={{ background: "var(--input-bg)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: item.project_color }}
                        />
                        <span
                          className="text-xs font-bold truncate"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {item.title}
                        </span>
                      </div>
                      <span
                        className="text-[10px] font-mono-code shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {item.elapsed_label}
                      </span>
                    </div>
                    <div
                      className="text-[11px] font-mono-code truncate"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {item.digest}
                    </div>
                  </button>
                ))
              )}
            </div>

            {reviewItems.length > 0 && (
              <div className="space-y-1">
                <div
                  className="text-[10px] font-extrabold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  Reviews ({reviewItems.length})
                </div>
                {reviewItems.map((rev) => (
                  <button
                    key={`${rev.direction}-${rev.pr_number}`}
                    type="button"
                    onClick={() => void openExternalUrl(rev.url).catch(() => {})}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-left text-xs hover:bg-white/[0.04] cursor-pointer"
                    style={{ background: "var(--input-bg)" }}
                  >
                    <span
                      className="font-mono-code font-bold shrink-0"
                      style={{
                        color:
                          rev.direction === "outgoing"
                            ? "var(--accent)"
                            : "var(--ready-fg)",
                      }}
                    >
                      {rev.direction === "outgoing" ? "📤" : "📥"} #
                      {rev.pr_number}
                    </span>
                    {rev.status_label && (
                      <span
                        className="text-[10px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
                        style={{
                          background:
                            rev.tone === "action"
                              ? "var(--action-soft)"
                              : rev.tone === "ready"
                              ? "var(--ready-soft)"
                              : rev.tone === "run"
                              ? "var(--run-soft)"
                              : rev.tone === "warn"
                              ? "var(--warn-soft)"
                              : "var(--pill-bg)",
                          color:
                            rev.tone === "action"
                              ? "var(--action-fg)"
                              : rev.tone === "ready"
                              ? "var(--ready-fg)"
                              : rev.tone === "run"
                              ? "var(--run-fg)"
                              : rev.tone === "warn"
                              ? "var(--warn-fg)"
                              : "var(--text-muted)",
                        }}
                      >
                        {rev.status_label}
                      </span>
                    )}
                    <span
                      className="truncate flex-1"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {rev.title}
                    </span>
                    {rev.elapsed_label && (
                      <span
                        className="text-[10px] font-mono-code shrink-0"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {rev.elapsed_label}
                      </span>
                    )}
                    <ExternalLink
                      className="w-3 h-3 shrink-0"
                      style={{ color: "var(--text-muted)" }}
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
