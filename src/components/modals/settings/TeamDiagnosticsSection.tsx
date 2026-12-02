import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Trash2,
} from "lucide-react";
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
};

export const TeamDiagnosticsSection = React.memo(
  function TeamDiagnosticsSection() {
    const [open, setOpen] = useState(false);
    const [events, setEvents] = useState<TeamDiagnosticEvent[]>([]);
    const [loading, setLoading] = useState(false);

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

    // Lazy fetch ONLY when expanded (zero background IPC / CPU while collapsed)
    useEffect(() => {
      if (!open) return;
      void loadDiagnostics();
    }, [open, loadDiagnostics]);

    const handleClear = async (e: React.MouseEvent) => {
      e.stopPropagation();
      try {
        await clearTeamDiagnostics();
        setEvents([]);
      } catch {
        // ignore
      }
    };

    const handleRefresh = (e: React.MouseEvent) => {
      e.stopPropagation();
      void loadDiagnostics();
    };

    return (
      <div
        className="rounded-2xl p-3.5 space-y-2.5"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex-1 min-w-0 inline-flex items-center gap-1.5 text-left cursor-pointer"
          >
            {open ? (
              <ChevronDown
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--text-muted)" }}
              />
            ) : (
              <ChevronRight
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--text-muted)" }}
              />
            )}
            <Activity
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs truncate"
              style={{ color: "var(--text-primary)" }}
            >
              5. Auto-Review 진단 로그 (스킵 · 재요청 · 완료 검증)
            </span>
            {open && (
              <span
                className="text-[10.5px] font-mono-code px-1.5 py-0.5 rounded-full shrink-0"
                style={{
                  background: "var(--pill-bg)",
                  color: "var(--text-muted)",
                }}
              >
                최근 {events.length}건
              </span>
            )}
          </button>

          {open && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={loading}
                onClick={handleRefresh}
                title="진단 로그 새로고침"
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ color: "var(--accent)" }}
              >
                <RefreshCw
                  className={`w-2.5 h-2.5 ${loading ? "animate-spin" : ""}`}
                />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                disabled={events.length === 0}
                onClick={(e) => void handleClear(e)}
                title="진단 로그 비우기"
                className="jjdr-pill inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ color: "var(--text-muted)" }}
              >
                <Trash2 className="w-2.5 h-2.5" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </div>

        {open && (
          <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5">
            {events.length === 0 ? (
              <div
                className="rounded-xl px-3 py-4 text-center text-[11px]"
                style={{
                  background: "var(--card-bg)",
                  color: "var(--text-muted)",
                }}
              >
                기록된 진단 이벤트가 없습니다. PR 스킵, 재요청, 완료 검증 실패 또는
                복구가 발생하면 최근 40건까지 이곳에 표시됩니다.
              </div>
            ) : (
              events.map((ev, idx) => {
                const meta = KIND_META[ev.kind] ?? KIND_META.skipped;
                const repoShort = ev.repo_url.split("/").pop() ?? ev.repo_url;
                return (
                  <div
                    key={`${ev.ts_ms}-${ev.pr_number}-${ev.reason}-${idx}`}
                    className="rounded-xl px-2.5 py-2 text-[11px] flex items-start justify-between gap-2"
                    style={{
                      background: "var(--card-bg)",
                      border: "1px solid var(--card-border)",
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="text-[10px] font-mono-code font-bold px-1.5 py-0.2 rounded-full"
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
                          {repoShort} #{ev.pr_number}
                        </span>
                        <span
                          className="font-mono-code text-[10.5px]"
                          style={{ color: "var(--accent)" }}
                        >
                          {ev.reason}
                        </span>
                        <span
                          className="font-mono-code text-[10px]"
                          style={{ color: "var(--text-faint)" }}
                        >
                          [{ev.source}]
                        </span>
                      </div>
                      {ev.detail && (
                        <div
                          className="text-[10.5px] font-mono-code break-words"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {ev.detail}
                        </div>
                      )}
                    </div>
                    <span
                      className="text-[10px] font-mono-code shrink-0"
                      style={{ color: "var(--text-faint)" }}
                    >
                      {formatElapsed(Math.max(0, Date.now() - ev.ts_ms))}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  }
);
