import { useCallback, useEffect, useRef, useState } from "react";

const STORAGE_KEY = "jjdr.viewer_width_px";
const MIN_VIEWER_WIDTH_PX = 640;

function computeDefaultWidth(): number {
  if (typeof window === "undefined") return 1180;
  return Math.max(
    MIN_VIEWER_WIDTH_PX,
    Math.min(1320, Math.round(window.innerWidth * 0.84))
  );
}

function computeMaxWidth(): number {
  if (typeof window === "undefined") return 1800;
  return Math.max(MIN_VIEWER_WIDTH_PX, Math.round(window.innerWidth * 0.96));
}

function clampWidth(width: number): number {
  return Math.round(
    Math.max(MIN_VIEWER_WIDTH_PX, Math.min(computeMaxWidth(), width))
  );
}

function readStoredWidth(): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= MIN_VIEWER_WIDTH_PX) {
      return clampWidth(parsed);
    }
  } catch {
    // Ignore storage access failures
  }
  return null;
}

function writeStoredWidth(width: number | null) {
  try {
    if (width === null) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, String(Math.round(width)));
    }
  } catch {
    // Ignore storage access failures
  }
}

/**
 * Shared drag-to-resize modal width hook for built-in Markdown & Code viewers.
 * Updates `targetElRef.current.style.width` directly via rAF during drag (0 React re-renders),
 * committing width state & localStorage once on `pointerup`.
 */
export function useResizableModalWidth(
  targetElRef?: React.RefObject<HTMLElement | null>
) {
  const [widthPx, setWidthPx] = useState<number>(
    () => readStoredWidth() ?? computeDefaultWidth()
  );
  const [resizing, setResizing] = useState(false);
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const widthRef = useRef(widthPx);
  widthRef.current = widthPx;

  useEffect(() => {
    const onWindowResize = () => {
      setWidthPx((prev) => clampWidth(prev));
    };
    window.addEventListener("resize", onWindowResize);
    return () => {
      window.removeEventListener("resize", onWindowResize);
      activeCleanupRef.current?.();
    };
  }, []);

  const startResize = useCallback(
    (side: "left" | "right", e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      activeCleanupRef.current?.();

      const startX = e.clientX;
      const startWidth = widthRef.current;
      let latest = startWidth;
      let rafId: number | null = null;

      setResizing(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (moveEv: PointerEvent) => {
        const dx =
          side === "right" ? moveEv.clientX - startX : startX - moveEv.clientX;
        // Modal is horizontally centered, so dragging one edge expands symmetrically
        latest = clampWidth(startWidth + dx * 2);
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            const el = targetElRef?.current;
            if (el) {
              el.style.width = `${latest}px`;
            } else {
              setWidthPx(latest);
            }
          });
        }
      };

      const onUp = () => {
        activeCleanupRef.current = null;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        setWidthPx(latest);
        writeStoredWidth(latest);
        setResizing(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("blur", onUp);
      };

      activeCleanupRef.current = onUp;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("blur", onUp);
    },
    [targetElRef]
  );

  const resetWidth = useCallback(() => {
    const next = computeDefaultWidth();
    setWidthPx(next);
    writeStoredWidth(null);
  }, []);

  return { widthPx, resizing, startResize, resetWidth };
}
