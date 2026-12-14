import React from "react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import { useActiveAppStore } from "../../hooks/useActiveStoreValue";
import { SessionCard } from "./SessionCard";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import type { EnrichedSession } from "../../types/domain";

interface AttentionBoardProps {
  isActive?: boolean;
}

export const AttentionBoard = React.memo(function AttentionBoard({
  isActive = true,
}: AttentionBoardProps) {
  const needsYou = useActiveAppStore(isActive, (s) => s.computed.byBucket.needs_you);
  const ready = useActiveAppStore(isActive, (s) => s.computed.byBucket.ready);
  const running = useActiveAppStore(isActive, (s) => s.computed.byBucket.running);
  const idle = useActiveAppStore(isActive, (s) => s.computed.byBucket.idle);
  const total = useActiveAppStore(isActive, (s) => s.computed.counts.total);
  const globalTotal = useActiveAppStore(
    isActive,
    (s) => s.computed.globalCounts.total
  );
  const hasNoProjects = useActiveAppStore(isActive, (s) => s.projects.length === 0);

  if (total === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
        <div
          className="w-12 h-12 rounded-2xl flex items-center justify-center mb-4"
          style={{
            background: "var(--pill-bg)",
            border: "1px solid var(--pill-border)",
            color: "var(--text-secondary)",
          }}
        >
          <Sparkles className="w-5 h-5" />
        </div>
        <h2
          className="text-sm font-bold"
          style={{ color: "var(--text-primary)" }}
        >
          {globalTotal > 0
            ? `No matching sessions (${globalTotal} active)`
            : "Queue is clear"}
        </h2>
        <p
          className="mt-1.5 text-xs max-w-sm leading-relaxed"
          style={{ color: "var(--text-muted)" }}
        >
          {globalTotal > 0
            ? "필터를 초기화하면 모든 활성 세션을 볼 수 있습니다."
            : "Radar 뷰에서 카드에 Ctrl+`를 누르면 바로 AI 세션을 시작할 수 있습니다."}
        </p>
        <div className="mt-5 flex items-center gap-2">
          {globalTotal > 0 ? (
            <button
              onClick={() => useUiStore.getState().clearFilters()}
              className="jjdr-primary-btn px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            >
              Reset Filters ({globalTotal})
            </button>
          ) : hasNoProjects ? (
            <button
              onClick={() => useUiStore.getState().setProjectModalProject("new")}
              className="jjdr-primary-btn px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            >
              + Add Git Project
            </button>
          ) : (
            <button
              onClick={() => useUiStore.getState().setViewMode("radar")}
              className="jjdr-primary-btn px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            >
              Open Radar View
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 h-full min-h-0 overflow-y-auto px-6 pt-6 pb-10 space-y-7 min-w-0">
      <Section
        title="Action Required"
        dotColor="var(--action-fg)"
        items={needsYou}
      />

      <Section title="Ready" dotColor="var(--ready-fg)" items={ready} />

      <Section title="Running" dotColor="var(--run-fg)" items={running} />

      <IdleSection items={idle} />
    </div>
  );
});

const IdleSection = React.memo(function IdleSection({
  items,
}: {
  items: EnrichedSession[];
}) {
  const idleCollapsed = useUiStore((s) => s.idleCollapsed);
  if (items.length === 0) return null;
  return (
    <section className="space-y-3">
      <button
        onClick={() => useUiStore.getState().toggleIdleCollapsed()}
        className="flex items-center gap-2 text-xs font-semibold cursor-pointer"
        style={{ color: "var(--text-muted)" }}
      >
        {idleCollapsed ? (
          <ChevronRight className="w-3.5 h-3.5" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5" />
        )}
        <span>Standby ({items.length})</span>
      </button>
      {!idleCollapsed && (
        <div className="space-y-3">
          {items.map((s) => (
            <SessionCard key={cardKeyForSession(s)} session={s} />
          ))}
        </div>
      )}
    </section>
  );
});

interface SectionProps {
  title: string;
  dotColor: string;
  items: EnrichedSession[];
}

const Section = React.memo(function Section({
  title,
  dotColor,
  items,
}: SectionProps) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2 px-1">
        <span
          className="w-2 h-2 rounded-full"
          style={{ background: dotColor }}
        />
        <h2
          className="text-xs font-bold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {title}
        </h2>
        <span
          className="text-xs font-mono-code tabular-nums"
          style={{ color: "var(--text-faint)" }}
        >
          {items.length}
        </span>
      </div>
      <div className="space-y-3">
        {items.map((s) => (
          <SessionCard key={cardKeyForSession(s)} session={s} />
        ))}
      </div>
    </section>
  );
});
