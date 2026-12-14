import { useEffect } from "react";
import { useUiStore } from "../store/useUiStore";
import {
  readSavedAlwaysOnTop,
  resolveCompanionMode,
  writeSavedFullWindowSize,
} from "../utils/companionLayout";
import { windowSetAlwaysOnTop } from "../services/tauriCompanionBridge";

/**
 * Tracks viewport width with rAF throttling and updates `useUiStore.companionMode`
 * using hysteresis so resizing around 560px never flickers. Also persists the
 * last comfortable Full window size for one-click expand/collapse restoration.
 */
export function useCompanionWindowMode(): void {
  useEffect(() => {
    let rafId = 0;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let pinSyncGen = 0;

    const syncPinForMode = (isCompanion: boolean) => {
      const myGen = ++pinSyncGen;
      const desired = readSavedAlwaysOnTop(isCompanion);
      void windowSetAlwaysOnTop(desired)
        .then((applied) => {
          // Discard stale out-of-order IPC responses from rapid Companion <-> Full toggles
          if (myGen !== pinSyncGen) return;
          if (useUiStore.getState().companionMode !== isCompanion) return;
          useUiStore.getState().setAlwaysOnTop(applied);
        })
        .catch(() => {
          if (myGen !== pinSyncGen) return;
          if (useUiStore.getState().companionMode !== isCompanion) return;
          useUiStore.getState().setAlwaysOnTop(false);
        });
    };

    const applyWidth = () => {
      rafId = 0;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const prev = useUiStore.getState().companionMode;
      const next = resolveCompanionMode(w, prev);
      if (next !== prev) {
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        useUiStore.getState().setCompanionMode(next);
        syncPinForMode(next);
      }

      if (w >= 960 && h >= 620) {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          writeSavedFullWindowSize({ width: w, height: h });
        }, 400);
      }
    };

    const onResize = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(applyWidth);
    };

    applyWidth();
    window.addEventListener("resize", onResize, { passive: true });

    // Restore persisted always-on-top window pin state for the initial mode on app boot
    syncPinForMode(useUiStore.getState().companionMode);

    return () => {
      window.removeEventListener("resize", onResize);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, []);
}
