import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  getGeminiBridgeStatus,
  installGeminiBridgeHooks,
  isTauriRuntime,
  testGeminiBridgeEvent,
  uninstallGeminiBridgeHooks,
} from "../../services/tauriBridge";
import { useUiStore } from "../../store/useUiStore";
import type { GeminiBridgeStatus } from "../../types/domain";

function formatLastEventAge(ts?: number | null): string {
  if (!ts) return "never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

function formatTransitionTime(ts?: number | null): string {
  if (!ts) return "--:--:--";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface GeminiBridgeSettingsSectionProps {
  showTopDivider?: boolean;
}

export const GeminiBridgeSettingsSection = React.memo(
  function GeminiBridgeSettingsSection({
    showTopDivider = false,
  }: GeminiBridgeSettingsSectionProps) {
    const showToast = useUiStore((s) => s.showToast);
    const [status, setStatus] = useState<GeminiBridgeStatus | null>(null);
    const [expandedAddr, setExpandedAddr] = useState<string | null>(null);
    const [busy, setBusy] = useState<"load" | "install" | "uninstall" | "test" | null>(
      null
    );

    const refresh = useCallback(async () => {
      if (!isTauriRuntime()) return;
      setBusy("load");
      try {
        const res = await getGeminiBridgeStatus();
        setStatus(res);
      } catch {
        // Non-fatal in browser preview
      } finally {
        setBusy(null);
      }
    }, []);

    useEffect(() => {
      void refresh();
    }, [refresh]);

    const handleInstall = async () => {
      if (busy) return;
      setBusy("install");
      try {
        const res = await installGeminiBridgeHooks();
        setStatus(res);
        showToast("Gemini CLI 3-event bridge hooks enabled.", "success");
      } catch (err) {
        showToast(`Failed to enable Gemini hooks: ${String(err)}`, "error");
      } finally {
        setBusy(null);
      }
    };

    const handleUninstall = async () => {
      if (busy) return;
      setBusy("uninstall");
      try {
        const res = await uninstallGeminiBridgeHooks();
        setStatus(res);
        showToast(
          "Gemini CLI switched to Screen-Only Mode (0 hooks).",
          "info"
        );
      } catch (err) {
        showToast(`Failed to remove Gemini hooks: ${String(err)}`, "error");
      } finally {
        setBusy(null);
      }
    };

    const handleTest = async () => {
      if (busy) return;
      setBusy("test");
      try {
        const res = await testGeminiBridgeEvent("AfterAgent");
        setStatus(res);
        showToast("Gemini bridge loopback self-test passed.", "success");
      } catch (err) {
        showToast(`Gemini bridge self-test failed: ${String(err)}`, "error");
      } finally {
        setBusy(null);
      }
    };

    const handleCopyDiagnostics = useCallback(() => {
      if (!status) return;
      const snapshot = {
        running: status.running,
        port: status.port,
        hooks_installed: status.hooks_installed,
        events_received: status.events_received,
        last_event_name: status.last_event_name,
        last_matched_terminal: status.last_matched_terminal,
        sessions: status.sessions ?? [],
      };
      void navigator.clipboard
        ?.writeText(JSON.stringify(snapshot, null, 2))
        .then(() => showToast("Gemini bridge diagnostics copied.", "success", 1800))
        .catch(() => showToast("Failed to copy diagnostics.", "error"));
    }, [status, showToast]);

    const hooksEnabled = status?.hooks_installed ?? false;
    const isRunning = status?.running ?? false;
    const hooksSilent =
      hooksEnabled &&
      (status?.events_received ?? 0) === 0 &&
      (status?.sessions?.some((s) => s.mode === "screen") ?? false);

    return (
      <div
        id="settings-gemini-bridge"
        className={showTopDivider ? "pt-4 space-y-2.5" : "space-y-2.5"}
        style={
          showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
        }
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <Sparkles
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="font-bold text-xs"
              style={{ color: "var(--text-primary)" }}
            >
              Gemini CLI Status Bridge
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-mono-code px-2 py-0.5 rounded-full"
              style={{
                background: isRunning
                  ? "rgba(52, 211, 153, 0.14)"
                  : "var(--pill-bg)",
                color: isRunning ? "var(--status-ready)" : "var(--text-muted)",
              }}
            >
              <Radio className="w-2.5 h-2.5" />
              {isRunning
                ? `UDP 127.0.0.1:${status?.port}`
                : "Bridge Standby"}
            </span>
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full"
              style={{
                background: hooksEnabled
                  ? "rgba(99, 102, 241, 0.14)"
                  : "var(--pill-bg)",
                color: hooksEnabled ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {hooksEnabled ? (
                <>
                  <CheckCircle2 className="w-2.5 h-2.5" />
                  3-Event Hooks + Screen
                </>
              ) : (
                <>
                  <ShieldCheck className="w-2.5 h-2.5" />
                  Screen-Only (0 Hooks)
                </>
              )}
            </span>
          </div>
        </div>

        <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
          Tracks Gemini CLI <span className="font-mono-code">working</span>,{" "}
          <span className="font-mono-code">permission</span>, and{" "}
          <span className="font-mono-code">ready</span> states using only 3
          turn-boundary hooks (zero per-tool hooks, zero extra Node spawns) plus
          built-in TUI screen fallback.
        </p>

        {status && (
          <div
            className="rounded-xl px-3 py-2 text-[11px] flex items-center justify-between gap-2 flex-wrap"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--divider)",
              color: "var(--text-secondary)",
            }}
          >
            <div className="flex items-center gap-3 flex-wrap">
              <span>
                Live Gemini:{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  {status.active_gemini_terminals}
                </strong>
              </span>
              <span>
                Events:{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  {status.events_received}
                </strong>
              </span>
              <span>
                Last:{" "}
                <strong className="font-mono-code" style={{ color: "var(--text-primary)" }}>
                  {status.last_event_name
                    ? `${status.last_event_name} (${formatLastEventAge(status.last_event_ms)})`
                    : "none"}
                </strong>
              </span>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={busy !== null}
              className="p-1 rounded-full hover:bg-black/10 cursor-pointer disabled:opacity-50"
              style={{ color: "var(--text-muted)" }}
              title="Refresh bridge status"
            >
              <RefreshCw
                className={`w-3 h-3 ${busy === "load" ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        )}

        {status?.sessions && status.sessions.length > 0 && (
          <div
            className="rounded-xl px-3 py-2 space-y-1.5"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--divider)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div
                className="text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-muted)" }}
              >
                Active Gemini Sessions
              </div>
              {hooksSilent && (
                <span
                  className="text-[9.5px] font-medium px-1.5 py-0.5 rounded-full"
                  style={{
                    background: "rgba(245, 158, 11, 0.14)",
                    color: "var(--warn-fg)",
                  }}
                  title="Hooks are configured in ~/.gemini/settings.json, but 0 UDP packets arrived yet. Hardened Screen Fallback is active."
                >
                  0 Hook packets · Hardened Screen Fallback
                </span>
              )}
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {status.sessions.map((sess) => {
                const isHook = sess.mode === "hook";
                const isScreen = sess.mode === "screen";
                const transitions = sess.recent_transitions ?? [];
                const isExpanded = expandedAddr === sess.address;
                return (
                  <div key={sess.address} className="space-y-1">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedAddr((prev) =>
                          prev === sess.address ? null : sess.address
                        )
                      }
                      className="w-full flex items-center justify-between gap-2 text-[10.5px] font-mono-code text-left rounded-md px-1 py-0.5 hover:bg-black/5 cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {transitions.length > 0 ? (
                          isExpanded ? (
                            <ChevronDown className="w-3 h-3 shrink-0 opacity-60" />
                          ) : (
                            <ChevronRight className="w-3 h-3 shrink-0 opacity-60" />
                          )
                        ) : (
                          <span className="w-3 shrink-0" />
                        )}
                        <span
                          className="font-bold truncate"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {sess.address}
                        </span>
                        <span
                          className="px-1.5 py-0.2 rounded-full text-[9.5px] font-sans font-semibold shrink-0"
                          style={{
                            background: isHook
                              ? "rgba(99, 102, 241, 0.14)"
                              : isScreen
                              ? "rgba(245, 158, 11, 0.14)"
                              : "rgba(148, 163, 184, 0.14)",
                            color: isHook
                              ? "var(--accent)"
                              : isScreen
                              ? "var(--warn-fg)"
                              : "var(--text-muted)",
                          }}
                        >
                          {isHook ? "Hook" : isScreen ? "Screen" : "Untracked"}
                        </span>
                        <span
                          className="px-1.5 py-0.2 rounded-full text-[9.5px] shrink-0"
                          style={{
                            background: "var(--input-bg)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {sess.state} · T{sess.turn}
                        </span>
                        {sess.title_signal && sess.title_signal !== "unknown" && (
                          <span
                            className="px-1.5 py-0.2 rounded-full text-[9.5px] shrink-0"
                            style={{
                              background: "var(--input-bg)",
                              color:
                                sess.title_signal === "working"
                                  ? "var(--run-fg)"
                                  : sess.title_signal === "action_required"
                                  ? "var(--action-fg)"
                                  : "var(--ready-fg)",
                            }}
                            title={`OSC 0 Gemini CLI title signal: ${sess.title_signal}`}
                          >
                            {sess.title_signal === "working"
                              ? "✦ working"
                              : sess.title_signal === "action_required"
                              ? "✋ action"
                              : "◇ ready"}
                          </span>
                        )}
                        {sess.pending_done_verify && (
                          <span
                            className="px-1.5 py-0.2 rounded-full text-[9.5px] shrink-0"
                            style={{
                              background: "rgba(245, 158, 11, 0.14)",
                              color: "var(--warn-fg)",
                            }}
                            title="Verifying terminal quiescence before marking done"
                          >
                            verifying-quiet
                          </span>
                        )}
                        {sess.acked_locked && (
                          <span
                            className="text-[9.5px] shrink-0"
                            style={{ color: "var(--ready-fg)" }}
                            title="Stamped CLEARED; content fingerprint locked against re-open"
                          >
                            locked
                          </span>
                        )}
                      </div>
                      <span
                        className="text-[10px] truncate shrink-0"
                        style={{ color: "var(--text-faint)" }}
                      >
                        {sess.last_event_name}
                        {sess.last_event_ms
                          ? ` · ${formatLastEventAge(sess.last_event_ms)}`
                          : ""}
                      </span>
                    </button>
                    {isExpanded && transitions.length > 0 && (
                      <div
                        className="ml-4 pl-2 py-1 space-y-0.5 text-[9.5px] font-mono-code rounded-md"
                        style={{
                          borderLeft: "2px solid var(--divider)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {transitions.map((tr, idx) => (
                          <div
                            key={`${tr.ts_ms}-${idx}`}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="truncate">
                              {formatTransitionTime(tr.ts_ms)} [{tr.source}]{" "}
                              {tr.from_state}→{tr.to_state} (T{tr.turn})
                            </span>
                            <span className="shrink-0 opacity-75">
                              {tr.event}
                              {tr.note ? ` · ${tr.note}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void handleInstall()}
            disabled={busy !== null}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            style={{ color: "var(--accent)" }}
          >
            {busy === "install" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Wrench className="w-3 h-3" />
            )}
            <span>
              {hooksEnabled ? "Repair 3-Event Hooks" : "Enable 3-Event Hooks"}
            </span>
          </button>

          {hooksEnabled && (
            <button
              type="button"
              onClick={() => void handleUninstall()}
              disabled={busy !== null}
              className="jjdr-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
              title="Remove ~/.gemini/settings.json hooks and rely solely on built-in screen parsing"
            >
              {busy === "uninstall" ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <ShieldCheck className="w-3 h-3" />
              )}
              <span>Screen-Only Mode (0 Hooks)</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleTest()}
            disabled={busy !== null}
            className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50"
            style={{ color: "var(--text-muted)" }}
          >
            {busy === "test" ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Activity className="w-3 h-3" />
            )}
            <span>Test Bridge</span>
          </button>

          {status && (
            <button
              type="button"
              onClick={handleCopyDiagnostics}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
              style={{ color: "var(--text-muted)" }}
              title="Copy JSON snapshot of bridge status and recent session transitions"
            >
              <Copy className="w-3 h-3" />
              <span>Copy Diagnostics</span>
            </button>
          )}
        </div>
      </div>
    );
  }
);
