import type { ChillBackdropScene, ResolvedChillMood } from "./zenChillBackdrop";
import {
  drawSceneWorkingMonsters,
  type WorkingBackdropMonster,
} from "./zenPixelWorkers";
import { drawResortBeachScene } from "./zenPixelResortCoast";
import { drawRainyCafeScene } from "./zenPixelNewScenes";
import {
  pruneAndDrawPixelEasterEggs,
  type PixelEasterEgg,
} from "./zenPixelEasterEggs";
import {
  drawAuroraCurtains,
  drawFluffyCloud,
  drawNaturalMassif,
  drawSeaBase,
  drawSeagull,
  drawSkyBands,
  drawSnowfall,
  drawSnowPine,
  drawStringLights,
  drawSummerMonster,
  drawValleyMist,
  drawWinterMonster,
  PIXEL_H,
  PIXEL_W,
  px,
  sampleRidgeProfile,
  SUMMER_PALETTES,
  WINTER_PALETTES,
} from "./zenPixelCommon";

export type PixelBackdropScene = Exclude<
  ChillBackdropScene,
  "none" | "custom_photo"
>;

export interface PixelSceneRenderOptions {
  /** Legacy compatibility flag (ambient monsters are always shown). */
  monsters?: boolean;
  snow: boolean;
  /** Currently working tasks' assigned monsters drawn in addition to ambient monsters. */
  workingMonsters?: WorkingBackdropMonster[];
  /** Optional bounded click-triggered pixel easter eggs rendered on top of the scene. */
  easterEggs?: PixelEasterEgg[];
}

/**
 * Single-slot offscreen cache holding pre-baked static mountain & terrain layers
 * (<= 320x180 RGBA = ~0.23 MB) so animated frames blit static peaks in 1 drawImage()
 * instead of ~11,500 fillRect() calls per frame. Freed immediately on unmount.
 */
export interface ChillStaticLayerCache {
  key: string;
  canvas: HTMLCanvasElement;
  foreCanvas?: HTMLCanvasElement;
  ridgeHeights?: Int16Array;
}

export interface ChillStaticCacheHolder {
  current: ChillStaticLayerCache | null;
}

function getOrBakeStaticLayer(
  holder: ChillStaticCacheHolder | undefined,
  key: string,
  width: number,
  height: number,
  bake: (ctx: CanvasRenderingContext2D) => Int16Array | undefined,
  bakeFore?: (ctx: CanvasRenderingContext2D) => void
): ChillStaticLayerCache | null {
  if (!holder || typeof document === "undefined") return null;
  if (holder.current && holder.current.key === key) {
    return holder.current;
  }
  if (holder.current) {
    holder.current.canvas.width = 0;
    holder.current.canvas.height = 0;
    if (holder.current.foreCanvas) {
      holder.current.foreCanvas.width = 0;
      holder.current.foreCanvas.height = 0;
    }
    holder.current = null;
  }
  const off = document.createElement("canvas");
  off.width = width;
  off.height = height;
  const offCtx = off.getContext("2d");
  if (!offCtx) return null;
  const ridgeHeights = bake(offCtx);

  let foreCanvas: HTMLCanvasElement | undefined;
  if (bakeFore) {
    const fore = document.createElement("canvas");
    fore.width = width;
    fore.height = height;
    const foreCtx = fore.getContext("2d");
    if (foreCtx) {
      bakeFore(foreCtx);
      foreCanvas = fore;
    }
  }

  holder.current = { key, canvas: off, foreCanvas, ridgeHeights };
  return holder.current;
}

export function getScenePixelDimensions(
  scene: PixelBackdropScene
): { width: number; height: number } {
  if (scene === "resort_beach") {
    return { width: 240, height: 135 };
  }
  return { width: PIXEL_W, height: PIXEL_H };
}

/** A-5: Ghibli-inspired Summer Sea & Retro Coastal Train */
function drawCoastalTrainScene(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood,
  t: number,
  opts: PixelSceneRenderOptions,
  cacheHolder?: ChillStaticCacheHolder
): void {
  const m = SUMMER_PALETTES[mood];
  const isNight = mood === "night";
  const horizon = 104;

  const drawStaticTrack = (target: CanvasRenderingContext2D) => {
    // Seaside railway track & catenary poles (transparent overlay above ocean)
    px(target, 0, 134, PIXEL_W, 6, "#64748b");
    px(target, 0, 133, PIXEL_W, 2, "#cbd5e1");
    for (let x = 22; x < PIXEL_W; x += 64) {
      px(target, x, 114, 2, 20, "#475569");
      px(target, x - 3, 115, 8, 2, "#475569");
    }
    px(target, 0, 116, PIXEL_W, 1, "rgba(71, 85, 105, 0.55)");
    return undefined;
  };

  const drawStaticHillAndFence = (target: CanvasRenderingContext2D) => {
    const g1 = isNight ? "#14453a" : "#22a055";
    const g3 = isNight ? "#0f332c" : "#15803d";
    px(target, 0, 140, PIXEL_W, 40, g1);
    px(target, 0, 158, PIXEL_W, 22, g3);
    for (let x = 10; x < PIXEL_W; x += 22) px(target, x, 140, 2, 10, "#f8fafc");
    px(target, 0, 143, PIXEL_W, 2, "#f8fafc");
    px(target, 0, 147, PIXEL_W, 1, "#e2e8f0");
  };

  const cached = getOrBakeStaticLayer(
    cacheHolder,
    `coastal_train:${mood}`,
    PIXEL_W,
    PIXEL_H,
    drawStaticTrack,
    drawStaticHillAndFence
  );

  drawSkyBands(ctx, m.sky, horizon, m.stars, isNight, m.sunX, m.sunY, m.sun, m.sunRing, t);

  const drawBigCumulus = (cx: number, cy: number) => {
    px(ctx, cx - 26, cy + 18, 72, 10, m.cloudShade);
    px(ctx, cx - 22, cy + 8, 64, 14, m.cloud);
    px(ctx, cx - 14, cy - 4, 46, 16, m.cloud);
    px(ctx, cx - 4, cy - 14, 28, 14, m.cloud);
    px(ctx, cx + 18, cy + 2, 24, 12, m.cloud);
  };
  drawBigCumulus(((64 + t * 0.7) % (PIXEL_W + 100)) - 50, 54);
  drawBigCumulus(((230 + t * 0.5) % (PIXEL_W + 100)) - 50, 48);

  drawSeaBase(ctx, m.sea, horizon, 146, t, m.sunX, isNight);

  const yx = ((88 + t * 2.1) % (PIXEL_W - 40)) + 20;
  px(ctx, yx, horizon + 12, 10, 2, "#ffffff");
  px(ctx, yx + 4, horizon + 5, 4, 7, "#ffffff");

  if (cached) {
    ctx.drawImage(cached.canvas, 0, 0);
  } else {
    drawStaticTrack(ctx);
  }

  // Moving 2-car cream & emerald retro tram
  const trainX = Math.floor((t * 22) % (PIXEL_W + 140)) - 110;
  const winCol = m.isWarmLight ? "#fde047" : "#38bdf8";
  const drawCar = (cx: number) => {
    px(ctx, cx, 122, 42, 11, "#f8fafc");
    px(ctx, cx, 128, 42, 5, "#10b981");
    px(ctx, cx + 1, 121, 40, 2, "#94a3b8");
    for (let wx = 4; wx < 36; wx += 8) px(ctx, cx + wx, 124, 5, 4, winCol);
    px(ctx, cx + 6, 133, 4, 2, "#1e293b");
    px(ctx, cx + 32, 133, 4, 2, "#1e293b");
  };
  drawCar(trainX);
  px(ctx, trainX + 42, 126, 4, 5, "#334155");
  drawCar(trainX + 46);

  // Grassy wildflower hill foreground (static base + fence from offscreen cache, swaying crest dynamic)
  const g2 = isNight ? "#1e5c4a" : "#4ade80";
  if (cached?.foreCanvas) {
    ctx.drawImage(cached.foreCanvas, 0, 0);
  } else {
    drawStaticHillAndFence(ctx);
  }
  for (let x = 0; x < PIXEL_W; x += 4) {
    const swayY = Math.round(Math.sin(x * 0.14 + t * 2.5) * 1.2);
    px(ctx, x, 139 + swayY, 4, 4, g2);
  }

  const flowerCols = ["#fde047", "#ffffff", "#fb7185", "#fef08a"];
  for (let i = 0; i < 28; i++) {
    const fx = ((i * 19 + 7) % (PIXEL_W - 8)) + 4;
    const fy = 152 + ((i * 13) % 22);
    const sw = Math.round(Math.sin(t * 2.6 + i) * 0.8);
    px(ctx, fx + sw, fy, 2, 2, flowerCols[i % flowerCols.length]);
  }

  drawSummerMonster(ctx, 76, 150, "#38bdf8", "#e0f2fe", false, t, true);
  drawSummerMonster(ctx, 94, 152, "#fb923c", "#ffedd5", true, t + 1, false);
  drawSceneWorkingMonsters(ctx, "coastal_train", opts.workingMonsters, t);
  drawSeagull(ctx, ((t * 13 + 30) % (PIXEL_W + 40)) - 20, 40, t, 0, isNight);
  drawSeagull(ctx, ((t * 11 + 190) % (PIXEL_W + 40)) - 20, 54, t, 2.4, isNight);
}

/** S-1: Jungfrau-inspired Natural Alpine Massif, Red Gondola & Warm Chalet */
function drawAlpineChaletScene(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood,
  t: number,
  opts: PixelSceneRenderOptions,
  cacheHolder?: ChillStaticCacheHolder
): void {
  const m = WINTER_PALETTES[mood];
  const isNight = mood === "night";
  const sunRight = mood !== "golden";

  drawSkyBands(ctx, m.sky, 120, m.stars, isNight, m.sunX, m.sunY, m.sun, m.sunRing, t);
  if (m.aurora) drawAuroraCurtains(ctx, t, 0.9);
  if (!isNight) {
    drawFluffyCloud(ctx, ((30 + t * 1.1) % (PIXEL_W + 70)) - 45, 22, 1.05, m.cloud, m.cloudShade);
    drawFluffyCloud(ctx, ((175 + t * 0.7) % (PIXEL_W + 70)) - 45, 16, 1.25, m.cloud, m.cloudShade);
  }

  const drawStaticBackdrop = (target: CanvasRenderingContext2D) => {
    drawNaturalMassif(
      target,
      [
        [0, 74], [48, 56], [108, 66], [176, 48], [228, 64], [278, 52], [320, 68],
      ],
      126,
      m,
      { cragAmp: 4, seed: 11, sunFromRight: sunRight, isFar: true }
    );

    drawNaturalMassif(
      target,
      [
        [0, 62], [28, 54], [56, 36], [82, 24], [102, 46], [134, 58],
        [168, 44], [196, 52], [230, 78], [274, 86], [320, 64],
      ],
      126,
      m,
      { cragAmp: 5.5, seed: 23, sunFromRight: sunRight, snowBias: 0.56 }
    );
    drawValleyMist(target, 102, 22, m.mist);

    // Gondola cable line (behind foreground horizon & chalet)
    for (let x = 0; x < PIXEL_W; x += 2) {
      const p = x / PIXEL_W;
      const y = 64 + 50 * p + Math.sin(p * Math.PI) * 9;
      px(target, x, y, 2, 1, "rgba(30, 41, 59, 0.5)");
    }
    return undefined;
  };

  const drawStaticForeground = (target: CanvasRenderingContext2D) => {
    // Rolling snowy alpine meadow & pines
    px(target, 0, 122, PIXEL_W, 58, m.snowGround[1]);
    for (let x = 0; x < PIXEL_W; x += 4) {
      const slope = Math.round(118 + Math.sin(x * 0.015) * 6 - (x / PIXEL_W) * 6);
      px(target, x, slope, 4, 22, m.snowGround[0]);
    }
    px(target, 0, 154, PIXEL_W, 26, m.snowGround[2]);

    const backPines = [16, 34, 52, 70, 134, 152, 276, 296];
    backPines.forEach((bx, i) =>
      drawSnowPine(target, bx, 134 + (i % 3) * 5, 14 + (i % 3) * 3, m)
    );

    // Chalet structure & snowman
    const cx = 190;
    const cy = 112;
    px(target, cx + 42, cy - 12, 7, 16, "#7c2d12");
    px(target, cx, cy + 8, 56, 26, "#8a5230");
    for (let ly = cy + 11; ly < cy + 34; ly += 4) px(target, cx, ly, 56, 1, "#6b3d22");
    px(target, cx - 2, cy + 31, 60, 5, "#64748b");
    px(target, cx - 4, cy + 35, 64, 7, "rgba(253, 224, 71, 0.22)");
    px(target, cx + 7, cy + 13, 11, 10, "#fde047");
    px(target, cx + 7, cy + 17, 11, 1, "#78350f");
    px(target, cx + 12, cy + 13, 1, 10, "#78350f");
    px(target, cx + 38, cy + 13, 11, 10, "#fde047");
    px(target, cx + 38, cy + 17, 11, 1, "#78350f");
    px(target, cx + 43, cy + 13, 1, 10, "#78350f");
    px(target, cx + 23, cy + 18, 10, 15, "#5c3018");
    px(target, cx + 25, cy + 20, 6, 5, "#fbbf24");
    for (let r = 0; r < 15; r++) {
      const rw = 70 - r * 4;
      px(target, cx + 28 - rw / 2, cy + 9 - r, rw, 2, "#5c3420");
      px(target, cx + 28 - rw / 2 + 1, cy + 7 - r, Math.max(4, rw - 2), 2, "#ffffff");
    }

    px(target, 90, 147, 12, 10, "#ffffff");
    px(target, 92, 139, 8, 8, "#ffffff");
    px(target, 91, 146, 10, 2, "#ef4444");
    px(target, 94, 141, 1, 1, "#0f172a");
    px(target, 97, 141, 1, 1, "#0f172a");
    px(target, 96, 142, 3, 1, "#f97316");
    px(target, 92, 136, 8, 3, "#1e293b");
    px(target, 90, 138, 12, 1, "#1e293b");

    drawSnowPine(target, 14, 170, 22, m);
    drawSnowPine(target, 306, 170, 22, m);
  };

  const cached = getOrBakeStaticLayer(
    cacheHolder,
    `alpine_chalet:${mood}`,
    PIXEL_W,
    PIXEL_H,
    drawStaticBackdrop,
    drawStaticForeground
  );
  if (cached) {
    ctx.drawImage(cached.canvas, 0, 0);
  } else {
    drawStaticBackdrop(ctx);
  }

  // Animated gondolas sit between the far mountain/cable backdrop and the closer horizon/chalet
  for (const offset of [0.12, 0.62]) {
    const p = (t * 0.04 + offset) % 1;
    const gx = PIXEL_W * p;
    const gy = 64 + 50 * p + Math.sin(p * Math.PI) * 9;
    px(ctx, gx, gy, 1, 6, "#334155");
    px(ctx, gx - 5, gy + 5, 11, 7, "#dc2626");
    px(ctx, gx - 4, gy + 6, 9, 3, "#fef08a");
    px(ctx, gx - 5, gy + 4, 11, 2, "#f8fafc");
  }

  if (cached?.foreCanvas) {
    ctx.drawImage(cached.foreCanvas, 0, 0);
  } else {
    drawStaticForeground(ctx);
  }

  const cx = 190;
  const cy = 112;
  for (let i = 0; i < 6; i++) {
    const prog = (t * 0.42 + i * 0.17) % 1;
    const smX = cx + 44 + Math.sin(prog * 5 + t) * 5 + prog * 12;
    const smY = cy - 14 - prog * 28;
    const sz = Math.round(3 + prog * 4);
    px(ctx, smX, smY, sz, sz - 1, `rgba(255, 255, 255, ${(0.65 * (1 - prog)).toFixed(2)})`);
  }
  drawStringLights(ctx, cx - 5, cy + 10, cx + 61, cy + 10, 3, 9, t, true);

  drawWinterMonster(ctx, 112, 148, "#38bdf8", "#e0f2fe", "#f43f5e", t);
  drawWinterMonster(ctx, 164, 149, "#34d399", "#d1fae5", "#f59e0b", t + 1.2);
  drawSceneWorkingMonsters(ctx, "alpine_chalet", opts.workingMonsters, t);
  if (opts.snow) drawSnowfall(ctx, t);
}

/** S-3: Dolomites Glacier Gorge, Mirror Lake & Red Express Viaduct Train */
const EXPRESS_MAIN_RIDGE: ReadonlyArray<readonly [number, number]> = [
  [0, 32], [34, 42], [58, 62], [94, 76], [138, 66], [176, 36],
  [194, 28], [214, 44], [242, 34], [268, 56], [300, 64], [320, 48],
];

function drawGlacierExpressScene(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood,
  t: number,
  opts: PixelSceneRenderOptions,
  cacheHolder?: ChillStaticCacheHolder
): void {
  const m = WINTER_PALETTES[mood];
  const isNight = mood === "night";
  const sunRight = mood !== "golden";
  const lakeTop = 104;
  const lakeBot = 152;

  drawSkyBands(ctx, m.sky, lakeTop + 4, m.stars, isNight, m.sunX, m.sunY, m.sun, m.sunRing, t);
  if (m.aurora) drawAuroraCurtains(ctx, t, 0.9);
  if (!isNight) {
    drawFluffyCloud(ctx, ((34 + t * 1.0) % (PIXEL_W + 70)) - 45, 20, 1.05, m.cloud, m.cloudShade);
    drawFluffyCloud(ctx, ((185 + t * 0.7) % (PIXEL_W + 70)) - 45, 16, 1.2, m.cloud, m.cloudShade);
  }

  const drawStaticPeaksAndLake = (target: CanvasRenderingContext2D) => {
    drawNaturalMassif(
      target,
      [
        [0, 62], [58, 48], [116, 62], [178, 38], [218, 50], [274, 44], [320, 60],
      ],
      lakeTop + 2,
      m,
      { cragAmp: 4.5, seed: 71, sunFromRight: sunRight, isFar: true }
    );

    drawNaturalMassif(target, EXPRESS_MAIN_RIDGE, lakeTop + 2, m, {
      cragAmp: 6.5,
      seed: 83,
      sunFromRight: sunRight,
      snowBias: 0.48,
    });
    drawValleyMist(target, 86, 18, m.mist);

    // Base glacial lake bands
    const bands = m.lake.length;
    for (let i = 0; i < bands; i++) {
      const y0 = lakeTop + Math.floor((i * (lakeBot - lakeTop)) / bands);
      const y1 = lakeTop + Math.ceil(((i + 1) * (lakeBot - lakeTop)) / bands);
      px(target, 0, y0, PIXEL_W, y1 - y0, m.lake[i]);
    }

    // Precompute ridge heights once for O(1) animated lake reflections
    const ridgeHeights = new Int16Array(PIXEL_W);
    for (let x = 0; x < PIXEL_W; x++) {
      ridgeHeights[x] = sampleRidgeProfile(EXPRESS_MAIN_RIDGE, x, 5, 83);
    }
    return ridgeHeights;
  };

  const cached = getOrBakeStaticLayer(
    cacheHolder,
    `glacier_express:${mood}`,
    PIXEL_W,
    PIXEL_H,
    drawStaticPeaksAndLake
  );
  let ridgeHeights: Int16Array | undefined;
  if (cached) {
    ctx.drawImage(cached.canvas, 0, 0);
    ridgeHeights = cached.ridgeHeights;
  } else {
    ridgeHeights = drawStaticPeaksAndLake(ctx);
  }

  // Rippled lake reflection using precomputed ridge heights (zero noise math per frame!)
  for (let y = lakeTop + 2; y < lakeBot - 6; y += 3) {
    const depth = y - lakeTop;
    const mirrorY = lakeTop - depth * 1.4;
    const drift = Math.round(Math.sin(t * 2 + y * 0.45) * 2.5);
    for (let x = 0; x < PIXEL_W; x += 4) {
      const ridgeY = ridgeHeights
        ? ridgeHeights[x]
        : sampleRidgeProfile(EXPRESS_MAIN_RIDGE, x, 5, 83);
      if (ridgeY < mirrorY) {
        px(ctx, x + drift, y, 4, 1, "rgba(224, 244, 255, 0.2)");
      }
    }
  }

  // Stone viaduct bridge
  const bridgeY = 114;
  px(ctx, 0, bridgeY, PIXEL_W, 6, "#94a3b8");
  px(ctx, 0, bridgeY - 1, PIXEL_W, 2, "#ffffff");
  for (let ax = 12; ax < PIXEL_W; ax += 38) {
    px(ctx, ax, bridgeY + 5, 10, 28, "#64748b");
    px(ctx, ax + 1, bridgeY + 5, 3, 28, "#94a3b8");
    px(ctx, ax + 10, bridgeY + 5, 28, 4, "#64748b");
    px(ctx, ax + 10, bridgeY + 9, 4, 4, "#64748b");
    px(ctx, ax + 34, bridgeY + 9, 4, 4, "#64748b");
  }

  // Red 3-car panoramic Glacier Express train
  const tx = Math.floor((t * 24) % (PIXEL_W + 180)) - 150;
  const drawRedCar = (cx: number, isEngine: boolean) => {
    px(ctx, cx, bridgeY - 11, 40, 10, "#dc2626");
    px(ctx, cx, bridgeY - 12, 40, 2, "#f8fafc");
    px(ctx, cx, bridgeY - 3, 40, 2, "#991b1b");
    for (let wx = 4; wx < 34; wx += 8) px(ctx, cx + wx, bridgeY - 9, 6, 5, "#fef08a");
    if (isEngine) {
      px(ctx, cx + 40, bridgeY - 7, 16, 4, "rgba(254, 240, 138, 0.28)");
      px(ctx, cx + 39, bridgeY - 6, 2, 2, "#ffffff");
    }
    px(ctx, cx + 6, bridgeY - 1, 4, 2, "#1e293b");
    px(ctx, cx + 30, bridgeY - 1, 4, 2, "#1e293b");
  };
  drawRedCar(tx, false);
  px(ctx, tx + 40, bridgeY - 8, 3, 5, "#334155");
  drawRedCar(tx + 43, false);
  px(ctx, tx + 83, bridgeY - 8, 3, 5, "#334155");
  drawRedCar(tx + 86, true);

  // Cliffside tunnel portal on far left
  px(ctx, 0, 74, 26, 46, m.rockShade);
  px(ctx, 0, 70, 20, 8, m.snowMid);
  px(ctx, 16, 98, 12, 16, "#1e293b");
  px(ctx, 15, 96, 14, 3, "#94a3b8");

  // Snowy foreground shore & lantern pier
  px(ctx, 0, 146, PIXEL_W, 34, m.snowGround[0]);
  px(ctx, 0, 158, PIXEL_W, 22, m.snowGround[1]);
  px(ctx, 222, 142, 48, 4, "#8a5a3c");
  px(ctx, 228, 146, 3, 8, "#5c3620");
  px(ctx, 260, 146, 3, 8, "#5c3620");
  px(ctx, 264, 132, 2, 12, "#475569");
  px(ctx, 260, 128, 10, 10, "rgba(253, 224, 71, 0.3)");
  px(ctx, 263, 131, 4, 4, "#fef08a");

  drawSnowPine(ctx, 20, 164, 22, m);
  drawSnowPine(ctx, 44, 156, 15, m);
  drawSnowPine(ctx, 300, 166, 22, m);

  drawWinterMonster(ctx, 74, 149, "#a78bfa", "#ede9fe", "#ef4444", t);
  drawWinterMonster(ctx, 244, 134, "#34d399", "#d1fae5", "#fbbf24", t + 1);
  drawSceneWorkingMonsters(ctx, "glacier_express", opts.workingMonsters, t);
  if (opts.snow) drawSnowfall(ctx, t);
}

export function drawChillPixelScene(
  ctx: CanvasRenderingContext2D,
  scene: PixelBackdropScene,
  mood: ResolvedChillMood,
  elapsedSec: number,
  opts: PixelSceneRenderOptions,
  cacheHolder?: ChillStaticCacheHolder
): void {
  switch (scene) {
    case "resort_beach":
      drawResortBeachScene(
        ctx,
        mood,
        elapsedSec,
        opts,
        cacheHolder,
        getOrBakeStaticLayer
      );
      break;
    case "coastal_train":
      drawCoastalTrainScene(ctx, mood, elapsedSec, opts, cacheHolder);
      break;
    case "alpine_chalet":
      drawAlpineChaletScene(ctx, mood, elapsedSec, opts, cacheHolder);
      break;
    case "glacier_express":
      drawGlacierExpressScene(ctx, mood, elapsedSec, opts, cacheHolder);
      break;
    case "rainy_cafe":
      drawRainyCafeScene(
        ctx,
        mood,
        elapsedSec,
        opts,
        cacheHolder,
        getOrBakeStaticLayer
      );
      break;
  }
  if (opts.easterEggs && opts.easterEggs.length > 0) {
    pruneAndDrawPixelEasterEggs(ctx, opts.easterEggs, elapsedSec);
  }
}
