import React from "react";
import { Code, Filter, GitCommit, History } from "lucide-react";

interface WorkspaceSearchFilterBarProps {
  includeGlobs: string;
  excludeGlobs: string;
  scopeMode: "all" | "git_diff";
  codeOnly: boolean;
  history: string[];
  onChangeIncludeGlobs: (v: string) => void;
  onChangeExcludeGlobs: (v: string) => void;
  onChangeScopeMode: (v: "all" | "git_diff") => void;
  onToggleCodeOnly: () => void;
  onPickHistory: (q: string) => void;
}

export const WorkspaceSearchFilterBar = React.memo(function WorkspaceSearchFilterBar({
  includeGlobs,
  excludeGlobs,
  scopeMode,
  codeOnly,
  history,
  onChangeIncludeGlobs,
  onChangeExcludeGlobs,
  onChangeScopeMode,
  onToggleCodeOnly,
  onPickHistory,
}: WorkspaceSearchFilterBarProps) {
  return (
    <div
      className="px-4 py-2 flex flex-col gap-2 text-[11px] shrink-0"
      style={{
        background: "var(--modal-footer)",
        borderBottom: "1px solid var(--divider)",
      }}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
          <Filter className="w-3 h-3 shrink-0" style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            value={includeGlobs}
            onChange={(e) => onChangeIncludeGlobs(e.target.value)}
            placeholder="포함 파일 (예: *.cs, src/**/*.py)"
            className="jjdr-pill flex-1 px-2.5 py-1 rounded-lg font-mono-code text-[11px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>
        <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
          <input
            type="text"
            value={excludeGlobs}
            onChange={(e) => onChangeExcludeGlobs(e.target.value)}
            placeholder="제외 파일 (예: **/tests/**, *.mock.*)"
            className="jjdr-pill flex-1 px-2.5 py-1 rounded-lg font-mono-code text-[11px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>

        <button
          type="button"
          onClick={() => onChangeScopeMode(scopeMode === "all" ? "git_diff" : "all")}
          title="현재 워크트리 변경(Git Diff) 파일만 검색"
          className={`jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 ${
            scopeMode === "git_diff" ? "jjdr-pill-active font-semibold" : ""
          }`}
          style={scopeMode === "git_diff" ? undefined : { color: "var(--text-secondary)" }}
        >
          <GitCommit className="w-3 h-3" />
          <span>{scopeMode === "git_diff" ? "Git Diff만" : "전체 파일"}</span>
        </button>

        <button
          type="button"
          onClick={onToggleCodeOnly}
          title="주석 및 문자열 리터럴 제외 (코드만 검색)"
          className={`jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 ${
            codeOnly ? "jjdr-pill-active font-semibold" : ""
          }`}
          style={codeOnly ? undefined : { color: "var(--text-secondary)" }}
        >
          <Code className="w-3 h-3" />
          <span>코드만</span>
        </button>
      </div>

      {history.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          <History className="w-3 h-3 shrink-0" style={{ color: "var(--text-faint)" }} />
          {history.slice(0, 8).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => onPickHistory(item)}
              className="jjdr-pill px-2 py-0.5 rounded-full font-mono-code text-[10px] shrink-0 cursor-pointer hover:opacity-90"
              style={{ color: "var(--text-muted)" }}
            >
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
