import React, { useCallback, useEffect, useState } from "react";
import { Activity, Copy, RotateCcw, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  getPerfMetricsSnapshot,
  resetPerfMetrics,
  setPerfHudActive,
  type PerfMetricsSnapshot,
} from "../../utils/perfMetrics";
import { startPerfHudProbes } from "../../utils/perfHudProbes";
import { isTauriRuntime } from "../../services/tauriBridge";
import { getRuntimePerfStats } from "../../services/tauriMaintenanceBridge";
import type { RuntimePerfStats } from "../../types/domain";

interface StoreSizeSnapshot {
  terminals: number;
  previews: number;
  ackTurns: number;
  worktreeMeta: number;
  autoMission: number;
  allSessions: number;
}

function readStoreSizes(): StoreSizeSnapshot {
  const app = useAppStore.getState();
  return {
    terminals: Object.keys(app.terminals).length,
    previews: Object.keys(app.previews).length,
    ackTurns: Object.keys(app.ackTurns).length,
    worktreeMeta: Object.keys(app.worktreeMeta).length,
    autoMission: Object.keys(app.autoMissionByWorktree).length,
    allSessions: app.computed.allSessions.length,
  };
}

/**
 * Lazy-mounted, Zero-Blur floating runtime performance HUD (`Ctrl+Shift+Alt+P`).
 * Holds zero reactive whole-map store subscriptions — samples via `getState()` on a 1.5s interval
 * only while open, and costs 0 CPU/RAM when closed.
 */
export const PerfProfilerHud = React.memo(function PerfProfilerHud() {
  const setPerfHudOpen = useUiStore((s) => s.setPerfHudOpen);
  const showToast = useUiStore((s) => s.showToast);

  const [metrics, setMetrics] = useState<PerfMetricsSnapshot>(() =>
    getPerfMetricsSnapshot()
  );
  const [storeSizes, setStoreSizes] = useState<StoreSizeSnapshot>(() =>
    readStoreSizes()
  );
  const [rustStats, setRustStats] = useState<RuntimePerfStats | null>(null);

  useEffect(() => {
    setPerfHudActive(true);
    const stopProbes = startPerfHudProbes();
    let cancelled = false;

    const refreshFe = () => {
      if (cancelled) return;
      setMetrics(getPerfMetricsSnapshot());
      setStoreSizes(readStoreSizes());
    };

    const refreshRust = () => {
      if (!isTauriRuntime()) return;
      void getRuntimePerfStats()
        .then((res) => {
          if (!cancelled) setRustStats(res);
        })
        .catch(() => {});
    };

    refreshFe();
    refreshRust();

    const feTimer = setInterval(refreshFe, 1_500);
    const rustTimer = setInterval(refreshRust, 2_500);

    return () => {
      cancelled = true;
      stopProbes();
      clearInterval(feTimer);
      clearInterval(rustTimer);
      setPerfHudActive(false);
    };
  }, []);

  const handleReset = useCallback(() => {
    resetPerfMetrics();
    setMetrics(getPerfMetricsSnapshot());
  }, []);

  const handleCopy = useCallback(() => {
    const payload = {
      capturedAt: new Date().toISOString(),
      feMetrics: getPerfMetricsSnapshot(),
      storeSizes: readStoreSizes(),
      rustStats,
    };
    void navigator.clipboard
      ?.writeText(JSON.stringify(payload, null, 2))
      .then(() => showToast("성능 스냅샷을 클립보드에 복사했습니다.", "success"))
      .catch(() => {});
  }, [rustStats, showToast]);

  const symbolRamMb = rustStats
    ? Math.round((rustStats.symbol_index_ram_bytes / (1024 * 1024)) * 10) / 10
    : null;

  return (
    <div
      className="fixed bottom-3 right-3 z-[90] w-[300px] rounded-2xl p-3 text-[11px] font-mono-code shadow-2xl select-none"
      style={{
        background: "var(--surface-elevated)",
        border: "1px solid var(--border-strong)",
        color: "var(--text-primary)",
      }}
    >
      <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-white/10">
        <div className="flex items-center gap-1.5 font-semibold text-xs">
          <Activity className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />
          <span>Perf HUD</span>
          <span
            className="text-[10px] font-normal px-1.5 py-0.5 rounded-full"
            style={{ background: "var(--pill-bg)", color: "var(--text-muted)" }}
          >
            Ctrl+Shift+Alt+P
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleReset}
            title="카운터 초기화"
            className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={handleCopy}
            title="JSON 스냅샷 복사"
            className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Copy className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => setPerfHudOpen(false)}
            title="닫기"
            className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-1.5 leading-tight">
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Batch Rate</span>
          <span>
            {metrics.applyBatchHz} Hz ({metrics.applyBatchTotal})
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Worker Full</span>
          <span>
            {metrics.workerFullAvgMs}ms (p95 {metrics.workerFullP95Ms}ms · #{metrics.workerFullCount})
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Preview / Elapsed</span>
          <span>
            {metrics.workerPreviewAvgMs}ms (#{metrics.workerPreviewDeltaCount} / #{metrics.workerElapsedDeltaCount} / noop #{metrics.workerNoopCount})
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>JS Heap</span>
          <span>
            {metrics.jsHeapUsedMb !== null
              ? `${metrics.jsHeapUsedMb} / ${metrics.jsHeapLimitMb} MB`
              : "N/A"}
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>FE Maps</span>
          <span>
            T:{storeSizes.terminals} P:{storeSizes.previews} S:{storeSizes.allSessions} M:{storeSizes.worktreeMeta}
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>XTerm Active</span>
          <span>
            {metrics.xtermActiveCount} (Q {Math.round(metrics.xtermQueuedBytes / 1024)} KB)
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Input→Paint</span>
          <span>
            {metrics.inpCount > 0
              ? `${metrics.inpLastMs}ms (p50 ${metrics.inpP50Ms} / p95 ${metrics.inpP95Ms} · #${metrics.inpCount})`
              : "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Long Frames</span>
          <span>
            {metrics.longFrameCount} (&gt;50ms · max {metrics.maxFrameMs}ms)
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Git Scan</span>
          <span>
            {metrics.lastWorktreeScanMs > 0
              ? `${metrics.lastWorktreeScanMs}ms (#${metrics.worktreeScanCount})`
              : "—"}
          </span>
        </div>
        <div className="flex justify-between">
          <span style={{ color: "var(--text-muted)" }}>Echo / Backpr</span>
          <span>
            fast #{metrics.xtermImmediateEchoCount} · coal #{metrics.workerBackpressureCoalesced}
          </span>
        </div>
        {rustStats && (
          <div className="pt-1.5 mt-1.5 border-t border-white/10 space-y-1">
            <div className="flex justify-between">
              <span style={{ color: "var(--text-muted)" }}>Rust Hub / PTY</span>
              <span>
                T:{rustStats.terminal_count} P:{rustStats.preview_count} PTY:{rustStats.attached_streams}
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: "var(--text-muted)" }}>File / Sym Idx</span>
              <span>
                {rustStats.file_index_projects}p/{rustStats.file_index_files}f · {symbolRamMb} MB
              </span>
            </div>
            <div className="flex justify-between">
              <span style={{ color: "var(--text-muted)" }}>Auto-Rev Jobs</span>
              <span>{rustStats.auto_review_jobs}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
