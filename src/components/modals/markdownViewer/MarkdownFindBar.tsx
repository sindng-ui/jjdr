import React from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

interface MarkdownFindBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  caseSensitive: boolean;
  matchCount: number;
  activeIndex: number;
  onChangeQuery: (value: string) => void;
  onToggleCase: () => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export const MarkdownFindBar = React.memo(function MarkdownFindBar({
  inputRef,
  query,
  caseSensitive,
  matchCount,
  activeIndex,
  onChangeQuery,
  onToggleCase,
  onPrev,
  onNext,
  onClose,
}: MarkdownFindBarProps) {
  return (
    <div
      className="px-5 py-2 flex items-center gap-2 text-xs shrink-0"
      style={{
        background: "var(--modal-footer)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      <Search
        className="w-3.5 h-3.5 shrink-0"
        style={{ color: "var(--text-muted)" }}
      />
      <input
        ref={inputRef}
        type="text"
        autoFocus
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder="문서 내 검색 (Enter 다음 · Shift+Enter 이전 · Esc 닫기)..."
        className="flex-1 bg-transparent outline-none font-mono-code text-xs"
        style={{ color: "var(--text-primary)" }}
      />

      <button
        type="button"
        onClick={onToggleCase}
        title="대소문자 구분"
        className={`jjdr-pill px-2 py-0.5 rounded-md font-mono-code text-[11px] font-bold cursor-pointer shrink-0 ${
          caseSensitive ? "jjdr-pill-active" : ""
        }`}
        style={caseSensitive ? undefined : { color: "var(--text-muted)" }}
      >
        Aa
      </button>

      <span
        className="font-mono-code text-[11px] tabular-nums shrink-0 min-w-[64px] text-right"
        style={{ color: "var(--text-muted)" }}
      >
        {query.length > 0
          ? matchCount > 0
            ? `${(activeIndex % matchCount) + 1} / ${matchCount}`
            : "0 matches"
          : ""}
      </span>

      <button
        type="button"
        onClick={onPrev}
        disabled={matchCount === 0}
        title="이전 일치 (Shift+Enter)"
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-35"
        style={{ color: "var(--text-secondary)" }}
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={matchCount === 0}
        title="다음 일치 (Enter)"
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer disabled:opacity-35"
        style={{ color: "var(--text-secondary)" }}
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onClose}
        title="검색 닫기 (Esc)"
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
        style={{ color: "var(--text-muted)" }}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
});
