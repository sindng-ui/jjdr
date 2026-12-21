import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, RefreshCw, Trash2 } from "lucide-react";
import type { TeamDiagnosticEvent } from "../../../types/domain";
import {
  clearTeamDiagnostics,
  getTeamDiagnostics,
} from "../../../services/tauriBridge";
import { formatElapsed } from "../../../utils/format";

const KIND_META: Record<
  string,
  { label: string; bg: string; fg: string; border: string }
> = {
  fallback: {
    label: "Fallback",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  skipped: {
    label: "Skipped",
    bg: "var(--pill-bg)",
    fg: "var(--text-secondary)",
    border: "var(--pill-border)",
  },
  rerequested: {
    label: "Re-Requested",
    bg: "var(--accent-soft)",
    fg: "var(--accent)",
    border: "var(--accent-border)",
  },
  completed: {
    label: "Verified",
    bg: "var(--ready-soft)",
    fg: "var(--ready-fg)",
    border: "var(--ready-border)",
  },
  auto_acked: {
    label: "Auto Acked",
    bg: "var(--ready-soft)",
    fg: "var(--ready-fg)",
    border: "var(--ready-border)",
  },
  failed: {
    label: "Failed",
    bg: "var(--action-soft)",
    fg: "var(--action-fg)",
    border: "var(--action-border)",
  },
  cancelled: {
    label: "Cancelled",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  zombie_recovered: {
    label: "Recovered",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  authored_recovered: {
    label: "Outgoing Healed",
    bg: "var(--run-soft)",
    fg: "var(--run-fg)",
    border: "var(--run-border)",
  },
  retry_scheduled: {
    label: "Auto Retry",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  stalled: {
    label: "Stalled",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  system: {
    label: "System",
    bg: "var(--pill-bg)",
    fg: "var(--text-secondary)",
    border: "var(--pill-border)",
  },
  warn: {
    label: "Warning",
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
};

const FILTER_OPTIONS = [
  { id: "all", label: "All" },
  { id: "retry_scheduled", label: "Auto Retry" },
  { id: "stalled", label: "Stalled" },
  { id: "system", label: "System" },
  { id: "authored_recovered", label: "Outgoing Healed" },
  { id: "fallback", label: "Fallback" },
  { id: "skipped", label: "Skipped" },
  { id: "rerequested", label: "Re-Requested" },
  { id: "completed", label: "Verified" },
  { id: "auto_acked", label: "Auto Acked" },
  { id: "failed", label: "Failed" },
  { id: "cancelled", label: "Cancelled" },
] as const;

export const ZenReviewDiagnosticsPanel = React.memo(
  function ZenReviewDiagnosticsPanel() {
    const [events, setEvents] = useState<TeamDiagnosticEvent[]>([]);
    const [loading, setLoading] = useState(false);
    const [filterKind, setFilterKind] = useState<string>("all");

    const loadDiagnostics = useCallback(async () => {
      setLoading(true);
      try {
        const list = await getTeamDiagnostics();
        setEvents(list);
      } catch {
        // Ignore in non-tauri test environments
      } finally {
        setLoading(false);
      }
    }, []);

    // Fetch ONLY while Diagnostics panel is mounted (zero background IPC / CPU otherwise)
    useEffect(() => {
      void loadDiagnostics();
    }, [loadDiagnostics]);

    const handleClear = async () => {
      try {
        await clearTeamDiagnostics();
        setEvents([]);
      } catch {
        // ignore
      }
    };

    const filteredEvents = useMemo(() => {
      if (filterKind === "all") return events;
      return events.filter((ev) => ev.kind === filterKind);
    }, [events, filterKind]);

    return (
      <div
        className="rounded-2xl p-5 flex flex-col gap-3.5 h-full min-h-[420px]"
        style={{
          background: "var(--card-bg)",
          border: "1px solid var(--card-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Activity
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="text-sm font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              Auto-Review 진단 로그
            </span>
            <span
              className="text-xs font-mono-code px-2 py-0.5 rounded-full"
              style={{
                background: "var(--pill-bg)",
                color: "var(--text-muted)",
              }}
            >
              {filteredEvents.length} / {events.length}건
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDiagnostics()}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--accent)" }}
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              disabled={events.length === 0}
              onClick={() => void handleClear()}
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-40"
              style={{ color: "var(--text-muted)" }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Kind Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {FILTER_OPTIONS.map((opt) => {
            const active = filterKind === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterKind(opt.id)}
                className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-colors"
                style={{
                  background: active ? "var(--accent-soft)" : "var(--pill-bg)",
                  border: `1px solid ${
                    active ? "var(--accent-border)" : "var(--pill-border)"
                  }`,
                  color: active ? "var(--accent)" : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Full-Height Scrollable Diagnostics List */}
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
          {filteredEvents.length === 0 ? (
            <div
              className="rounded-xl px-4 py-10 text-center text-xs"
              style={{
                background: "var(--input-bg)",
                color: "var(--text-muted)",
              }}
            >
              {events.length === 0
                ? "기록된 진단 이벤트가 없습니다. PR 스킵, 재요청, 하급 Fallback 전환, 완료 검증 실패 또는 복구가 발생하면 최근 40건까지 이곳에 표시됩니다."
                : "선택한 필터에 해당하는 진단 이벤트가 없습니다."}
            </div>
          ) : (
            filteredEvents.map((ev, idx) => {
              const meta = KIND_META[ev.kind] ?? KIND_META.skipped;
              const repoShort = ev.repo_url.split("/").pop() ?? ev.repo_url;
              return (
                <div
                  key={`${ev.ts_ms}-${ev.pr_number}-${ev.reason}-${idx}`}
                  className="rounded-xl px-3.5 py-2.5 text-xs flex items-start justify-between gap-3"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--input-border)",
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="text-[11px] font-mono-code font-bold px-2 py-0.5 rounded-full"
                        style={{
                          background: meta.bg,
                          border: `1px solid ${meta.border}`,
                          color: meta.fg,
                        }}
                      >
                        {meta.label}
                      </span>
                      <span
                        className="font-mono-code font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {ev.pr_number > 0 ? `${repoShort} #${ev.pr_number}` : repoShort}
                      </span>
                      <span
                        className="font-mono-code text-[11px]"
                        style={{ color: "var(--accent)" }}
                      >
                        {ev.reason}
                      </span>
                      <span
                        className="font-mono-code text-[11px]"
                        style={{ color: "var(--text-faint)" }}
                      >
                        [{ev.source}]
                      </span>
                    </div>
                    {ev.detail && (
                      <div
                        className="text-xs font-mono-code break-words leading-relaxed"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {ev.detail}
                      </div>
                    )}
                  </div>
                  <span
                    className="text-[11px] font-mono-code shrink-0"
                    style={{ color: "var(--text-faint)" }}
                  >
                    {formatElapsed(Math.max(0, Date.now() - ev.ts_ms))}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    );
  }
);
