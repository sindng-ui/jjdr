import { useCallback, useEffect, useRef, useState } from "react";
import { useUiStore } from "../store/useUiStore";
import {
  computeEffectiveMaxRadarNavWidthPx,
  DEFAULT_RADAR_NAV_WIDTH_PX,
  DEFAULT_SPLIT_HORIZONTAL_RATIO,
  DEFAULT_SPLIT_PANE_RATIO,
  MIN_RADAR_NAV_WIDTH_PX,
  clampSplitHorizontalRatio,
  clampSplitPaneRatio,
} from "../utils/terminalSplit";

const MIN_DRAWER_WIDTH_PX = 360;
const MAX_DRAWER_RATIO = 0.78;

interface UseDrawerResizeOptions {
  drawerRef: React.RefObject<HTMLElement | null>;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  primaryPaneRef: React.RefObject<HTMLDivElement | null>;
  isRadarMode: boolean;
  isHorizontalSplit: boolean;
  fitNow: () => void;
}

/**
 * 0-rerender 60fps drag-to-resize controller for:
 * - Left Radar nav width (mutates `[data-jjdr-radar-nav='true']` directly)
 * - Queue/Zen/DocSplit drawer width (mutates `drawerRef` directly)
 * - Primary / Split Shell divider ratio (mutates `primaryPaneRef` directly)
 * Commits to `useUiStore` ONCE on `pointerup`.
 */
export function useDrawerResize({
  drawerRef,
  bodyRef,
  primaryPaneRef,
  isRadarMode,
  isHorizontalSplit,
  fitNow,
}: UseDrawerResizeOptions) {
  const [resizingWidth, setResizingWidth] = useState(false);
  const [resizingSplit, setResizingSplit] = useState(false);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  const handleStartResizeWidth = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      activeDragCleanupRef.current?.();
      const sectionEl = drawerRef.current;
      if (!sectionEl) return;
      let containerEl: HTMLElement | null = sectionEl.parentElement;
      while (containerEl && containerEl.clientWidth === 0) {
        containerEl = containerEl.parentElement;
      }
      if (!containerEl) return;

      const ui = useUiStore.getState();
      const startX = e.clientX;
      const startNavWidth = ui.radarNavWidthPx;
      const startDrawerWidth = sectionEl.getBoundingClientRect().width;
      const maxDrawerWidth = Math.max(
        MIN_DRAWER_WIDTH_PX,
        Math.floor(containerEl.clientWidth * MAX_DRAWER_RATIO)
      );
      const navEl = isRadarMode
        ? document.querySelector<HTMLElement>(
            "[data-jjdr-view-active='true'] [data-jjdr-radar-nav='true'], [data-jjdr-radar-nav='true']"
          )
        : null;

      setResizingWidth(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      let rafId: number | null = null;
      let latestValue = isRadarMode ? startNavWidth : startDrawerWidth;

      const onPointerMove = (moveEv: PointerEvent) => {
        const deltaX = moveEv.clientX - startX;
        if (isRadarMode) {
          const maxNav = computeEffectiveMaxRadarNavWidthPx(
            containerEl!.clientWidth
          );
          latestValue = Math.max(
            MIN_RADAR_NAV_WIDTH_PX,
            Math.min(maxNav, Math.round(startNavWidth + deltaX))
          );
        } else {
          latestValue = Math.round(
            Math.max(
              MIN_DRAWER_WIDTH_PX,
              Math.min(maxDrawerWidth, startDrawerWidth - deltaX)
            )
          );
        }
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            if (isRadarMode && navEl) {
              navEl.style.width = `${latestValue}px`;
            } else if (!isRadarMode && drawerRef.current) {
              drawerRef.current.style.width = `${latestValue}px`;
            }
          });
        }
      };

      const onPointerUp = () => {
        activeDragCleanupRef.current = null;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        const latestUi = useUiStore.getState();
        if (isRadarMode) {
          latestUi.setRadarNavWidthPx(latestValue);
        } else {
          latestUi.setTerminalWidthPx(latestValue);
        }
        setResizingWidth(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("blur", onPointerUp);
        requestAnimationFrame(() => fitNow());
      };

      activeDragCleanupRef.current = onPointerUp;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      window.addEventListener("blur", onPointerUp);
    },
    [drawerRef, isRadarMode, fitNow]
  );

  const handleResetWidth = useCallback(() => {
    const ui = useUiStore.getState();
    if (isRadarMode) {
      ui.setRadarNavWidthPx(DEFAULT_RADAR_NAV_WIDTH_PX);
    } else {
      ui.setTerminalWidthPx(null);
    }
    requestAnimationFrame(() => fitNow());
  }, [isRadarMode, fitNow]);

  const handleStartResizeSplit = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      activeDragCleanupRef.current?.();
      const bodyEl = bodyRef.current;
      if (!bodyEl) return;

      const rect = bodyEl.getBoundingClientRect();
      const horiz = isHorizontalSplit;
      const axisSpan = horiz ? rect.width : rect.height;
      if (axisSpan < 160) return;

      const ui = useUiStore.getState();
      let latestRatio = horiz ? ui.splitHorizontalRatio : ui.splitPaneRatio;

      setResizingSplit(true);
      document.body.style.cursor = horiz ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";

      let rafId: number | null = null;

      const onPointerMove = (moveEv: PointerEvent) => {
        const raw = horiz
          ? (moveEv.clientX - rect.left) / rect.width
          : (moveEv.clientY - rect.top) / rect.height;
        latestRatio = horiz
          ? clampSplitHorizontalRatio(raw)
          : clampSplitPaneRatio(raw);
        if (rafId === null) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            const pane = primaryPaneRef.current;
            if (!pane) return;
            const pct = `${Math.round(latestRatio * 1000) / 10}%`;
            if (horiz) pane.style.width = pct;
            else pane.style.height = pct;
          });
        }
      };

      const onPointerUp = () => {
        activeDragCleanupRef.current = null;
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        const latestUi = useUiStore.getState();
        if (horiz) {
          latestUi.setSplitHorizontalRatio(latestRatio);
        } else {
          latestUi.setSplitPaneRatio(latestRatio);
        }
        setResizingSplit(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("blur", onPointerUp);
        requestAnimationFrame(() => fitNow());
      };

      activeDragCleanupRef.current = onPointerUp;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      window.addEventListener("blur", onPointerUp);
    },
    [bodyRef, primaryPaneRef, isHorizontalSplit, fitNow]
  );

  const handleResetSplitRatio = useCallback(() => {
    const ui = useUiStore.getState();
    if (isHorizontalSplit) {
      ui.setSplitHorizontalRatio(DEFAULT_SPLIT_HORIZONTAL_RATIO);
    } else {
      ui.setSplitPaneRatio(DEFAULT_SPLIT_PANE_RATIO);
    }
    requestAnimationFrame(() => fitNow());
  }, [isHorizontalSplit, fitNow]);

  return {
    resizingWidth,
    resizingSplit,
    handleStartResizeWidth,
    handleResetWidth,
    handleStartResizeSplit,
    handleResetSplitRatio,
  };
}
