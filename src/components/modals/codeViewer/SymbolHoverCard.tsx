import React from "react";
import { ArrowUpRight, GitBranch } from "lucide-react";
import type { SymbolHoverInfo } from "../../../types/codeIntelligence";

interface SymbolHoverCardProps {
  info: SymbolHoverInfo;
  x: number;
  y: number;
  onJumpDefinition: () => void;
  onFindReferences: () => void;
}

export const SymbolHoverCard = React.memo(function SymbolHoverCard({
  info,
  x,
  y,
  onJumpDefinition,
  onFindReferences,
}: SymbolHoverCardProps) {
  const left = Math.min(Math.max(12, x), window.innerWidth - 460);
  const top = Math.min(Math.max(12, y + 18), window.innerHeight - 220);

  return (
    <div
      data-code-viewer-suboverlay="true"
      style={{
        position: "fixed",
        left: `${left}px`,
        top: `${top}px`,
        zIndex: 70,
        background: "var(--modal-bg)",
        border: "1px solid var(--accent-border)",
      }}
      className="w-[440px] max-w-[90vw] rounded-2xl shadow-xl overflow-hidden text-xs"
    >
      <div
        className="px-3.5 py-2 flex items-center justify-between gap-2"
        style={{
          background: "var(--modal-footer)",
          borderBottom: "1px solid var(--divider)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="text-[10px] font-mono-code font-bold px-1.5 py-0.5 rounded shrink-0"
            style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
          >
            {info.kind}
          </span>
          <span
            className="font-mono-code font-semibold truncate"
            style={{ color: "var(--text-primary)" }}
          >
            {info.scope ? `${info.scope}.${info.name}` : info.name}
          </span>
        </div>
        <span
          className="text-[10px] font-mono-code truncate shrink-0"
          style={{ color: "var(--text-faint)" }}
        >
          {info.relative_path}:{info.line}
        </span>
      </div>

      <div className="p-3 space-y-2">
        <pre
          className="font-mono-code text-[11.5px] leading-relaxed whitespace-pre-wrap break-all px-2.5 py-1.5 rounded-xl"
          style={{
            background: "var(--input-bg)",
            color: "var(--text-primary)",
          }}
        >
          {info.signature}
        </pre>

        {info.doc_comment && (
          <pre
            className="font-mono-code text-[10.5px] leading-relaxed whitespace-pre-wrap max-h-24 overflow-y-auto"
            style={{ color: "var(--text-secondary)" }}
          >
            {info.doc_comment}
          </pre>
        )}

        <div className="flex items-center justify-between pt-1">
          <span className="text-[10px]" style={{ color: "var(--text-faint)" }}>
            {info.total_definitions > 1
              ? `정의 후보 ${info.total_definitions}건`
              : "정확한 정의 1건"}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onJumpDefinition}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] cursor-pointer"
              style={{ color: "var(--accent)" }}
            >
              <ArrowUpRight className="w-3 h-3" />
              <span>정의 (F12)</span>
            </button>
            <button
              type="button"
              onClick={onFindReferences}
              className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <GitBranch className="w-3 h-3" />
              <span>참조 (Shift+F12)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
