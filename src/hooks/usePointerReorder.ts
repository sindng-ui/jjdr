import { useCallback, useEffect, useRef, useState } from "react";

export function reorderIds(
  ids: string[],
  fromId: string,
  toId: string
): string[] {
  if (fromId === toId) return ids;
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return ids;
  const next = [...ids];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * 1:1 positional swap: exchanges only `fromId` and `toId` without shifting other cards.
 */
export function swapIds(
  ids: string[],
  fromId: string,
  toId: string
): string[] {
  if (fromId === toId) return ids;
  const fromIdx = ids.indexOf(fromId);
  const toIdx = ids.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return ids;
  const next = [...ids];
  const tmp = next[fromIdx];
  next[fromIdx] = next[toIdx];
  next[toIdx] = tmp;
  return next;
}

interface UsePointerReorderOptions {
  ids: string[];
  containerRef: React.RefObject<HTMLElement | null>;
  onReorder: (nextIds: string[]) => void;
  disabled?: boolean;
  mode?: "insert" | "swap";
  /** Custom data attribute name (default `"data-reorder-id"`) so nested reorder lists never collide. */
  itemAttribute?: string;
  /** Allow starting a drag when the drag handler itself is mounted on a `<button>` element. */
  allowSelfButton?: boolean;
}

const DRAG_THRESHOLD_PX = 6;

/**
 * WebView2-safe Pointer Events drag-to-reorder hook (works reliably even with Tauri v2 dragDropEnabled).
 * Suppresses accidental drags under 6px so click/double-click stay 100% responsive.
 */
export function usePointerReorder({
  ids,
  containerRef,
  onReorder,
  disabled = false,
  mode = "insert",
  itemAttribute = "data-reorder-id",
  allowSelfButton = false,
}: UsePointerReorderOptions) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const idsRef = useRef(ids);
  idsRef.current = ids;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const suppressClickUntilRef = useRef<number>(0);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const shouldSuppressClick = useCallback(
    () => Date.now() < suppressClickUntilRef.current,
    []
  );

  const startDrag = useCallback(
    (id: string, e: React.PointerEvent<HTMLElement>) => {
      if (disabled || e.button !== 0 || idsRef.current.length <= 1) return;
      const target = e.target as HTMLElement | null;
      const interactive = target?.closest(
        "button, input, textarea, select, a, [data-no-drag]"
      );
      if (interactive) {
        const isAllowedSelf =
          allowSelfButton &&
          interactive === e.currentTarget &&
          !target?.closest("[data-no-drag]");
        if (!isAllowedSelf) {
          return;
        }
      }

      const startX = e.clientX;
      const startY = e.clientY;
      let active = false;
      let currentOver: string | null = id;
      type CachedReorderRect = {
        id: string;
        left: number;
        right: number;
        top: number;
        bottom: number;
        cx: number;
        cy: number;
      };
      let cachedRects: CachedReorderRect[] | null = null;
      let moveRafId: number | null = null;
      let latestClientX = startX;
      let latestClientY = startY;

      const invalidateRects = () => {
        cachedRects = null;
      };
      const onScrollInvalidate = (ev: Event) => {
        const container = containerRef.current;
        if (!container) return;
        const target = ev.target;
        if (
          target === document ||
          target === window ||
          (target instanceof Node &&
            (target === container || target.contains(container)))
        ) {
          cachedRects = null;
        }
      };

      const readCachedRects = (): CachedReorderRect[] => {
        if (cachedRects) return cachedRects;
        const container = containerRef.current;
        if (!container) return [];
        const allowed = new Set(idsRef.current);
        const nodes = container.querySelectorAll<HTMLElement>(`[${itemAttribute}]`);
        const out: CachedReorderRect[] = [];
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          const nid = node.getAttribute(itemAttribute);
          if (!nid || !allowed.has(nid)) continue;
          const r = node.getBoundingClientRect();
          out.push({
            id: nid,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            cx: r.left + r.width / 2,
            cy: r.top + r.height / 2,
          });
        }
        cachedRects = out;
        return out;
      };

      const findTargetId = (clientX: number, clientY: number): string | null => {
        const rects = readCachedRects();
        let bestId: string | null = null;
        let bestDist = Infinity;

        for (let i = 0; i < rects.length; i++) {
          const r = rects[i];
          if (
            clientX >= r.left &&
            clientX <= r.right &&
            clientY >= r.top &&
            clientY <= r.bottom
          ) {
            return r.id;
          }
          const d = Math.hypot(clientX - r.cx, clientY - r.cy);
          if (d < bestDist) {
            bestDist = d;
            bestId = r.id;
          }
        }
        return bestId;
      };

      const onMove = (moveEv: PointerEvent) => {
        latestClientX = moveEv.clientX;
        latestClientY = moveEv.clientY;
        if (!active) {
          const dist = Math.hypot(
            latestClientX - startX,
            latestClientY - startY
          );
          if (dist < DRAG_THRESHOLD_PX) return;
          active = true;
          readCachedRects();
          setDraggingId(id);
          setOverId(id);
          document.body.style.userSelect = "none";
          document.body.style.cursor = "grabbing";
        }
        if (moveRafId === null) {
          moveRafId = requestAnimationFrame(() => {
            moveRafId = null;
            const hit = findTargetId(latestClientX, latestClientY);
            if (hit && hit !== currentOver) {
              currentOver = hit;
              setOverId(hit);
            }
          });
        }
      };

      const cleanup = () => {
        if (moveRafId !== null) {
          cancelAnimationFrame(moveRafId);
          moveRafId = null;
        }
        cachedRects = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        window.removeEventListener("resize", invalidateRects);
        window.removeEventListener("scroll", onScrollInvalidate, true);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        if (cleanupRef.current === cleanup) {
          cleanupRef.current = null;
        }
      };

      const onCancel = () => {
        cleanup();
        if (active) {
          setDraggingId(null);
          setOverId(null);
        }
      };

      const onUp = () => {
        if (active) {
          const hit = findTargetId(latestClientX, latestClientY);
          if (hit) currentOver = hit;
        }
        cleanup();
        if (active) {
          suppressClickUntilRef.current = Date.now() + 180;
          const finalOver = currentOver;
          setDraggingId(null);
          setOverId(null);
          if (finalOver && finalOver !== id) {
            const next =
              modeRef.current === "swap"
                ? swapIds(idsRef.current, id, finalOver)
                : reorderIds(idsRef.current, id, finalOver);
            onReorderRef.current(next);
          }
        }
      };

      cleanupRef.current?.();
      cleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      window.addEventListener("resize", invalidateRects);
      window.addEventListener("scroll", onScrollInvalidate, {
        capture: true,
        passive: true,
      });
    },
    [containerRef, disabled, itemAttribute, allowSelfButton]
  );

  return {
    draggingId,
    overId,
    startDrag,
    shouldSuppressClick,
  };
}
