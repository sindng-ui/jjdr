import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Check, Copy, RefreshCw, Trash2 } from "lucide-react";
import type { TeamDiagnosticEvent } from "../../../types/domain";
import {
  clearTeamDiagnostics,
  getTeamDiagnostics,
} from "../../../services/tauriBridge";
import { useAppStore } from "../../../store/useAppStore";
import { formatElapsed } from "../../../utils/format";
import {
  formatDiagnosticsClipboardText,
  resolveDiagnosticHint,
  type DiagnosticHintTone,
} from "../../../utils/reviewDiagnosticsHint";
import { ReviewDiagnosticsLiveSummary } from "./ReviewDiagnosticsLiveSummary";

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

const HINT_TONE_STYLE: Record<
  DiagnosticHintTone,
  { bg: string; fg: string; border: string }
> = {
  error: {
    bg: "var(--action-soft)",
    fg: "var(--action-fg)",
    border: "var(--action-border)",
  },
  warn: {
    bg: "var(--warn-soft)",
    fg: "var(--warn-fg)",
    border: "var(--warn-border)",
  },
  ok: {
    bg: "var(--ready-soft)",
    fg: "var(--ready-fg)",
    border: "var(--ready-border)",
  },
  info: {
    bg: "var(--pill-bg)",
    fg: "var(--text-secondary)",
    border: "var(--pill-border)",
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
    const [copied, setCopied] = useState(false);
    const copyTimerRef = useRef<number | null>(null);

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
      return () => {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
      };
    }, [loadDiagnostics]);

    const handleClear = useCallback(async () => {
      try {
        await clearTeamDiagnostics();
        setEvents([]);
      } catch {
        // ignore
      }
    }, []);

    const handleCopyDiagnostics = useCallback(async () => {
      const store = useAppStore.getState();
      const snap = store.teamSnapshot;
      const team = store.settings.team;
      const payload = formatDiagnosticsClipboardText(
        {
          enabled: team?.enabled ?? false,
          state: snap?.state ?? null,
          githubId: snap?.github_id ?? null,
          hostOverride: team?.github_host_override ?? "",
          idOverride: team?.github_id_override ?? "",
          watchedRepos: snap?.watched_repos ?? [],
          rateLimitRemaining: snap?.rate_limit_remaining ?? null,
          etagHits: snap?.etag_hit_count ?? 0,
          lastError: snap?.last_error ?? null,
        },
        events
      );
      try {
        await navigator.clipboard.writeText(payload);
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1800);
      } catch {
        // Clipboard unavailable in restricted environment
      }
    }, [events]);

    const filteredEvents = useMemo(() => {
      if (filterKind === "all") return events;
      return events.filter((ev) => ev.kind === filterKind);
    }, [events, filterKind]);

    const hasFailedEvents = useMemo(
      () => events.some((ev) => ev.kind === "failed"),
      [events]
    );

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
              onClick={() => void handleCopyDiagnostics()}
              title="현재 연결 요약과 최근 진단 로그를 클립보드에 복사합니다"
              className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
              style={{
                color: copied ? "var(--ready-fg)" : "var(--text-secondary)",
              }}
            >
              {copied ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copied ? "Copied!" : "Copy Diagnostics"}</span>
            </button>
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

        {/* Isolated Live Connection & Multi-Host Summary Card */}
        <ReviewDiagnosticsLiveSummary hasFailedEvents={hasFailedEvents} />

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
              const hint = resolveDiagnosticHint(ev);
              const hintStyle = hint ? HINT_TONE_STYLE[hint.tone] : null;
              return (
                <div
                  key={`${ev.ts_ms}-${ev.pr_number}-${ev.reason}-${idx}`}
                  className="rounded-xl px-3.5 py-2.5 text-xs flex items-start justify-between gap-3"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--input-border)",
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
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
                    {hint && hintStyle && (
                      <div
                        className="rounded-lg px-2.5 py-1.5 text-[11px] leading-relaxed"
                        style={{
                          background: hintStyle.bg,
                          border: `1px solid ${hintStyle.border}`,
                          color: hintStyle.fg,
                        }}
                      >
                        <span className="font-bold mr-1.5">{hint.title}:</span>
                        <span>{hint.guide}</span>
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
