import React from "react";
import { RotateCcw } from "lucide-react";

export interface PromptTemplateVariableChip {
  readonly token: string;
  readonly desc: string;
  readonly highlight?: boolean;
}

interface ReviewPromptTemplateCardProps {
  title: string;
  badge: string;
  badgeAccent?: boolean;
  fallbackBadge?: string;
  description: React.ReactNode;
  value: string;
  defaultValue: string;
  placeholder?: string;
  variables: readonly PromptTemplateVariableChip[];
  Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  minHeightClass?: string;
  onChange: (nextValue: string) => void;
}

function appendVariableToken(current: string, token: string): string {
  if (!current) return token;
  const sep = current.endsWith(" ") || current.endsWith("\n") ? "" : " ";
  return `${current}${sep}${token}`;
}

/**
 * Reusable Zero-Blur prompt template editor card for Auto-Review & Comment-Fix settings.
 */
export const ReviewPromptTemplateCard = React.memo(
  function ReviewPromptTemplateCard({
    title,
    badge,
    badgeAccent = false,
    fallbackBadge,
    description,
    value,
    defaultValue,
    placeholder,
    variables,
    Icon,
    minHeightClass = "min-h-[260px]",
    onChange,
  }: ReviewPromptTemplateCardProps) {
    return (
      <div
        className="rounded-2xl p-5 flex flex-col gap-3 min-h-0"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex items-start justify-between gap-2 shrink-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Icon
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <span
                className="text-sm font-bold"
                style={{ color: "var(--text-primary)" }}
              >
                {title}
              </span>
              <span
                className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                style={{
                  background: badgeAccent
                    ? "var(--accent-soft)"
                    : "var(--pill-bg)",
                  color: badgeAccent
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                  border: `1px solid ${
                    badgeAccent ? "var(--accent-border)" : "var(--pill-border)"
                  }`,
                }}
              >
                {badge}
              </span>
              {fallbackBadge && (
                <span
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                  style={{
                    background: "var(--warn-soft)",
                    color: "var(--warn-fg)",
                  }}
                >
                  {fallbackBadge}
                </span>
              )}
            </div>
            <p className="text-xs" style={{ color: "var(--text-muted)" }}>
              {description}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChange(defaultValue)}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            기본값 복원
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 shrink-0">
          {variables.map((v) => (
            <button
              key={v.token}
              type="button"
              onClick={() => onChange(appendVariableToken(value, v.token))}
              title={`${v.desc} 삽입`}
              className="px-2.5 py-1 rounded-full text-[11px] font-mono-code cursor-pointer hover:opacity-85"
              style={{
                background: v.highlight ? "var(--accent-soft)" : "var(--pill-bg)",
                color: "var(--accent)",
                border: `1px solid ${
                  v.highlight ? "var(--accent-border)" : "var(--pill-border)"
                }`,
              }}
            >
              {v.token}
            </button>
          ))}
        </div>

        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`jjdr-input w-full flex-1 ${minHeightClass} px-4 py-3 rounded-xl font-mono-code text-xs leading-relaxed resize-y`}
        />
      </div>
    );
  }
);
