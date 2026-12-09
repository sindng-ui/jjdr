import React, { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { GitBranch, Layers, Loader2, Network, X } from "lucide-react";
import type { SymbolMatch } from "../../../types/domain";
import type {
  CallHierarchyResult,
  SymbolReferenceMatch,
  SymbolReferenceResult,
} from "../../../types/codeIntelligence";
import { WorkspaceSearchPreviewPane } from "../workspaceSearch/WorkspaceSearchPreviewPane";
import { joinFsPath } from "../../../utils/workspaceSearch";

export type PeekDrawerTab = "references" | "incoming" | "outgoing" | "implementations";

interface SymbolPeekDrawerProps {
  symbolName: string;
  rootPath: string;
  activeTab: PeekDrawerTab;
  loading: boolean;
  refResult: SymbolReferenceResult | null;
  callResult: CallHierarchyResult | null;
  implMatches: SymbolMatch[];
  onChangeTab: (tab: PeekDrawerTab) => void;
  onJump: (relativePath: string, line: number, col?: number) => void;
  onClose: () => void;
}

const ROLE_FILTERS = [
  { id: "all", label: "전체" },
  { id: "call", label: "호출" },
  { id: "definition", label: "정의" },
  { id: "type_ref", label: "타입" },
  { id: "import", label: "Import" },
] as const;

export const SymbolPeekDrawer = React.memo(function SymbolPeekDrawer({
  symbolName,
  rootPath,
  activeTab,
  loading,
  refResult,
  callResult,
  implMatches,
  onChangeTab,
  onJump,
  onClose,
}: SymbolPeekDrawerProps) {
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [activeIdx, setActiveIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const filteredRefs = useMemo<SymbolReferenceMatch[]>(() => {
    const list = refResult?.references ?? [];
    if (roleFilter === "all") return list;
    return list.filter((r) => r.role === roleFilter);
  }, [refResult, roleFilter]);

  const rowCount =
    activeTab === "references"
      ? filteredRefs.length
      : activeTab === "implementations"
      ? implMatches.length
      : callResult?.items.length ?? 0;

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => listRef.current,
    estimateSize: () => 44,
    overscan: 6,
  });

  const previewTarget = useMemo(() => {
    if (activeTab === "references") {
      const m = filteredRefs[activeIdx];
      return m ? { rel: m.relative_path, line: m.line } : null;
    }
    if (activeTab === "implementations") {
      const m = implMatches[activeIdx];
      return m ? { rel: m.relative_path, line: m.line } : null;
    }
    const c = callResult?.items[activeIdx];
    return c ? { rel: c.relative_path, line: c.call_line || c.line } : null;
  }, [activeTab, activeIdx, filteredRefs, implMatches, callResult]);

  return (
    <div
      data-code-viewer-suboverlay="true"
      className="h-[290px] shrink-0 flex flex-col overflow-hidden"
      style={{
        background: "var(--modal-bg)",
        borderTop: "2px solid var(--accent-border)",
      }}
    >
      {/* Header Tabs */}
      <div
        className="px-4 py-1.5 flex items-center justify-between gap-2 shrink-0 text-[11px]"
        style={{
          background: "var(--modal-footer)",
          borderBottom: "1px solid var(--divider)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span
            className="font-mono-code font-bold mr-1 truncate max-w-[180px]"
            style={{ color: "var(--accent)" }}
          >
            {symbolName}
          </span>
          {(
            [
              { id: "references", label: "참조 (Shift+F12)", icon: GitBranch },
              { id: "incoming", label: "호출자 (Incoming)", icon: Network },
              { id: "outgoing", label: "호출 대상 (Outgoing)", icon: Network },
              { id: "implementations", label: "구현체 (Ctrl+F12)", icon: Layers },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveIdx(0);
                  onChangeTab(t.id);
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full cursor-pointer ${
                  active ? "jjdr-pill-active font-semibold" : "jjdr-pill"
                }`}
                style={active ? undefined : { color: "var(--text-secondary)" }}
              >
                <Icon className="w-3 h-3" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeTab === "references" && (
            <div className="hidden md:flex items-center gap-1">
              {ROLE_FILTERS.map((rf) => (
                <button
                  key={rf.id}
                  type="button"
                  onClick={() => {
                    setRoleFilter(rf.id);
                    setActiveIdx(0);
                  }}
                  className={`px-2 py-0.5 rounded-full text-[10px] cursor-pointer ${
                    roleFilter === rf.id ? "jjdr-pill-active font-semibold" : "jjdr-pill"
                  }`}
                  style={roleFilter === rf.id ? undefined : { color: "var(--text-muted)" }}
                >
                  {rf.label}
                </button>
              ))}
            </div>
          )}
          {loading && (
            <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: "var(--accent)" }} />
          )}
          <span className="font-mono-code text-[10.5px] tabular-nums" style={{ color: "var(--text-faint)" }}>
            {rowCount}건
          </span>
          <button
            type="button"
            onClick={onClose}
            title="Peek 닫기 (Esc)"
            className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body: Left Virtual List + Right Context Preview */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div ref={listRef} className="flex-1 min-w-0 min-h-0 overflow-y-auto">
          {loading && rowCount === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              AST 정밀 분석 중...
            </div>
          ) : rowCount === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              일치하는 항목이 없습니다.
            </div>
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const idx = vRow.index;
                const isActive = idx === activeIdx;
                if (activeTab === "references") {
                  const r = filteredRefs[idx];
                  if (!r) return null;
                  return (
                    <button
                      key={`${r.relative_path}:${r.line}:${r.col}:${idx}`}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => onJump(r.relative_path, r.line, r.col)}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        background: isActive ? "var(--accent-soft)" : "transparent",
                      }}
                      className="px-3.5 text-left flex flex-col justify-center gap-0.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono-code">
                        <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                          {r.relative_path}:{r.line}
                          {r.enclosing_name ? ` · ${r.enclosing_scope ? `${r.enclosing_scope}.` : ""}${r.enclosing_name}` : ""}
                        </span>
                        <span
                          className="text-[9.5px] px-1.5 py-0.5 rounded shrink-0"
                          style={{ background: "var(--pill-bg)", color: "var(--accent)" }}
                        >
                          {r.role}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono-code truncate" style={{ color: "var(--text-muted)" }}>
                        {r.line_text}
                      </div>
                    </button>
                  );
                }

                if (activeTab === "implementations") {
                  const m = implMatches[idx];
                  if (!m) return null;
                  return (
                    <button
                      key={`${m.relative_path}:${m.line}:${idx}`}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => onJump(m.relative_path, m.line, m.col)}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: `${vRow.size}px`,
                        transform: `translateY(${vRow.start}px)`,
                        background: isActive ? "var(--accent-soft)" : "transparent",
                      }}
                      className="px-3.5 text-left flex flex-col justify-center gap-0.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono-code">
                        <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                          {m.scope ? `${m.scope}.${m.name}` : m.name}
                        </span>
                        <span className="text-[10px] shrink-0" style={{ color: "var(--text-faint)" }}>
                          {m.relative_path}:{m.line}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono-code truncate" style={{ color: "var(--text-muted)" }}>
                        {m.preview}
                      </div>
                    </button>
                  );
                }

                const c = callResult?.items[idx];
                if (!c) return null;
                return (
                  <button
                    key={`${c.relative_path}:${c.line}:${c.call_line}:${idx}`}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => onJump(c.relative_path, c.call_line || c.line)}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                      background: isActive ? "var(--accent-soft)" : "transparent",
                    }}
                    className="px-3.5 text-left flex flex-col justify-center gap-0.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono-code">
                      <span className="truncate font-semibold" style={{ color: "var(--text-primary)" }}>
                        {c.scope ? `${c.scope}.${c.name}` : c.name}
                      </span>
                      <span className="text-[10px] shrink-0" style={{ color: "var(--text-faint)" }}>
                        {c.relative_path}:{c.call_line || c.line}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-code truncate" style={{ color: "var(--text-muted)" }}>
                      {c.preview}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <WorkspaceSearchPreviewPane
          absPath={previewTarget ? joinFsPath(rootPath, previewTarget.rel) : null}
          relativePath={previewTarget?.rel ?? null}
          targetLine={previewTarget?.line ?? null}
        />
      </div>
    </div>
  );
});
