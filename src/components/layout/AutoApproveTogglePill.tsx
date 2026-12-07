import React, { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useUiStore } from "../../store/useUiStore";
import { setAutoApproveMode } from "../../services/tauriBridge";

/**
 * Compact header toggle placed immediately to the right of `TopBarStatusCapsule`
 * for unattended "퇴근 자동승인 모드" (off by default on every app launch).
 */
export const AutoApproveTogglePill = React.memo(function AutoApproveTogglePill() {
  const enabled = useUiStore((s) => s.autoApproveEnabled);
  const count = useUiStore((s) => s.autoApproveCount);
  const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
  const showToast = useUiStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await setAutoApproveMode(!enabled);
      setAutoApproveStatus(next);
      showToast(
        next.enabled
          ? "퇴근 자동승인 ON — 권한 승인 자동 처리 · PC 자동 절전 방지 활성(모니터는 꺼짐)"
          : "퇴근 자동승인 OFF — PC 자동 절전 방지 해제",
        next.enabled ? "success" : "info",
        2800
      );
    } catch (err) {
      showToast(`자동승인 전환 실패: ${String(err)}`, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      data-no-drag="true"
      disabled={busy}
      onClick={() => void handleToggle()}
      aria-pressed={enabled}
      title={
        enabled
          ? `퇴근 자동승인 ON (누적 ${count}건) · 백그라운드/잠금 상태에서도 권한 승인 자동 처리 · PC 자동 절전 방지 활성 (모니터는 정상 꺼짐)`
          : "퇴근 자동승인 OFF · 클릭하면 권한 승인 자동 처리 및 PC 자동 절전 방지를 켭니다"
      }
      className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full text-xs transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
        enabled ? "font-bold" : "jjdr-pill font-medium"
      }`}
      style={
        enabled
          ? {
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }
          : { color: "var(--text-secondary)" }
      }
    >
      {enabled && (
        <span
          className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
          style={{ background: "var(--warn-fg)" }}
        />
      )}
      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
      <span className="hidden md:inline">
        {enabled ? "자동승인 ON" : "자동승인"}
      </span>
      {enabled && count > 0 && (
        <span
          className="px-1.5 py-0.2 rounded-full text-[10px] font-mono-code font-bold tabular-nums"
          style={{
            background: "rgba(0, 0, 0, 0.22)",
            color: "var(--warn-fg)",
          }}
        >
          {count}
        </span>
      )}
    </button>
  );
});
