import React, { useEffect, useRef } from "react";
import { GitBranchPlus, Shuffle, X } from "lucide-react";
import type { ProjectConfig } from "../../types/domain";
import type { CosmosFilterMode } from "../../utils/zenDispatchCosmos";

const FILTER_OPTIONS: ReadonlyArray<{ id: CosmosFilterMode; label: string }> = [
  { id: "all", label: "전체" },
  { id: "pr", label: "PR만" },
  { id: "changes", label: "수정요청" },
  { id: "ai", label: "AI대기" },
];

interface ZenDispatchCosmosTopBarProps {
  activeProject: ProjectConfig;
  visibleCount: number;
  overflowCount: number;
  motionEnabled: boolean;
  rapidFire: boolean;
  onReshuffle: () => void;
  onToggleMotion: () => void;
  onToggleRapidFire: () => void;
  onHireNew: (projectId: string) => void;
}

export const ZenDispatchCosmosTopBar = React.memo(
  function ZenDispatchCosmosTopBar({
    activeProject,
    visibleCount,
    overflowCount,
    motionEnabled,
    rapidFire,
    onReshuffle,
    onToggleMotion,
    onToggleRapidFire,
    onHireNew,
  }: ZenDispatchCosmosTopBarProps) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div
          className="inline-flex items-center gap-2 px-3 py-1 rounded-full border"
          style={{
            background: "var(--modal-bg)",
            borderColor: "var(--card-border)",
          }}
        >
          <span
            className="text-xs font-extrabold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            Dispatch
          </span>
          <span style={{ color: "var(--text-faint)" }}>·</span>
          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-mono-code font-bold"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-primary)",
            }}
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: activeProject.color }}
            />
            <span>{activeProject.name}</span>
            <span style={{ color: "var(--text-muted)" }}>{visibleCount}</span>
          </span>
          {overflowCount > 0 && (
            <span
              className="text-[11px] font-mono-code px-2 py-0.5 rounded-full"
              style={{
                background: "var(--warn-soft)",
                color: "var(--warn-fg)",
              }}
              title="검색으로 숨겨진 워크트리를 바로 찾을 수 있습니다"
            >
              +{overflowCount} 더보기 (검색)
            </span>
          )}
        </div>

        <div
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded-full border flex-wrap"
          style={{
            background: "var(--modal-bg)",
            borderColor: "var(--card-border)",
          }}
        >
          <button
            type="button"
            onClick={onReshuffle}
            title="워크트리 배치 다시 섞기"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold cursor-pointer transition-colors"
            style={{
              background: "var(--input-bg)",
              color: "var(--accent)",
              border: "1px solid var(--pill-border)",
            }}
          >
            <Shuffle className="w-3 h-3" />
            <span>재배치</span>
          </button>

          <button
            type="button"
            onClick={onToggleMotion}
            title="부유 및 전환 효과 켜기/끄기"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
            style={{
              background: motionEnabled ? "var(--accent-soft)" : "transparent",
              color: motionEnabled
                ? "var(--text-primary)"
                : "var(--text-muted)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background: motionEnabled
                  ? "var(--ready-fg)"
                  : "var(--text-faint)",
              }}
            />
            <span>부유</span>
            <span className="font-mono-code">
              {motionEnabled ? "ON" : "OFF"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleRapidFire}
            title="켜면 출동 후 Inbox로 돌아가지 않고 바로 다음 PR에 연속 지시 가능"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
            style={{
              background: rapidFire ? "var(--ready-soft)" : "transparent",
              color: rapidFire ? "var(--ready-fg)" : "var(--text-muted)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background: rapidFire ? "var(--ready-fg)" : "var(--text-faint)",
              }}
            />
            <span>연속배정</span>
            <span className="font-mono-code">{rapidFire ? "ON" : "OFF"}</span>
          </button>

          <button
            type="button"
            onClick={() => onHireNew(activeProject.id)}
            title={`${activeProject.name} 새 워크트리 고용`}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
            style={{ color: "var(--accent)" }}
          >
            <GitBranchPlus className="w-3 h-3" />
            <span>새 워크트리</span>
          </button>
        </div>
      </div>
    );
  }
);

interface ZenDispatchCosmosSearchDockProps {
  searchQuery: string;
  filter: CosmosFilterMode;
  includeRunning: boolean;
  runningCount: number;
  rapidFire: boolean;
  crossMatchHint?: string | null;
  onSearchChange: (next: string) => void;
  onSearchSubmit: () => void;
  onChangeFilter: (next: CosmosFilterMode) => void;
  onToggleIncludeRunning: () => void;
  onReturnToTerminal: () => void;
}

export const ZenDispatchCosmosSearchDock = React.memo(
  function ZenDispatchCosmosSearchDock({
    searchQuery,
    filter,
    includeRunning,
    runningCount,
    rapidFire,
    crossMatchHint = null,
    onSearchChange,
    onSearchSubmit,
    onChangeFilter,
    onToggleIncludeRunning,
    onReturnToTerminal,
  }: ZenDispatchCosmosSearchDockProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const hasQuery = searchQuery.trim().length > 0;

    // Compatible with `useGlobalShortcuts` (Ctrl+Down) and `escapeCascade` (Esc)
    useEffect(() => {
      const el = inputRef.current;
      if (!el) return;
      const handleClose = (evt: Event) => {
        const detail = (evt as CustomEvent<{ clear?: boolean }>).detail;
        if (detail?.clear) onSearchChange("");
      };
      el.addEventListener("jjdr:dispatch-search-close", handleClose);
      return () =>
        el.removeEventListener("jjdr:dispatch-search-close", handleClose);
    }, [onSearchChange]);

    return (
      <div className="flex flex-col items-center gap-1 shrink-0">
        <div
          className="inline-flex flex-wrap items-center justify-center gap-2 px-3 py-1.5 rounded-full border max-w-full"
          style={{
            background: "var(--modal-bg)",
            borderColor: "var(--card-border)",
            boxShadow: "0 10px 26px rgba(0, 0, 0, 0.18)",
          }}
        >
          <div className="relative flex items-center min-w-[195px] sm:min-w-[245px]">
            <span
              className="pointer-events-none absolute left-3 text-xs font-mono-code font-bold"
              style={{ color: "var(--accent)" }}
            >
              #
            </span>
            <input
              ref={inputRef}
              data-jjdr-dispatch-search="true"
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  onSearchSubmit();
                  inputRef.current?.blur();
                  onReturnToTerminal();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onSearchChange("");
                  inputRef.current?.blur();
                  onReturnToTerminal();
                }
              }}
              placeholder="PR 번호(예: 482), 워크트리 검색... (Ctrl+F)"
              className="w-full pl-7 pr-7 py-1 rounded-full text-xs font-mono-code focus:outline-none"
              style={{
                background: "var(--input-bg)",
                border: "1px solid var(--input-border)",
                color: "var(--text-primary)",
              }}
            />
            {hasQuery && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                title="검색어 지우기"
                className="absolute right-2 p-0.5 rounded-full cursor-pointer"
                style={{ color: "var(--text-muted)" }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeFilter(opt.id)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
                  style={{
                    background: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-muted)",
                    border: active
                      ? "1px solid var(--accent-border)"
                      : "1px solid transparent",
                  }}
                >
                  {opt.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={onToggleIncludeRunning}
              title="작업 중인 워크트리도 함께 표시"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
              style={{
                background: includeRunning ? "var(--run-soft)" : "transparent",
                color: includeRunning ? "var(--run-fg)" : "var(--text-muted)",
                border: includeRunning
                  ? "1px solid var(--run-border)"
                  : "1px solid transparent",
              }}
            >
              <span>작업중</span>
              {runningCount > 0 && (
                <span className="font-mono-code text-[10px]">
                  {runningCount}
                </span>
              )}
            </button>
          </div>
        </div>

        <div
          className="w-full flex items-center justify-between px-2 text-[11px]"
          style={{ color: "var(--text-muted)" }}
        >
          <span className="truncate">
            {crossMatchHint ? (
              <span className="font-semibold" style={{ color: "var(--accent)" }}>
                {crossMatchHint}
              </span>
            ) : (
              <>
                숫자 바로 입력 시 다른 프로젝트 PR도 자동 이동 ·{" "}
                <span className="font-mono-code">Ctrl+←/→</span> 일꾼 전환 ·{" "}
                <span className="font-mono-code">Esc</span> Inbox 복귀
              </>
            )}
          </span>
          <span className="font-mono-code shrink-0 pl-2">
            {rapidFire ? "연속배정 ON (출동 후 유지)" : "출동 후 Inbox 복귀"}
          </span>
        </div>
      </div>
    );
  }
);
