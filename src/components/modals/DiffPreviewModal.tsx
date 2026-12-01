import React, { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { FileDiff, X } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import { fetchWorktreeDiff } from "../../services/tauriBridge";
import type { DiffDetail } from "../../types/domain";

function getDiffLineClass(line: string): string {
  if (line.startsWith("+") && !line.startsWith("+++")) {
    return "text-emerald-300 bg-emerald-500/15";
  }
  if (line.startsWith("-") && !line.startsWith("---")) {
    return "text-rose-300 bg-rose-500/15";
  }
  if (line.startsWith("@@")) {
    return "text-sky-300 bg-sky-500/15";
  }
  if (line.startsWith("diff --git")) {
    return "text-amber-300 font-bold";
  }
  return "text-slate-200";
}

export const DiffPreviewModal = React.memo(function DiffPreviewModal() {
  const target = useUiStore((s) => s.diffTarget);
  const setTarget = useUiStore((s) => s.setDiffTarget);
  const [detail, setDetail] = useState<DiffDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!target) {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDetail(null);
    void fetchWorktreeDiff(target.projectId, target.worktreePath)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [target]);

  const diffLines = useMemo(() => {
    if (!detail || detail.diff_text.trim().length === 0) return [];
    return detail.diff_text.split("\n");
  }, [detail]);

  const rowVirtualizer = useVirtualizer({
    count: diffLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 24,
  });

  if (!target) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-full max-w-4xl h-[80vh] rounded-[22px] flex flex-col overflow-hidden"
      >
        <div
          className="px-5 py-4 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2.5">
            <FileDiff className="w-4 h-4" style={{ color: "var(--accent)" }} />
            <h3
              className="text-sm font-bold font-mono-code"
              style={{ color: "var(--text-primary)" }}
            >
              Diff — {target.branch}
            </h3>
            {detail && (
              <span
                className="text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {detail.stat_summary}
              </span>
            )}
          </div>
          <button
            onClick={() => setTarget(null)}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          ref={scrollRef}
          className="flex-1 overflow-auto p-4 font-mono-code text-xs leading-5 text-slate-200"
          style={{ background: "var(--term-bg)" }}
        >
          {loading && <div className="text-slate-400">Loading diff...</div>}
          {error && <div className="text-rose-400">{error}</div>}
          {detail && diffLines.length === 0 && (
            <div className="text-slate-400">
              No diff lines found (working tree clean).
            </div>
          )}
          {diffLines.length > 0 && (
            <div
              className="relative min-w-max"
              style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const line = diffLines[vRow.index];
                const cls = getDiffLineClass(line);
                return (
                  <div
                    key={vRow.key}
                    className={`absolute top-0 left-0 right-0 px-2 rounded whitespace-pre leading-5 h-5 ${cls}`}
                    style={{ transform: `translateY(${vRow.start}px)` }}
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
