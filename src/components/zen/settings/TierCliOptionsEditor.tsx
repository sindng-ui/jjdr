import React, { useEffect, useMemo, useRef } from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { getDefaultAutoReviewCliOptions } from "../../../utils/teamSettings";

interface TierCliOptionsEditorProps {
  agent: string;
  cliOptions?: string[] | null;
  onChange: (nextOptions: string[] | null) => void;
}

export const TierCliOptionsEditor = React.memo(function TierCliOptionsEditor({
  agent,
  cliOptions,
  onChange,
}: TierCliOptionsEditorProps) {
  const isInherited = agent.trim() === "";
  const isCustomized = cliOptions !== undefined && cliOptions !== null;
  const defaultOptions = useMemo(
    () => getDefaultAutoReviewCliOptions(agent),
    [agent]
  );
  const displayOptions = isCustomized ? cliOptions : defaultOptions;

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);

  useEffect(() => {
    const idx = pendingFocusIndexRef.current;
    if (idx !== null) {
      pendingFocusIndexRef.current = null;
      inputRefs.current[idx]?.focus();
    }
  }, [displayOptions.length]);

  const handleUpdateAt = (index: number, value: string) => {
    const next = [...displayOptions];
    next[index] = value;
    onChange(next);
  };

  const handleRemoveAt = (index: number) => {
    const next = displayOptions.filter((_, i) => i !== index);
    onChange(next);
  };

  const handleAddOption = () => {
    const nextIdx = displayOptions.length;
    pendingFocusIndexRef.current = nextIdx;
    onChange([...displayOptions, ""]);
  };

  const handleResetDefaults = () => {
    onChange(null);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span
          className="text-xs font-semibold"
          style={{ color: "var(--text-secondary)" }}
        >
          {isInherited
            ? "추가 CLI 옵션 (선택 · 기본 자동승인 유지)"
            : "CLI 실행 옵션 (주관식 · 다중 추가)"}
        </span>
        <div className="flex items-center gap-1.5">
          {isCustomized && (
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors hover:opacity-80"
              style={{
                background: "var(--pill-bg)",
                border: "1px solid var(--divider)",
                color: "var(--text-muted)",
              }}
              title="이 CLI의 기본 옵션으로 복원"
            >
              <RotateCcw className="w-3 h-3" />
              기본값
            </button>
          )}
          <button
            type="button"
            onClick={handleAddOption}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors hover:opacity-85"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--divider)",
              color: "var(--accent)",
            }}
            title="새 CLI 옵션 입력칸 추가"
          >
            <Plus className="w-3 h-3" />
            옵션 추가
          </button>
        </div>
      </div>

      {displayOptions.length === 0 ? (
        <div
          className="rounded-xl px-3 py-2 text-[11px] leading-relaxed"
          style={{
            background: "var(--input-bg)",
            border: "1px dashed var(--divider)",
            color: "var(--text-muted)",
          }}
        >
          {isInherited
            ? "프로젝트 기본 AI의 자동 승인 플래그가 적용됩니다. 추가 옵션이 필요하면 '옵션 추가'를 누르세요."
            : "설정된 옵션이 없습니다. '옵션 추가'로 플래그를 입력하거나 '기본값'으로 복원하세요."}
        </div>
      ) : (
        <div className="space-y-1.5">
          {displayOptions.map((opt, idx) => (
            <div key={idx} className="flex items-center gap-1.5">
              <input
                ref={(el) => {
                  inputRefs.current[idx] = el;
                }}
                type="text"
                value={opt}
                onChange={(e) => handleUpdateAt(idx, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (opt.trim().length > 0) {
                      handleAddOption();
                    }
                  }
                }}
                placeholder="예: --verbose 또는 --max-turns 10"
                className="jjdr-input flex-1 min-w-0 px-3 py-1.5 rounded-lg font-mono-code text-xs"
              />
              <button
                type="button"
                onClick={() => handleRemoveAt(idx)}
                className="shrink-0 p-1.5 rounded-lg transition-colors hover:opacity-80"
                style={{
                  background: "var(--pill-bg)",
                  border: "1px solid var(--divider)",
                  color: "var(--text-muted)",
                }}
                title="이 옵션 삭제"
                aria-label="옵션 삭제"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
