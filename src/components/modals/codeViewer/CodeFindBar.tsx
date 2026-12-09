import React from "react";
import { ChevronDown, ChevronUp, Regex, Search, X } from "lucide-react";

interface CodeFindBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  regexError: string | null;
  matchCount: number;
  findCursor: number;
  onChangeQuery: (q: string) => void;
  onToggleCase: () => void;
  onToggleWord: () => void;
  onToggleRegex: () => void;
  onJump: (delta: 1 | -1) => void;
  onClose: () => void;
}

export const CodeFindBar = React.memo(function CodeFindBar({
  inputRef,
  query,
  caseSensitive,
  wholeWord,
  useRegex,
  regexError,
  matchCount,
  findCursor,
  onChangeQuery,
  onToggleCase,
  onToggleWord,
  onToggleRegex,
  onJump,
  onClose,
}: CodeFindBarProps) {
  return (
    <div
      className="px-5 py-2 flex items-center gap-2 text-xs shrink-0"
      style={{
        background: "var(--modal-footer)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onChangeQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onJump(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder="파일 내 검색 (Enter 다음 · Shift+Enter 이전)..."
        className="flex-1 bg-transparent outline-none font-mono-code text-xs"
        style={{ color: "var(--text-primary)" }}
      />
      {regexError && (
        <span className="text-[10.5px] font-mono-code shrink-0" style={{ color: "var(--action-fg)" }}>
          정규식 오류
        </span>
      )}
      <button
        type="button"
        onClick={onToggleCase}
        title="대소문자 구분"
        className={`jjdr-pill px-1.5 py-0.5 rounded font-mono-code text-[10.5px] font-bold cursor-pointer ${
          caseSensitive ? "jjdr-pill-active" : ""
        }`}
        style={caseSensitive ? undefined : { color: "var(--text-muted)" }}
      >
        Aa
      </button>
      <button
        type="button"
        onClick={onToggleWord}
        title="단어 단위 일치"
        className={`jjdr-pill px-1.5 py-0.5 rounded font-mono-code text-[10.5px] font-bold cursor-pointer ${
          wholeWord ? "jjdr-pill-active" : ""
        }`}
        style={wholeWord ? undefined : { color: "var(--text-muted)" }}
      >
        ab
      </button>
      <button
        type="button"
        onClick={onToggleRegex}
        title="정규식 사용"
        className={`jjdr-pill inline-flex items-center px-1.5 py-0.5 rounded cursor-pointer ${
          useRegex ? "jjdr-pill-active" : ""
        }`}
        style={useRegex ? undefined : { color: "var(--text-muted)" }}
      >
        <Regex className="w-3 h-3" />
      </button>
      <span
        className="font-mono-code text-[11px] tabular-nums shrink-0"
        style={{ color: "var(--text-muted)" }}
      >
        {query.trim()
          ? matchCount > 0
            ? `${(findCursor % matchCount) + 1} / ${matchCount}`
            : "0 matches"
          : ""}
      </span>
      <button
        type="button"
        onClick={() => onJump(-1)}
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
        style={{ color: "var(--text-secondary)" }}
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onJump(1)}
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
        style={{ color: "var(--text-secondary)" }}
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={onClose}
        className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
        style={{ color: "var(--text-muted)" }}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
});
