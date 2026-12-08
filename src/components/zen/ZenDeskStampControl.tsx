import React, { useEffect, useRef, useState } from "react";

interface ZenDeskStampControlProps {
  remainingCount: number;
  onPressProgress?: (ratio: number) => void;
  onTrigger: () => void;
  label?: string;
  titleOverride?: string;
}

const HOLD_TRIGGER_MS = 200;
const RING_RADIUS = 33;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * Executive Walnut & Brushed-Brass Desk Stamp control (Zero-Blur, 60fps ref-driven):
 * - Hold 200ms to physically compress the stamp into the ink pad (circular SVG pressure gauge fills) -> auto-slam!
 * - Quick single tap also performs a crisp 110ms spring press-down -> slam so fast keyboard/mouse work stays snappy.
 */
export const ZenDeskStampControl = React.memo(function ZenDeskStampControl({
  remainingCount,
  onPressProgress,
  onTrigger,
  label,
  titleOverride,
}: ZenDeskStampControlProps) {
  const stampHeadRef = useRef<HTMLDivElement | null>(null);
  const ringCircleRef = useRef<SVGCircleElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(false);
  const triggeredRef = useRef(false);
  const [pressing, setPressing] = useState(false);

  const setVisualProgress = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    const head = stampHeadRef.current;
    if (head) {
      const ty = (clamped * 11).toFixed(1);
      const sy = (1 - clamped * 0.08).toFixed(3);
      head.style.transform = `translateY(${ty}px) scaleY(${sy})`;
    }
    const circle = ringCircleRef.current;
    if (circle) {
      circle.style.strokeDashoffset = String(
        RING_CIRCUMFERENCE * (1 - clamped)
      );
    }
    onPressProgress?.(clamped);
  };

  const stopAnim = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (clickTimerRef.current !== null) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopAnim();
    };
  }, []);

  const releaseSpring = () => {
    const head = stampHeadRef.current;
    if (head) {
      head.style.transition =
        "transform 260ms cubic-bezier(0.22, 1.35, 0.36, 1)";
      head.style.transform = "translateY(0px) scaleY(1)";
    }
    const circle = ringCircleRef.current;
    if (circle) {
      circle.style.transition = "stroke-dashoffset 220ms ease-out";
      circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
    }
    onPressProgress?.(0);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || activeRef.current) return;
    stopAnim();
    activeRef.current = true;
    triggeredRef.current = false;
    setPressing(true);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported
    }

    if (stampHeadRef.current) stampHeadRef.current.style.transition = "none";
    if (ringCircleRef.current) ringCircleRef.current.style.transition = "none";

    const startMs = performance.now();
    const tick = (now: number) => {
      if (!activeRef.current) return;
      const ratio = Math.min(1, (now - startMs) / HOLD_TRIGGER_MS);
      setVisualProgress(ratio);
      if (ratio >= 1) {
        triggeredRef.current = true;
        activeRef.current = false;
        setPressing(false);
        releaseSpring();
        onTrigger();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const handlePointerUp = () => {
    if (!activeRef.current) return;
    stopAnim();
    activeRef.current = false;
    setPressing(false);
    if (triggeredRef.current) return;

    // Quick tap -> snappy 110ms full press-down then slam
    if (stampHeadRef.current) {
      stampHeadRef.current.style.transition = "transform 100ms ease-out";
    }
    if (ringCircleRef.current) {
      ringCircleRef.current.style.transition = "stroke-dashoffset 100ms ease-out";
    }
    setVisualProgress(1);
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      releaseSpring();
      onTrigger();
    }, 105);
  };

  const handlePointerCancel = () => {
    if (!activeRef.current) return;
    stopAnim();
    activeRef.current = false;
    setPressing(false);
    releaseSpring();
  };

  return (
    <div className="flex flex-col items-center gap-2 shrink-0 select-none">
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onTrigger();
          }
        }}
        title={
          titleOverride ??
          (remainingCount > 0
            ? `Press or hold Desk Stamp to clear & load next card (${remainingCount} queued · Ctrl+N to skip)`
            : "Press or hold Desk Stamp to clear the last card (All Clear)")
        }
        className={`relative w-[84px] h-[116px] flex flex-col items-center justify-end pb-2 cursor-pointer focus:outline-none ${
          pressing ? "cursor-grabbing" : "cursor-pointer"
        }`}
      >
        {/* Circular SVG Pressure Gauge around Ink Pad */}
        <svg
          width="76"
          height="76"
          viewBox="0 0 76 76"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-1/2 -translate-x-1/2"
        >
          <circle
            cx="38"
            cy="38"
            r={RING_RADIUS}
            fill="none"
            stroke="var(--divider)"
            strokeWidth="2.5"
          />
          <circle
            ref={ringCircleRef}
            cx="38"
            cy="38"
            r={RING_RADIUS}
            fill="none"
            stroke="var(--action-fg)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE}
            transform="rotate(-90 38 38)"
          />
        </svg>

        {/* Executive Walnut & Brass Stamp Assembly (ref-animated) */}
        <div
          ref={stampHeadRef}
          className="relative z-10 flex flex-col items-center mb-1.5"
          style={{
            transformOrigin: "center bottom",
            transition: "transform 260ms cubic-bezier(0.22, 1.35, 0.36, 1)",
          }}
        >
          {/* Walnut Wooden Dome Grip */}
          <div
            className="w-10 h-10 rounded-t-[20px] rounded-b-[10px] relative"
            style={{
              background:
                "linear-gradient(145deg, #c98a5b 0%, #8f5634 55%, #5c331c 100%)",
              border: "1.5px solid rgba(255, 224, 194, 0.32)",
              boxShadow: "inset 2px 3px 6px rgba(255, 232, 208, 0.25)",
            }}
          >
            <span
              className="absolute top-1.5 left-2 w-2.5 h-1.5 rounded-full"
              style={{ background: "rgba(255, 238, 220, 0.38)" }}
            />
          </div>

          {/* Brushed Brass Collar */}
          <div
            className="w-6 h-2.5 -mt-0.5 rounded-sm"
            style={{
              background:
                "linear-gradient(90deg, #9a7438 0%, #e6c67c 45%, #8f6b30 100%)",
              border: "1px solid rgba(255, 240, 198, 0.35)",
            }}
          />

          {/* Beveled Metallic Stamp Head */}
          <div
            className="w-14 h-5 -mt-0.5 rounded-lg flex items-center justify-center text-[9.5px] font-mono-code font-black tracking-widest text-white"
            style={{
              background:
                "linear-gradient(180deg, #e0526b 0%, #b82d46 70%, #8a1d32 100%)",
              border: "1.5px solid rgba(255, 210, 218, 0.42)",
              boxShadow: "0 4px 10px -2px rgba(0, 0, 0, 0.45)",
            }}
          >
            STAMP
          </div>
        </div>

        {/* Metallic Framed Ink Pad */}
        <div
          className="relative z-0 w-16 h-3.5 rounded-full flex items-center justify-center"
          style={{
            background: "var(--input-bg)",
            border: "1.5px solid var(--modal-border)",
            boxShadow: "inset 0 2px 4px rgba(0, 0, 0, 0.45)",
          }}
        >
          <div
            className="w-12 h-1.5 rounded-full"
            style={{
              background:
                "linear-gradient(90deg, rgba(232, 116, 136, 0.5), rgba(232, 116, 136, 0.9), rgba(232, 116, 136, 0.5))",
            }}
          />
        </div>
      </button>

      <span
        className="text-[10px] font-mono-code font-bold tracking-wider"
        style={{ color: "var(--text-faint)" }}
      >
        {label ?? "STAMP!"}
      </span>
    </div>
  );
});
