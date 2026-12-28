import React, { useEffect, useRef, useState } from "react";
import {
  getPhotoObjectPosition,
  resolveEffectiveChillMood,
  type ChillBackdropConfig,
  type ResolvedChillMood,
} from "../../utils/zenChillBackdrop";
import {
  drawChillPixelScene,
  getScenePixelDimensions,
  type ChillStaticLayerCache,
  type PixelBackdropScene,
} from "../../utils/zenPixelScenes";
import {
  getSceneWorkerSlots,
  type WorkingBackdropMonster,
} from "../../utils/zenPixelWorkers";
import {
  spawnPixelEasterEgg,
  type PixelEasterEgg,
} from "../../utils/zenPixelEasterEggs";
import { WorkerMonsterAvatar } from "./WorkerMonsterAvatar";
import { loadChillPhoto } from "../../utils/zenPhotoStore";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  ChillSoundscapeEngine,
  type ChillAudioFrameParams,
} from "../../utils/zenChillAudio";

interface ZenChillBackdropCanvasProps {
  config: ChillBackdropConfig;
  photoVersion?: number;
  soundMuted?: boolean;
  workingMonsters?: WorkingBackdropMonster[];
}

const FRAME_INTERVAL_MS = 85; // ~12fps crisp pixel motion -> near-0% CPU/GPU
const TERMINAL_OPEN_FRAME_INTERVAL_MS = 400; // ~2.5fps calm low-speed while terminal drawer is open (~80% less CPU)

/**
 * Lazy-loaded, Zero-Blur backdrop layer for Zen Inbox All Clear / Time to Chill.
 * Renders either a 2D pixel art scene (12fps throttled, paused when hidden) or
 * the user's locally stored optimized HD photo from IndexedDB with smart scrim & framing.
 */
export const ZenChillBackdropCanvas = React.memo(function ZenChillBackdropCanvas({
  config,
  photoVersion = 0,
  soundMuted = false,
  workingMonsters = [],
}: ZenChillBackdropCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const elapsedRef = useRef(0);
  const staticCacheRef = useRef<ChillStaticLayerCache | null>(null);
  const easterEggsRef = useRef<PixelEasterEgg[]>([]);
  const audioEngineRef = useRef<ChillSoundscapeEngine | null>(null);
  const workingMonstersRef = useRef<WorkingBackdropMonster[]>(workingMonsters);
  workingMonstersRef.current = workingMonsters;
  const terminalOverlayActive = useUiStore(
    (s) => s.terminalDrawerOpen || s.attachedAddress !== null
  );
  const terminalOverlayActiveRef = useRef(terminalOverlayActive);
  terminalOverlayActiveRef.current = terminalOverlayActive;
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  const [resolvedMood, setResolvedMood] = useState<ResolvedChillMood>(() =>
    resolveEffectiveChillMood(config.mood)
  );
  const mainInBackground = useUiStore((s) => s.mainInBackground);
  const bgPowerSave = useAppStore((s) => s.settings.bg_power_save_enabled ?? true);
  const lowPowerAnims = useAppStore((s) => s.settings.low_power_animations ?? false);
  const bgPowerPaused = bgPowerSave && mainInBackground;
  const motionPausedByPowerSave = lowPowerAnims || bgPowerPaused;
  const bgPowerPausedRef = useRef(bgPowerPaused);
  bgPowerPausedRef.current = bgPowerPaused;

  const isPhotoScene = config.scene === "custom_photo";
  const pixelScene: PixelBackdropScene | null =
    config.scene !== "none" && config.scene !== "custom_photo"
      ? config.scene
      : null;
  const soundActive =
    pixelScene !== null &&
    config.sound &&
    !soundMuted &&
    config.soundVolume > 0;

  const audioParamsRef = useRef<ChillAudioFrameParams>({
    scene: config.scene,
    mood: resolvedMood,
    motion: config.motion,
    snow: config.snow,
    volume: config.soundVolume,
    photoAmbient: config.photoAmbient,
  });
  audioParamsRef.current = {
    scene: config.scene,
    mood: resolvedMood,
    motion: config.motion,
    snow: config.snow,
    volume: config.soundVolume,
    photoAmbient: config.photoAmbient,
  };
  const soundActiveRef = useRef(soundActive);
  soundActiveRef.current = soundActive;

  // Load user photo Blob from IndexedDB only when `custom_photo` is active
  useEffect(() => {
    if (!isPhotoScene) {
      setPhotoUrl(null);
      return;
    }
    let active = true;
    let createdUrl: string | null = null;
    void loadChillPhoto().then((stored) => {
      if (!active) return;
      if (stored?.blob) {
        createdUrl = URL.createObjectURL(stored.blob);
        setPhotoUrl(createdUrl);
      } else {
        setPhotoUrl(null);
      }
    });
    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [isPhotoScene, photoVersion]);

  // Sync mood immediately and refresh every 60s only when in `auto` pixel mode
  useEffect(() => {
    if (!pixelScene) return;
    setResolvedMood(resolveEffectiveChillMood(config.mood));
    if (config.mood !== "auto") return;
    const id = setInterval(() => {
      if (document.hidden || bgPowerPausedRef.current) return;
      setResolvedMood(resolveEffectiveChillMood("auto"));
    }, 60_000);
    return () => clearInterval(id);
  }, [pixelScene, config.mood]);

  // Release cached static offscreen canvas and audio nodes cleanly on unmount
  useEffect(() => {
    const releaseStaticCache = () => {
      const cache = staticCacheRef.current;
      if (cache) {
        cache.canvas.width = 0;
        cache.canvas.height = 0;
        if (cache.foreCanvas) {
          cache.foreCanvas.width = 0;
          cache.foreCanvas.height = 0;
        }
        staticCacheRef.current = null;
      }
    };
    if (!pixelScene) {
      releaseStaticCache();
    }
    return () => {
      releaseStaticCache();
    };
  }, [pixelScene]);

  useEffect(() => {
    return () => {
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;
    };
  }, []);

  // Lifecycle A: mount/stop engine and global visibility/unlock listeners only when soundActive flips
  useEffect(() => {
    if (!soundActive) {
      audioEngineRef.current?.stop();
      return;
    }

    if (!audioEngineRef.current) {
      audioEngineRef.current = new ChillSoundscapeEngine();
    }
    const engine = audioEngineRef.current;
    const initiallyPaused = document.hidden || bgPowerPausedRef.current;
    engine.setPaused(initiallyPaused);
    if (!initiallyPaused) {
      engine.syncFrame(elapsedRef.current, audioParamsRef.current);
    }

    const onVisibilityChange = () => {
      const paused = document.hidden || bgPowerPausedRef.current;
      engine.setPaused(paused);
      if (!paused && soundActiveRef.current) {
        engine.syncFrame(elapsedRef.current, audioParamsRef.current);
      }
    };
    const onUnlockGesture = () => {
      if (soundActiveRef.current && !document.hidden && !bgPowerPausedRef.current) {
        engine.syncFrame(elapsedRef.current, audioParamsRef.current);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pointerdown", onUnlockGesture, { once: true });
    window.addEventListener("keydown", onUnlockGesture, { once: true });

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pointerdown", onUnlockGesture);
      window.removeEventListener("keydown", onUnlockGesture);
    };
  }, [soundActive]);

  // Lifecycle B: sync audio parameters cleanly without churning DOM listeners
  useEffect(() => {
    if (!soundActive) return;
    const engine = audioEngineRef.current;
    if (!engine) return;
    const paused = document.hidden || bgPowerPaused;
    engine.setPaused(paused);
    if (paused) return;
    engine.syncFrame(elapsedRef.current, audioParamsRef.current);

    // Only run a slow 800ms ambient heartbeat when photo scene (no 12fps loop) is active
    // and motion is enabled; static pixel scenes need only the initial syncFrame above.
    let slowTimer: ReturnType<typeof setInterval> | null = null;
    if (!pixelScene && config.motion && !motionPausedByPowerSave) {
      slowTimer = setInterval(() => {
        if (document.hidden || bgPowerPausedRef.current || !soundActiveRef.current) return;
        elapsedRef.current += 0.8;
        engine.syncFrame(elapsedRef.current, audioParamsRef.current);
      }, 800);
    }

    return () => {
      if (slowTimer !== null) clearInterval(slowTimer);
    };
  }, [
    soundActive,
    pixelScene,
    config.scene,
    config.motion,
    motionPausedByPowerSave,
    bgPowerPaused,
    config.snow,
    config.soundVolume,
    config.photoAmbient,
    resolvedMood,
  ]);

  // Pixel art renderer loop: true 12fps timer->rAF scheduler with 0 wakeups when hidden
  useEffect(() => {
    if (!pixelScene) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const dims = getScenePixelDimensions(pixelScene);
    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }

    const drawCurrent = () => {
      drawChillPixelScene(
        ctx,
        pixelScene,
        resolvedMood,
        elapsedRef.current,
        {
          snow: config.snow,
          workingMonsters: workingMonstersRef.current,
          easterEggs: easterEggsRef.current,
        },
        staticCacheRef
      );
    };
    drawCurrent();
    if (!config.motion || motionPausedByPowerSave) return;

    let rafId = 0;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let lastDraw = performance.now();
    let stopped = false;

    const cancelPending = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const scheduleNext = () => {
      if (stopped || document.hidden) return;
      const intervalMs = terminalOverlayActiveRef.current
        ? TERMINAL_OPEN_FRAME_INTERVAL_MS
        : FRAME_INTERVAL_MS;
      timerId = setTimeout(() => {
        timerId = null;
        if (stopped || document.hidden) return;
        rafId = requestAnimationFrame(drawFrame);
      }, intervalMs);
    };

    const drawFrame = (now: number) => {
      rafId = 0;
      if (stopped || document.hidden) return;
      const dt = Math.min(0.15, Math.max(0, (now - lastDraw) / 1000));
      elapsedRef.current += dt;
      lastDraw = now;
      drawCurrent();
      if (soundActiveRef.current) {
        audioEngineRef.current?.syncFrame(
          elapsedRef.current,
          audioParamsRef.current
        );
      }
      scheduleNext();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        cancelPending();
      } else if (!stopped) {
        lastDraw = performance.now();
        cancelPending();
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    const onBackdropPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || document.hidden || bgPowerPausedRef.current) return;
      const targetEl = e.target as Element | null;
      if (
        targetEl?.closest(
          "button, input, a, select, textarea, [role='button'], [data-no-drag='true']"
        )
      ) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      ) {
        return;
      }
      const pxX = Math.round(((e.clientX - rect.left) / rect.width) * canvas.width);
      const pxY = Math.round(((e.clientY - rect.top) / rect.height) * canvas.height);
      const slots = getSceneWorkerSlots(pixelScene).slice(
        0,
        workingMonstersRef.current.length
      );
      spawnPixelEasterEgg(
        easterEggsRef.current,
        pixelScene,
        resolvedMood,
        pxX,
        pxY,
        elapsedRef.current,
        slots
      );
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pointerdown", onBackdropPointerDown);
    if (!document.hidden) {
      scheduleNext();
    }

    return () => {
      stopped = true;
      cancelPending();
      easterEggsRef.current = [];
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pointerdown", onBackdropPointerDown);
    };
  }, [pixelScene, resolvedMood, config.snow, config.motion, motionPausedByPowerSave]);

  // Immediate single-frame repaint in static (motion=false) mode when working monsters change
  useEffect(() => {
    if (!pixelScene || (config.motion && !motionPausedByPowerSave)) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    drawChillPixelScene(
      ctx,
      pixelScene,
      resolvedMood,
      elapsedRef.current,
      {
        snow: config.snow,
        workingMonsters,
      },
      staticCacheRef
    );
  }, [pixelScene, resolvedMood, config.snow, config.motion, motionPausedByPowerSave, workingMonsters]);

  if (config.scene === "none") return null;

  const alpha = config.scrim / 100;
  const scrimBg = `linear-gradient(180deg, rgba(8, 14, 28, ${(
    alpha * 1.1
  ).toFixed(2)}) 0%, rgba(8, 14, 28, ${(alpha * 0.2).toFixed(
    2
  )}) 46%, rgba(8, 14, 28, ${(alpha * 1.25).toFixed(2)}) 100%)`;

  const showVignette = isPhotoScene ? config.photoVignette : true;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      {isPhotoScene ? (
        photoUrl ? (
          <img
            src={photoUrl}
            alt=""
            className="w-full h-full object-cover transition-[object-position] duration-200"
            style={{
              objectPosition: getPhotoObjectPosition(config.photoPosition),
            }}
          />
        ) : (
          <div
            className="w-full h-full"
            style={{
              background:
                "linear-gradient(160deg, #16223d 0%, #1c3252 50%, #121c33 100%)",
            }}
          />
        )
      ) : (
        <canvas
          ref={canvasRef}
          className="w-full h-full block"
          style={{ imageRendering: "pixelated" }}
        />
      )}

      {/* Zero-Blur Smart Scrim: keeps top greeting & bottom dock legible while center stays clear */}
      <div className="absolute inset-0" style={{ background: scrimBg }} />

      {/* Subtle Zero-Blur stage vignette so edges melt smoothly into the 22px rounded stage */}
      {showVignette && (
        <div
          className="absolute inset-0"
          style={{
            background: isPhotoScene
              ? "radial-gradient(110% 90% at 50% 48%, rgba(8, 12, 24, 0) 52%, rgba(8, 12, 24, 0.56) 100%)"
              : "radial-gradient(115% 95% at 50% 48%, rgba(8, 12, 24, 0) 58%, rgba(8, 12, 24, 0.42) 100%)",
          }}
        />
      )}

      {/* Custom Photo Mode: place assigned working monsters along unobstructed left/right flanks */}
      {isPhotoScene && workingMonsters.length > 0 && (
        <>
          <div className="absolute left-6 bottom-28 flex items-end gap-3">
            {workingMonsters
              .filter((_, idx) => idx % 2 === 0)
              .slice(0, 3)
              .map((w) => (
                <div key={w.key} className="opacity-95">
                  <WorkerMonsterAvatar
                    persona={w.persona}
                    mood="working"
                    size={46}
                  />
                </div>
              ))}
          </div>
          <div className="absolute right-6 bottom-28 flex items-end gap-3">
            {workingMonsters
              .filter((_, idx) => idx % 2 === 1)
              .slice(0, 3)
              .map((w) => (
                <div key={w.key} className="opacity-95">
                  <WorkerMonsterAvatar
                    persona={w.persona}
                    mood="working"
                    size={46}
                  />
                </div>
              ))}
          </div>
        </>
      )}
    </div>
  );
});
