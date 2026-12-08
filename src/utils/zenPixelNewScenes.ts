import type { ResolvedChillMood } from "./zenChillBackdrop";
import { PIXEL_H, PIXEL_W, px } from "./zenPixelCommon";
import { drawSceneWorkingMonsters } from "./zenPixelWorkers";
import type {
  ChillStaticCacheHolder,
  ChillStaticLayerCache,
  PixelSceneRenderOptions,
} from "./zenPixelScenes";

type StaticLayerBaker = (
  holder: ChillStaticCacheHolder | undefined,
  key: string,
  width: number,
  height: number,
  bake: (ctx: CanvasRenderingContext2D) => Int16Array | undefined,
  bakeFore?: (ctx: CanvasRenderingContext2D) => void
) => ChillStaticLayerCache | null;

const CAFE_SKY: Record<ResolvedChillMood, [string, string, string]> = {
  day: ["#4b6b8a", "#7898b4", "#a8c0d4"],
  golden: ["#3a2d4c", "#8c5364", "#d9936a"],
  sunset: ["#241f3d", "#5c3458", "#b85d6c"],
  night: ["#0b1020", "#131c34", "#1d2a4a"],
};

const CAFE_BUILDINGS: ReadonlyArray<readonly [number, number, number]> = [
  [12, 54, 26],
  [42, 42, 22],
  [68, 62, 30],
  [104, 38, 24],
  [134, 52, 28],
  [168, 44, 26],
  [198, 58, 32],
  [236, 40, 24],
  [266, 50, 28],
  [296, 60, 22],
];

function drawCafeBackdropStatic(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood
): void {
  const sky = CAFE_SKY[mood];
  px(ctx, 0, 0, PIXEL_W, 42, sky[0]);
  px(ctx, 0, 42, PIXEL_W, 40, sky[1]);
  px(ctx, 0, 82, PIXEL_W, 38, sky[2]);

  const bldgCol = mood === "day" ? "#35485c" : "#111726";
  for (let i = 0; i < CAFE_BUILDINGS.length; i++) {
    const [bx, by, bw] = CAFE_BUILDINGS[i];
    px(ctx, bx, by, bw, 120 - by, bldgCol);
    for (let wy = by + 6; wy < 108; wy += 9) {
      for (let wx = bx + 4; wx < bx + bw - 5; wx += 6) {
        if ((wx * 7 + wy * 13 + i) % 5 === 0) {
          px(ctx, wx, wy, 3, 4, (wx + wy) % 2 === 0 ? "#ffd88a" : "#8ec8ff");
        }
      }
    }
  }
  px(ctx, 0, 108, PIXEL_W, 3, "#1b2234");
}

function drawCafeForeStatic(ctx: CanvasRenderingContext2D): void {
  // Cozy wooden cafe window frame & pendant lamp
  px(ctx, 0, 0, PIXEL_W, 12, "#241914");
  px(ctx, 0, 0, 12, PIXEL_H, "#241914");
  px(ctx, PIXEL_W - 12, 0, 12, PIXEL_H, "#241914");
  px(ctx, 108, 12, 4, 114, "#2d201a");
  px(ctx, 212, 12, 4, 114, "#2d201a");

  px(ctx, 72, 12, 1, 14, "#3d2d24");
  px(ctx, 64, 26, 17, 5, "#4a3426");
  px(ctx, 66, 31, 13, 3, "#ffe09a");
  px(ctx, 62, 34, 21, 10, "rgba(255, 220, 140, 0.14)");

  // Wooden counter sill & coffee mug
  px(ctx, 0, 124, PIXEL_W, 56, "#2a1e18");
  px(ctx, 0, 124, PIXEL_W, 3, "#4a3428");
  px(ctx, 148, 116, 10, 9, "#f0ebe1");
  px(ctx, 158, 118, 3, 5, "#d4cdc0");
  px(ctx, 150, 117, 6, 2, "#6b4428");
}

/**
 * New Pixel Scene 1: Rainy Lo-fi Cafe (320x180)
 * Pre-bakes static skyline & interior wooden frame into offscreen static layers.
 */
export function drawRainyCafeScene(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood,
  t: number,
  opts: PixelSceneRenderOptions,
  cacheHolder?: ChillStaticCacheHolder,
  getOrBakeStaticLayer?: StaticLayerBaker
): void {
  const staticLayer = getOrBakeStaticLayer?.(
    cacheHolder,
    `rainy_cafe:${mood}`,
    PIXEL_W,
    PIXEL_H,
    (offCtx) => {
      drawCafeBackdropStatic(offCtx, mood);
      return undefined;
    },
    (foreCtx) => {
      drawCafeForeStatic(foreCtx);
    }
  );

  if (staticLayer) {
    ctx.drawImage(staticLayer.canvas, 0, 0);
  } else {
    drawCafeBackdropStatic(ctx, mood);
  }

  // Passing elevated night train across horizon
  const trainX = Math.floor(((t * 22) % (PIXEL_W + 90)) - 90);
  px(ctx, trainX, 102, 76, 6, "#2c354d");
  for (let wx = 4; wx < 70; wx += 9) {
    px(ctx, trainX + wx, 104, 6, 2, "#ffe29a");
  }

  // Diagonal pixel rain streaks outside window
  const rainCol =
    mood === "day" ? "rgba(220,238,255,0.42)" : "rgba(164,210,255,0.48)";
  const rainXShift = Math.floor(t * 24);
  const rainYShift = Math.floor(t * 84);
  for (let i = 0; i < 42; i++) {
    const rx = (i * 19 + rainXShift) % PIXEL_W;
    const ry = (i * 23 + rainYShift) % 124;
    px(ctx, rx, ry, 1, 5, rainCol);
    px(ctx, rx - 1, ry + 5, 1, 3, rainCol);
  }

  if (staticLayer?.foreCanvas) {
    ctx.drawImage(staticLayer.foreCanvas, 0, 0);
  } else {
    drawCafeForeStatic(ctx);
  }

  // Dynamic coffee steam
  const steamOff = Math.round(Math.sin(t * 2.8) * 1.5);
  px(ctx, 151 + steamOff, 111, 1, 4, "rgba(255,248,236,0.55)");
  px(ctx, 154 - steamOff, 108, 1, 5, "rgba(255,248,236,0.45)");

  if (opts.workingMonsters && opts.workingMonsters.length > 0) {
    drawSceneWorkingMonsters(ctx, "rainy_cafe", opts.workingMonsters, t);
  }
}
