import React, { useCallback, useEffect, useState } from "react";
import {
  getBgOverlayPayload,
  hideBgOverlay,
  listenBgOverlayClear,
  listenBgOverlayUpdate,
} from "../../services/tauriBridge";
import type { BgOverlayPayload, LivingPillMode } from "../../types/domain";
import { applyThemeToDom, normalizeThemeId } from "../../utils/themes";
import { normalizeBgOverlayDurationSecs } from "../../utils/bgOverlay";
import { LivingPillCompact } from "./LivingPillCompact";
import { LivingPillAlertCard } from "./LivingPillAlertCard";
import { LivingPillExpandedDrawer } from "./LivingPillExpandedDrawer";

/**
 * Unified Living Pill overlay orchestrator (`?overlay=1`).
 * Switches cleanly between `pill` (compact capsule), `alert` (action banner
 * with Smart Chips + 1-line Quick Reply), and `expanded` (mini fleet drawer).
 */
export const BgOverlayToast: React.FC = () => {
  const [payload, setPayload] = useState<BgOverlayPayload | null>(null);
  const [localModeOverride, setLocalModeOverride] =
    useState<LivingPillMode | null>(null);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    let lowPowerFlag = false;
    const syncIdleAttr = () => {
      if (lowPowerFlag || document.hidden) {
        document.documentElement.dataset.jjdrIdle = "true";
      } else {
        delete document.documentElement.dataset.jjdrIdle;
      }
    };

    const applyPayload = (next: BgOverlayPayload | null) => {
      if (!active || !next) return;
      applyThemeToDom(normalizeThemeId(next.theme));
      lowPowerFlag = Boolean(next.low_power_animations);
      syncIdleAttr();
      setPayload(next);
      // Preserve user's open `expanded` drawer during routine `pill` count updates;
      // only reset local mode override when an incoming `alert` takes precedence.
      setLocalModeOverride((cur) => (next.mode === "alert" ? null : cur));
    };

    document.addEventListener("visibilitychange", syncIdleAttr);

    void getBgOverlayPayload()
      .then((initial) => applyPayload(initial))
      .catch(() => {});

    void Promise.all([
      listenBgOverlayUpdate((next) => applyPayload(next)),
      listenBgOverlayClear(() => {
        if (active) {
          lowPowerFlag = false;
          delete document.documentElement.dataset.jjdrIdle;
          setPayload(null);
          setLocalModeOverride(null);
        }
      }),
    ])
      .then((fns) => {
        if (!active) fns.forEach((fn) => fn());
        else unlisteners.push(...fns);
      })
      .catch(() => {});

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", syncIdleAttr);
      delete document.documentElement.dataset.jjdrIdle;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  // Settings preview still auto-hides cleanly on the JS side as a fallback
  const durationSecs = normalizeBgOverlayDurationSecs(payload?.duration_secs);
  useEffect(() => {
    if (!payload?.is_preview) return;
    const timer = setTimeout(() => {
      void hideBgOverlay().catch(() => {});
    }, durationSecs * 1000);
    return () => clearTimeout(timer);
  }, [payload, durationSecs]);

  const handleCollapseToPill = useCallback(() => {
    setLocalModeOverride("pill");
  }, []);

  const handleExpandDrawer = useCallback(() => {
    setLocalModeOverride("expanded");
  }, []);

  if (!payload) return null;

  const effectiveMode: LivingPillMode =
    localModeOverride ?? payload.mode ?? "alert";

  if (effectiveMode === "expanded") {
    return (
      <LivingPillExpandedDrawer
        payload={payload}
        onCollapse={handleCollapseToPill}
      />
    );
  }

  if (effectiveMode === "pill") {
    return (
      <LivingPillCompact payload={payload} onExpand={handleExpandDrawer} />
    );
  }

  return (
    <LivingPillAlertCard
      payload={payload}
      onCollapseToPill={handleCollapseToPill}
    />
  );
};
