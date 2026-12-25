import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Sparkles } from "lucide-react";
import type { FlowSessionMode } from "../../types/flow";
import { AGENT_OPTIONS } from "../../utils/agents";

export interface FlowSessionChoice {
  mode: FlowSessionMode;
  customAgent: string | null;
  label: string;
}

export const DEFAULT_SESSION_CHOICE: FlowSessionChoice = {
  mode: "same_session",
  customAgent: null,
  label: "같은 세션",
};

interface FlowSessionPickerProps {
  value: FlowSessionChoice;
  onChange: (choice: FlowSessionChoice) => void;
  disabled?: boolean;
  /** Menu placement direction relative to trigger button. */
  direction?: "up" | "down";
  /** Horizontal alignment relative to trigger button. */
  align?: "left" | "right";
  /** Optional prefix label rendered before the selected choice label (e.g. "세션"). */
  prefixLabel?: string;
  title?: string;
}

/**
 * Shared Zero-Blur session execution picker (`같은 세션` / `새 세션` / cross-AI)
 * used by `FlowGateActionBar` and `FlowDecisionHeroCard`.
 */
export const FlowSessionPicker = React.memo(function FlowSessionPicker({
  value,
  onChange,
  disabled = false,
  direction = "down",
  align = "left",
  prefixLabel,
  title = "다음 단계 실행 세션 선택 (기본: 같은 세션)",
}: FlowSessionPickerProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && containerRef.current && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  const posClass =
    direction === "up"
      ? `${align === "right" ? "right-0" : "left-0"} bottom-full mb-1.5`
      : `${align === "right" ? "right-0" : "left-0"} top-full mt-1.5`;

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="jjdr-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
        style={{ color: "var(--text-secondary)" }}
        title={title}
      >
        {prefixLabel && (
          <span style={{ color: "var(--text-faint)" }}>{prefixLabel}</span>
        )}
        <span style={{ color: prefixLabel ? "var(--text-primary)" : undefined }}>
          {value.label}
        </span>
        <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
      </button>

      {open && (
        <div
          data-flow-feedback-open="true"
          className={`absolute ${posClass} w-56 max-w-[calc(100vw-2rem)] rounded-2xl p-1.5 z-30 shadow-xl`}
          style={{
            background: "var(--modal-bg)",
            border: "1px solid var(--modal-border)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              onChange(DEFAULT_SESSION_CHOICE);
              setOpen(false);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-xl text-[11px] font-semibold hover:bg-white/10 cursor-pointer flex items-center justify-between"
            style={{ color: "var(--text-primary)" }}
          >
            <span>같은 세션 이어가기 (기본)</span>
            {value.mode === "same_session" && (
              <Check className="w-3 h-3" style={{ color: "var(--accent)" }} />
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              onChange({
                mode: "new_session",
                customAgent: null,
                label: "새 세션",
              });
              setOpen(false);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-xl text-[11px] font-semibold hover:bg-white/10 cursor-pointer flex items-center justify-between"
            style={{ color: "var(--text-primary)" }}
          >
            <span>새 깨끗한 세션 (기본 AI)</span>
            {value.mode === "new_session" && !value.customAgent && (
              <Check className="w-3 h-3" style={{ color: "var(--accent)" }} />
            )}
          </button>
          <div
            className="my-1 px-2 text-[10px] font-bold uppercase tracking-wider"
            style={{ color: "var(--text-faint)" }}
          >
            다른 AI로 교차 실행
          </div>
          {AGENT_OPTIONS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => {
                onChange({
                  mode: "new_session",
                  customAgent: a.cmd,
                  label: `새 ${a.label}`,
                });
                setOpen(false);
              }}
              className="w-full text-left px-2.5 py-1.5 rounded-xl text-[11px] hover:bg-white/10 cursor-pointer flex items-center justify-between"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Sparkles
                  className="w-3 h-3"
                  style={{ color: "var(--accent)" }}
                />
                <span>새 세션 · {a.label}</span>
              </span>
              {value.customAgent === a.cmd && (
                <Check className="w-3 h-3" style={{ color: "var(--accent)" }} />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
