import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "../../store/useAppStore";

export interface SlidingPillOption<T extends string> {
  value: T;
  label: React.ReactNode;
  title?: string;
}

interface SlidingPillTabsProps<T extends string> {
  options: ReadonlyArray<SlidingPillOption<T>>;
  value: T | null;
  onChange: (value: T) => void;
  className?: string;
  buttonClassName?: string;
  size?: "sm" | "xs";
}

/**
 * Zero-Blur segmented pill switcher with a GPU `transform: translateX()` sliding active indicator.
 * Respects `low_power_animations` and `prefers-reduced-motion` (snaps without transition).
 */
function SlidingPillTabsInner<T extends string>({
  options,
  value,
  onChange,
  className = "",
  buttonClassName = "",
  size = "sm",
}: SlidingPillTabsProps<T>) {
  const lowPower = useAppStore(
    (s) => s.settings.low_power_animations ?? false
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const valueRef = useRef(value);
  valueRef.current = value;
  const [indicator, setIndicator] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });

  const measure = useCallback(() => {
    const cur = valueRef.current;
    if (cur === null) {
      setIndicator((prev) =>
        prev.ready ? { left: 0, width: 0, ready: false } : prev
      );
      return;
    }
    const btn = btnRefs.current[cur];
    if (!btn) return;
    const nextLeft = btn.offsetLeft;
    const nextWidth = btn.offsetWidth;
    setIndicator((prev) =>
      prev.left === nextLeft && prev.width === nextWidth && prev.ready
        ? prev
        : { left: nextLeft, width: nextWidth, ready: true }
    );
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [value, options, measure]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [measure]);

  const padCls = size === "xs" ? "px-2.5 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs";

  const reducedMotion =
    lowPower ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  return (
    <div
      ref={containerRef}
      className={`jjdr-pill relative inline-flex items-center rounded-full p-0.5 ${className}`}
    >
      {indicator.ready && indicator.width > 0 && (
        <div
          aria-hidden="true"
          className="jjdr-pill-active pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-full"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
            transition: reducedMotion
              ? "none"
              : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      )}
      {options.map((opt) => {
        const active = value !== null && opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[opt.value] = el;
            }}
            type="button"
            onClick={() => onChange(opt.value)}
            title={opt.title}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-full cursor-pointer transition-colors ${padCls} ${
              active ? "font-bold" : ""
            } ${buttonClassName}`}
            style={{
              color: active ? "var(--pill-active-fg)" : "var(--text-muted)",
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export const SlidingPillTabs = React.memo(
  SlidingPillTabsInner
) as typeof SlidingPillTabsInner;
