import React, { useEffect, useRef, useState } from "react";
import { CornerDownLeft, Hash, X } from "lucide-react";

interface CodeGotoLineBarProps {
  maxLine: number;
  currentLine: number;
  onJumpLine: (line: number) => void;
  onClose: () => void;
}

export const CodeGotoLineBar = React.memo(function CodeGotoLineBar({
  maxLine,
  currentLine,
  onJumpLine,
  onClose,
}: CodeGotoLineBarProps) {
  const [raw, setRaw] = useState(String(currentLine));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const submit = () => {
    const linePart = raw.trim().replace(/^:/, "").split(":")[0];
    const parsed = parseInt(linePart ?? "", 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      onJumpLine(Math.min(parsed, Math.max(1, maxLine)));
      onClose();
    }
  };

  return (
    <div
      data-code-viewer-suboverlay="true"
      className="px-5 py-1.5 flex items-center gap-2 text-xs shrink-0"
      style={{
        background: "var(--modal-footer)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      <Hash className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
      <input
        ref={inputRef}
        type="text"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder={`이동할 줄 번호 (1 ~ ${maxLine.toLocaleString()})...`}
        className="flex-1 bg-transparent outline-none font-mono-code text-xs"
        style={{ color: "var(--text-primary)" }}
      />
      <button
        type="button"
        onClick={submit}
        className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] cursor-pointer"
        style={{ color: "var(--accent)" }}
      >
        <CornerDownLeft className="w-3 h-3" />
        <span>이동</span>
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
