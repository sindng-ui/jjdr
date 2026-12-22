import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Inbox,
  Send,
} from "lucide-react";
import type { TeamReviewRole } from "../../types/domain";
import {
  TEAM_REVIEW_ROLE_META,
  TEAM_REVIEW_ROLE_ORDER,
} from "../../utils/teamSettings";

interface TeamReviewRoleControlProps {
  role: TeamReviewRole;
  onSelectRole: (next: TeamReviewRole) => void;
  variant: "dropdown-pill" | "segmented" | "cards";
  compact?: boolean;
  disabled?: boolean;
}

const ROLE_ICONS: Record<
  TeamReviewRole,
  React.ComponentType<{ className?: string }>
> = {
  both: ArrowLeftRight,
  outgoing_only: Send,
  receiving_only: Inbox,
};

function toneVars(tone: "ready" | "warn" | "accent"): {
  fg: string;
  bg: string;
  border: string;
} {
  if (tone === "warn") {
    return {
      fg: "var(--warn-fg)",
      bg: "var(--warn-soft)",
      border: "var(--warn-border)",
    };
  }
  if (tone === "accent") {
    return {
      fg: "var(--accent)",
      bg: "var(--accent-soft)",
      border: "var(--accent-border)",
    };
  }
  return {
    fg: "var(--ready-fg)",
    bg: "var(--ready-soft)",
    border: "var(--ready-border)",
  };
}

/**
 * Reusable Zero-Blur 3-Way PC Review Role selector (`both` / `outgoing_only` / `receiving_only`).
 * Jumps directly to the chosen role in 1 click without passing through unintended intermediate states.
 */
export const TeamReviewRoleControl = React.memo(function TeamReviewRoleControl({
  role,
  onSelectRole,
  variant,
  compact = false,
  disabled = false,
}: TeamReviewRoleControlProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  if (variant === "dropdown-pill") {
    const meta = TEAM_REVIEW_ROLE_META[role];
    const palette = toneVars(meta.tone);
    const ActiveIcon = ROLE_ICONS[role];

    return (
      <div ref={rootRef} className="relative shrink-0" data-no-drag="true">
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((prev) => !prev)}
          title={`PC 리뷰 역할: ${meta.label} (${meta.description}) · 클릭하여 변경`}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-full text-[10px] font-bold cursor-pointer disabled:opacity-50"
          style={{
            background: palette.bg,
            border: `1px solid ${palette.border}`,
            color: palette.fg,
          }}
        >
          <ActiveIcon className="w-2.5 h-2.5 shrink-0" />
          <span>{meta.shortLabel}</span>
          <ChevronDown className="w-2.5 h-2.5 opacity-75 shrink-0" />
        </button>

        {menuOpen && (
          <div
            role="listbox"
            aria-label="PC 리뷰 역할 선택"
            className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 w-[236px] rounded-2xl p-1.5 z-50 shadow-xl space-y-1"
            style={{
              background: "var(--modal-bg)",
              border: "1px solid var(--modal-border)",
            }}
          >
            {TEAM_REVIEW_ROLE_ORDER.map((itemRole) => {
              const itemMeta = TEAM_REVIEW_ROLE_META[itemRole];
              const itemPalette = toneVars(itemMeta.tone);
              const ItemIcon = ROLE_ICONS[itemRole];
              const selected = itemRole === role;
              return (
                <button
                  key={itemRole}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setMenuOpen(false);
                    if (itemRole !== role) onSelectRole(itemRole);
                  }}
                  className="w-full text-left rounded-xl px-2.5 py-2 flex items-start gap-2 cursor-pointer transition-colors"
                  style={{
                    background: selected ? itemPalette.bg : "transparent",
                    border: `1px solid ${
                      selected ? itemPalette.border : "transparent"
                    }`,
                  }}
                >
                  <span
                    className="mt-0.5 w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0"
                    style={{
                      background: itemPalette.bg,
                      color: itemPalette.fg,
                      border: `1px solid ${itemPalette.border}`,
                    }}
                  >
                    <ItemIcon className="w-3 h-3" />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="text-[11px] font-bold"
                        style={{
                          color: selected
                            ? itemPalette.fg
                            : "var(--text-primary)",
                        }}
                      >
                        {itemMeta.label}
                      </span>
                      {selected && (
                        <Check
                          className="w-3 h-3 shrink-0"
                          style={{ color: itemPalette.fg }}
                        />
                      )}
                    </div>
                    <p
                      className="text-[10px] leading-snug mt-0.5"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {itemMeta.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (variant === "segmented") {
    return (
      <div
        role="radiogroup"
        aria-label="PC 리뷰 역할"
        className="inline-flex items-center p-0.5 rounded-full gap-0.5"
        style={{
          background: "var(--pill-bg)",
          border: "1px solid var(--divider)",
        }}
      >
        {TEAM_REVIEW_ROLE_ORDER.map((itemRole) => {
          const itemMeta = TEAM_REVIEW_ROLE_META[itemRole];
          const itemPalette = toneVars(itemMeta.tone);
          const ItemIcon = ROLE_ICONS[itemRole];
          const selected = itemRole === role;
          return (
            <button
              key={itemRole}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => {
                if (itemRole !== role) onSelectRole(itemRole);
              }}
              title={`${itemMeta.label}: ${itemMeta.description}`}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors disabled:opacity-50"
              style={
                selected
                  ? {
                      background: itemPalette.bg,
                      border: `1px solid ${itemPalette.border}`,
                      color: itemPalette.fg,
                    }
                  : {
                      background: "transparent",
                      border: "1px solid transparent",
                      color: "var(--text-muted)",
                    }
              }
            >
              <ItemIcon className="w-3 h-3 shrink-0" />
              <span>{itemMeta.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="PC 리뷰 역할"
      className={
        compact
          ? "grid grid-cols-1 gap-1.5"
          : "grid grid-cols-1 sm:grid-cols-3 gap-2"
      }
    >
      {TEAM_REVIEW_ROLE_ORDER.map((itemRole) => {
        const itemMeta = TEAM_REVIEW_ROLE_META[itemRole];
        const itemPalette = toneVars(itemMeta.tone);
        const ItemIcon = ROLE_ICONS[itemRole];
        const selected = itemRole === role;
        return (
          <button
            key={itemRole}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => {
              if (itemRole !== role) onSelectRole(itemRole);
            }}
            className="text-left rounded-xl p-2.5 cursor-pointer transition-colors disabled:opacity-50 space-y-1"
            style={{
              background: selected ? itemPalette.bg : "var(--card-bg)",
              border: `1px solid ${
                selected ? itemPalette.border : "var(--divider)"
              }`,
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="inline-flex items-center gap-1.5 text-[11.5px] font-bold"
                style={{
                  color: selected ? itemPalette.fg : "var(--text-primary)",
                }}
              >
                <ItemIcon className="w-3.5 h-3.5 shrink-0" />
                <span>{itemMeta.label}</span>
              </span>
              {selected && (
                <span
                  className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full shrink-0"
                  style={{
                    background: "var(--modal-bg)",
                    border: `1px solid ${itemPalette.border}`,
                    color: itemPalette.fg,
                  }}
                >
                  적용 중
                </span>
              )}
            </div>
            <p
              className="text-[10.5px] leading-snug"
              style={{ color: "var(--text-muted)" }}
            >
              {itemMeta.description}
            </p>
          </button>
        );
      })}
    </div>
  );
});
