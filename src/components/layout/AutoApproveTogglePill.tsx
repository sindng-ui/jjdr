import React, { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { setAutoApproveMode } from "../../services/tauriBridge";

/**
 * Compact header toggle placed immediately to the right of `TopBarStatusCapsule`
 * for unattended "퇴근 자동승인 모드" (off by default on every app launch).
 * Features a 1-shot GPU odometer rolling counter + pulse burst when approvals increment,
 * without remounting the button DOM node.
 */
export const AutoApproveTogglePill = React.memo(function AutoApproveTogglePill() {
  const enabled = useUiStore((s) => s.autoApproveEnabled);
  const count = useUiStore((s) => s.autoApproveCount);
  const scope = useUiStore((s) => s.autoApproveScope);
  const setAutoApproveStatus = useUiStore((s) => s.setAutoApproveStatus);
  const showToast = useUiStore((s) => s.showToast);
  const lowPower = useAppStore((s) => s.settings.low_power_animations ?? false);

  const [busy, setBusy] = useState(false);
  const [burstKey, setBurstKey] = useState(0);
  const [burstActive, setBurstActive] = useState(false);
  const [roll, setRoll] = useState<{
    prev: number;
    next: number;
    key: number;
  } | null>(null);
  const prevCountRef = useRef(count);
  const rollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!enabled) {
      setBurstActive(false);
      setBurstKey(0);
      setRoll(null);
      prevCountRef.current = count;
      return;
    }
    const prev = prevCountRef.current;
    prevCountRef.current = count;
    if (count <= prev || lowPower) return;

    setBurstKey((k) => k + 1);
    setBurstActive(true);
    setRoll((r) => ({ prev, next: count, key: (r?.key ?? 0) + 1 }));

    if (rollTimerRef.current !== null) clearTimeout(rollTimerRef.current);
    rollTimerRef.current = setTimeout(() => {
      rollTimerRef.current = null;
      setRoll(null);
    }, 300);

    if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
    burstTimerRef.current = setTimeout(() => {
      burstTimerRef.current = null;
      setBurstActive(false);
    }, 520);
  }, [count, enabled, lowPower]);

  useEffect(() => {
    return () => {
      if (rollTimerRef.current !== null) clearTimeout(rollTimerRef.current);
      if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current);
    };
  }, []);

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await setAutoApproveMode(!enabled);
      setAutoApproveStatus(next);
      const effectiveScope = next.scope ?? scope;
      const scopeDesc =
        effectiveScope === "all"
          ? "전체 세션(개발 워크트리 포함)"
          : "자동 리뷰 전용(개발 워크트리는 수동 확인)";
      showToast(
        next.enabled
          ? `자동승인 ON (${scopeDesc}) · PC 자동 절전 방지 활성(모니터는 꺼짐)`
          : "자동승인 OFF — PC 자동 절전 방지 해제",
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
          ? scope === "all"
            ? `자동승인 ON · 전체 세션 (누적 ${count}건) · 자동 리뷰 및 개발 워크트리 권한 프롬프트 자동 처리 · PC 자동 절전 방지 활성 (설정에서 범위 변경 가능)`
            : `자동승인 ON · 자동 리뷰 전용 (누적 ${count}건) · PR 자동 리뷰 세션만 자동 처리(개발 워크트리는 수동 확인) · PC 자동 절전 방지 활성 (설정에서 범위 변경 가능)`
          : scope === "all"
            ? "자동승인 OFF (범위: 전체 세션) · 클릭하면 자동 승인 및 PC 자동 절전 방지를 켭니다"
            : "자동승인 OFF (범위: 자동 리뷰 전용) · 클릭하면 PR 자동 리뷰 자동 승인 및 PC 자동 절전 방지를 켭니다"
      }
      className={`relative inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11.5px] transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
        enabled ? "font-semibold" : "jjdr-ghost-btn font-medium"
      } ${burstActive && enabled ? "jjdr-auto-approve-burst" : ""}`}
      style={
        enabled
          ? {
              background: "var(--warn-soft)",
              border: "1px solid var(--warn-border)",
              color: "var(--warn-fg)",
            }
          : { color: "var(--text-muted)" }
      }
    >
      {enabled && (
        <span
          className="w-1.5 h-1.5 rounded-full jjdr-dot-pulse shrink-0"
          style={{ background: "var(--warn-fg)" }}
        />
      )}
      <ShieldCheck
        className={`w-3.5 h-3.5 shrink-0 ${
          burstActive && enabled ? "jjdr-shield-pop" : ""
        }`}
      />
      <span className="hidden md:inline">
        {enabled
          ? scope === "all"
            ? "자동승인 ON · 전체"
            : "자동승인 ON · 리뷰"
          : "자동승인"}
      </span>
      {enabled && count > 0 && (
        <span
          className="relative inline-flex items-center justify-center min-w-[18px] h-4 px-1.5 rounded-full text-[10px] font-mono-code font-bold tabular-nums overflow-hidden"
          style={{
            background: "rgba(0, 0, 0, 0.22)",
            color: "var(--warn-fg)",
          }}
        >
          {roll ? (
            <>
              <span
                key={`out-${roll.key}`}
                className="jjdr-digit-roll-out absolute inset-0 flex items-center justify-center"
              >
                {roll.prev}
              </span>
              <span
                key={`in-${roll.key}`}
                className="jjdr-digit-roll-in flex items-center justify-center"
              >
                {roll.next}
              </span>
            </>
          ) : (
            <span>{count}</span>
          )}
        </span>
      )}
      {burstActive && burstKey > 0 && enabled && (
        <span
          key={`plus-${burstKey}`}
          className="jjdr-plus-one-float pointer-events-none absolute -top-2 right-1 text-[10px] font-mono-code font-black"
          style={{ color: "var(--warn-fg)" }}
        >
          +1
        </span>
      )}
    </button>
  );
});
