import React, { useEffect, useRef } from "react";

export interface ZenPebbleStampStubProps {
  queueIndex: number;
  queueTotal: number;
  remainingCount: number;
  accentColor: string;
  isApproval: boolean;
  narrow: boolean;
  tearActive: boolean;
  stampPulseNonce: number;
  onTrigger: () => void;
  onSkip?: () => void;
}

const HOLD_TRIGGER_MS = 200;
const RING_SIZE = 84;
const RING_RADIUS = 36;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const MAX_PEBBLES = 6;
const VERTICAL_DOTS = Array.from({ length: 13 }, (_, i) => 22 + i * 16);
const HORIZONTAL_DOTS = Array.from({ length: 18 }, (_, i) => 22 + i * 18);

/**
 * Integrated Z1 perforated stamp stub (Zero-Blur, 60fps ref-driven, 0-idle CPU):
 * - Hold 200ms to fill the crimson SVG pressure ring -> rotary punch & slam.
 * - Quick tap fills rapidly (80ms) -> rotary punch & slam so rapid clears stay crisp.
 * - Keyboard Ctrl+Enter pulses the same rotary core via `stampPulseNonce`.
 */
export const ZenPebbleStampStub = React.memo(function ZenPebbleStampStub({
  queueIndex,
  queueTotal,
  remainingCount,
  accentColor,
  isApproval,
  narrow,
  tearActive,
  stampPulseNonce,
  onTrigger,
  onSkip,
}: ZenPebbleStampStubProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const actuatorRef = useRef<HTMLDivElement | null>(null);
  const ringCircleRef = useRef<SVGCircleElement | null>(null);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const punchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(false);
  const triggeredRef = useRef(false);
  const prevPulseNonceRef = useRef(stampPulseNonce);

  const stopPressAnim = () => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (tapTimerRef.current !== null) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
  };

  const triggerRotaryPunch = () => {
    const core = actuatorRef.current;
    if (!core) return;
    if (punchTimerRef.current !== null) {
      clearTimeout(punchTimerRef.current);
      punchTimerRef.current = null;
    }
    core.style.transition = "transform 110ms ease-out";
    core.style.transform = "scale(0.85) rotate(22deg)";
    punchTimerRef.current = setTimeout(() => {
      punchTimerRef.current = null;
      if (actuatorRef.current) {
        actuatorRef.current.style.transition =
          "transform 240ms cubic-bezier(0.22, 1.35, 0.36, 1)";
        actuatorRef.current.style.transform = "scale(1) rotate(0deg)";
      }
    }, 145);
  };

  useEffect(() => {
    if (stampPulseNonce !== prevPulseNonceRef.current) {
      prevPulseNonceRef.current = stampPulseNonce;
      triggerRotaryPunch();
    }
  }, [stampPulseNonce]);

  useEffect(() => {
    return () => {
      stopPressAnim();
      if (punchTimerRef.current !== null) {
        clearTimeout(punchTimerRef.current);
        punchTimerRef.current = null;
      }
    };
  }, []);

  const setRingProgress = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    const circle = ringCircleRef.current;
    if (circle) {
      circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - clamped));
    }
    const core = actuatorRef.current;
    if (core) {
      const s = (1 - clamped * 0.1).toFixed(3);
      const deg = (clamped * 14).toFixed(1);
      core.style.transform = `scale(${s}) rotate(${deg}deg)`;
    }
  };

  const resetGauge = () => {
    const circle = ringCircleRef.current;
    if (circle) {
      circle.style.transition = "stroke-dashoffset 200ms ease-out";
      circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    }
  };

  const cancelVisualPress = () => {
    resetGauge();
    const core = actuatorRef.current;
    if (core) {
      core.style.transition =
        "transform 220ms cubic-bezier(0.22, 1.35, 0.36, 1)";
      core.style.transform = "scale(1) rotate(0deg)";
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (tearActive || e.button !== 0 || activeRef.current) return;
    stopPressAnim();
    activeRef.current = true;
    triggeredRef.current = false;
    if (btnRef.current) btnRef.current.style.cursor = "grabbing";

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if pointer capture unsupported
    }

    if (ringCircleRef.current) {
      ringCircleRef.current.style.transition = `stroke-dashoffset ${HOLD_TRIGGER_MS}ms linear`;
    }
    if (actuatorRef.current) {
      actuatorRef.current.style.transition = `transform ${HOLD_TRIGGER_MS}ms linear`;
    }
    setRingProgress(1);

    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      if (!activeRef.current) return;
      triggeredRef.current = true;
      activeRef.current = false;
      if (btnRef.current) btnRef.current.style.cursor = "pointer";
      resetGauge();
      triggerRotaryPunch();
      onTrigger();
    }, HOLD_TRIGGER_MS);
  };

  const handlePointerUp = () => {
    if (!activeRef.current) return;
    stopPressAnim();
    activeRef.current = false;
    if (btnRef.current) btnRef.current.style.cursor = "pointer";
    if (triggeredRef.current) return;

    if (ringCircleRef.current) {
      ringCircleRef.current.style.transition = "stroke-dashoffset 80ms ease-out";
    }
    if (actuatorRef.current) {
      actuatorRef.current.style.transition = "transform 80ms ease-out";
    }
    setRingProgress(1);
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      resetGauge();
      triggerRotaryPunch();
      onTrigger();
    }, 80);
  };

  const handlePointerCancel = () => {
    if (!activeRef.current) return;
    stopPressAnim();
    activeRef.current = false;
    if (btnRef.current) btnRef.current.style.cursor = "pointer";
    cancelVisualPress();
  };

  const visiblePebbleCount = Math.min(Math.max(1, queueTotal), MAX_PEBBLES);
  const activePebbleIdx =
    queueTotal <= MAX_PEBBLES
      ? Math.max(0, Math.min(visiblePebbleCount - 1, queueIndex - 1))
      : Math.min(
          visiblePebbleCount - 1,
          Math.floor(((queueIndex - 1) / Math.max(1, queueTotal - 1)) * (visiblePebbleCount - 1))
        );

  const tearClass = tearActive
    ? narrow
      ? "zen-pebble-stub-tear-bottom"
      : "zen-pebble-stub-tear"
    : "";

  const stampTooltip = isApproval
    ? "Press or hold Stamp to approve & advance (Ctrl+Enter)"
    : remainingCount > 0
    ? `Press or hold Stamp to clear & load next card (${remainingCount} queued · Ctrl+Enter)`
    : "Press or hold Stamp to clear the last card (All Clear · Ctrl+Enter)";

  return (
    <div
      className={`relative shrink-0 flex items-center select-none ${
        narrow
          ? "w-full flex-row justify-between px-6 py-4"
          : "w-[142px] flex-col justify-between px-4 py-5"
      } ${tearClass}`}
      style={{
        background: "var(--card-hover-bg)",
        borderRadius: narrow ? "0 0 32px 32px" : "0 32px 32px 0",
      }}
    >
      {/* Precision SVG Dotted Perforation Seam */}
      {narrow ? (
        <svg
          width="350"
          height="8"
          viewBox="0 0 350 8"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute left-5 right-5 top-[-4px] w-[calc(100%-40px)] h-2 z-10"
        >
          {HORIZONTAL_DOTS.map((cx) => (
            <circle key={cx} cx={cx} cy="4" r="1.55" fill="var(--divider)" />
          ))}
        </svg>
      ) : (
        <svg
          width="8"
          height="236"
          viewBox="0 0 8 236"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute top-4 bottom-4 left-[-4px] h-[calc(100%-32px)] w-2 z-10"
        >
          {VERTICAL_DOTS.map((cy) => (
            <circle key={cy} cx="4" cy={cy} r="1.55" fill="var(--divider)" />
          ))}
        </svg>
      )}

      {/* Queue Progress Pebbles */}
      <div
        className="flex flex-col items-center gap-1.5"
        title={`Card ${queueIndex} of ${queueTotal}`}
      >
        <div className="flex items-center gap-1">
          {Array.from({ length: visiblePebbleCount }, (_, idx) => {
            const isActive = idx === activePebbleIdx;
            return (
              <span
                key={idx}
                className="rounded-full"
                style={{
                  width: isActive ? "12px" : "5px",
                  height: "5px",
                  background: isActive ? accentColor : "var(--divider)",
                }}
              />
            );
          })}
        </div>
        <span
          className="text-[11px] font-mono-code font-bold tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          {queueIndex} / {queueTotal}
        </span>
      </div>

      {/* Concentric Rotary Mechanical Stamp Pad */}
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (tearActive) return;
            triggerRotaryPunch();
            onTrigger();
          }
        }}
        title={stampTooltip}
        ref={btnRef}
        className="zen-pebble-stamp-btn relative rounded-full flex items-center justify-center focus:outline-none shrink-0 cursor-pointer"
        style={{
          width: `${RING_SIZE}px`,
          height: `${RING_SIZE}px`,
          background: "var(--input-bg)",
          border: "1.5px solid var(--card-border)",
        }}
      >
        <svg
          width={RING_SIZE}
          height={RING_SIZE}
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="var(--divider)"
            strokeWidth="1.8"
            strokeDasharray="3 5"
          />
          <circle
            ref={ringCircleRef}
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="#fb4d67"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE}
            transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          />
        </svg>

        <div
          ref={actuatorRef}
          className="w-[58px] h-[58px] rounded-full flex flex-col items-center justify-center text-white font-mono-code"
          style={{
            background: "linear-gradient(155deg, #fb4d67 0%, #c81e3f 100%)",
            boxShadow:
              "inset 0 2px 4px rgba(255,255,255,0.28), 0 6px 14px -4px rgba(200,30,63,0.48)",
          }}
        >
          <span className="text-[11px] font-black tracking-widest leading-none">
            {isApproval ? "OK!" : "STAMP"}
          </span>
          <span className="text-[10px] opacity-85 mt-0.5">^↵</span>
        </div>
      </button>

      {/* Soft Pill Skip Action */}
      {onSkip ? (
        <button
          type="button"
          onClick={onSkip}
          title={
            remainingCount > 0
              ? `Skip to next queued card (${remainingCount} waiting · Ctrl+N)`
              : "Last card in queue (Ctrl+N)"
          }
          className="jjdr-pill px-3 py-1 rounded-full text-[11px] font-mono-code font-semibold cursor-pointer shrink-0 transition-opacity hover:opacity-90"
          style={{
            color:
              remainingCount > 0 ? "var(--text-secondary)" : "var(--text-faint)",
          }}
        >
          Skip
        </button>
      ) : (
        <span
          className="text-[10px] font-mono-code font-semibold"
          style={{ color: "var(--text-faint)" }}
        >
          ^N Skip
        </span>
      )}
    </div>
  );
});
