import type { ResolvedChillMood } from "./zenChillBackdrop";
import { drawSceneWorkingMonsters } from "./zenPixelWorkers";
import type {
  ChillStaticCacheHolder,
  PixelSceneRenderOptions,
} from "./zenPixelScenes";

function drawPixelHill(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  baseY: number,
  radiusX: number,
  height: number,
  color: string
): void {
  ctx.fillStyle = color;
  for (let x = -radiusX; x <= radiusX; x++) {
    const norm = x / radiusX;
    const h = Math.floor(Math.cos((norm * Math.PI) / 2) * height);
    if (h > 0) {
      ctx.fillRect(Math.round(centerX + x), baseY - h, 1, h);
    }
  }
}

interface CoastPalette {
  sky: string[];
  sun: string;
  sunGlow: string;
  cloud: string;
  cloudShade: string;
  islandFar: string;
  islandNear: string;
  sea: string[];
  foam: string;
  sand: string[];
  palm: string;
  palmMid: string;
  palmHi: string;
  coconut: string;
  stars: boolean;
  sunY: number;
  sunX: number;
}

const SERENE_COAST_PALETTES: Record<ResolvedChillMood, CoastPalette> = {
  day: {
    sky: ["#3876c4", "#5599dc", "#7ebce8", "#b2daf2", "#e2f2fa"],
    sun: "#fffbe6",
    sunGlow: "rgba(255, 250, 214, 0.32)",
    cloud: "#ffffff",
    cloudShade: "#cce3f5",
    islandFar: "#5f8db8",
    islandNear: "#3f6d96",
    sea: ["#2368a8", "#2d7ec2", "#3e97d4", "#5fb4e0", "#8fd0ea"],
    foam: "#f0fbff",
    sand: ["#ebd09b", "#d9b77c", "#bfa06a"],
    palm: "#183329",
    palmMid: "#234a39",
    palmHi: "#356b4f",
    coconut: "#3d2817",
    stars: false,
    sunY: 0.24,
    sunX: 0.28,
  },
  golden: {
    sky: ["#323f75", "#5a588f", "#9e6f99", "#de918c", "#f5be8e", "#fce3ad"],
    sun: "#fff2cc",
    sunGlow: "rgba(255, 224, 150, 0.34)",
    cloud: "#ffe2c7",
    cloudShade: "#c48496",
    islandFar: "#58507d",
    islandNear: "#3b355c",
    sea: ["#2b3d6e", "#3d558a", "#5f74a6", "#8d8eb8", "#b9a6c4"],
    foam: "#f7e3e4",
    sand: ["#8a7384", "#6e5a6d", "#504154"],
    palm: "#181d38",
    palmMid: "#272e54",
    palmHi: "#4c466e",
    coconut: "#2e1e2b",
    stars: true,
    sunY: 0.46,
    sunX: 0.34,
  },
  sunset: {
    sky: ["#1c1b42", "#472c64", "#98446c", "#de6d60", "#f7ad67", "#fce09b"],
    sun: "#fff0b3",
    sunGlow: "rgba(255, 194, 102, 0.38)",
    cloud: "#ffd3a1",
    cloudShade: "#c46872",
    islandFar: "#492954",
    islandNear: "#2e1c3d",
    sea: ["#26204b", "#4c2c5e", "#873e62", "#ba5c62", "#d98862"],
    foam: "#ffd9b3",
    sand: ["#87545a", "#6b3f4a", "#4d2c3b"],
    palm: "#140e24",
    palmMid: "#26183d",
    palmHi: "#5c334d",
    coconut: "#291521",
    stars: true,
    sunY: 0.48,
    sunX: 0.52,
  },
  night: {
    sky: ["#070b1a", "#0c142e", "#122147", "#18315e", "#1e4070"],
    sun: "#eef6ff",
    sunGlow: "rgba(186, 225, 255, 0.28)",
    cloud: "#294673",
    cloudShade: "#16294a",
    islandFar: "#0d1b36",
    islandNear: "#081124",
    sea: ["#071226", "#0b1e3b", "#102c52", "#163c69", "#1e507d"],
    foam: "#8ecae6",
    sand: ["#1c2a42", "#142036", "#0d1626"],
    palm: "#050914",
    palmMid: "#0c162e",
    palmHi: "#1b3057",
    coconut: "#080f1f",
    stars: true,
    sunY: 0.25,
    sunX: 0.66,
  },
};

const COAST_STARS = Array.from({ length: 42 }, (_, i) => ({
  x: ((i * 73 + 17) % 100) / 100,
  y: ((i * 41 + 9) % 44) / 100,
  phase: i * 0.9,
  size: i % 5 === 0 ? 2 : 1,
}));

/**
 * Lush multi-pass tropical palm tree with tapered ribbed trunk, 10 arched feathery fronds
 * (hanging pixel pinnae), and coconut cluster.
 */
function drawLushCoastPalm(
  ctx: CanvasRenderingContext2D,
  baseX: number,
  baseY: number,
  dir: number,
  sway: number,
  p: CoastPalette,
  scale = 1
): void {
  const steps = Math.round(28 * scale);
  let tipX = baseX;
  let tipY = baseY;

  // 1. Tapered curved trunk with flared base and bark ring highlights
  for (let i = 0; i < steps; i++) {
    const prog = i / steps;
    const curve = Math.sin(prog * 1.42) * 14 * scale;
    const x = Math.round(baseX - dir * curve + sway * prog * 0.65);
    const y = baseY - Math.round(i * 2 * scale);
    const w = Math.max(2, Math.round((6 - prog * 3.1) * scale));
    ctx.fillStyle = p.palm;
    ctx.fillRect(x - Math.floor(w / 2), y, w, Math.max(2, Math.ceil(2.5 * scale)));
    if (i % 3 === 0) {
      ctx.fillStyle = p.palmMid;
      ctx.fillRect(x - Math.floor(w / 2) + (dir > 0 ? 0 : Math.max(0, w - 2)), y, Math.max(1, Math.floor(w / 2)), 1);
    }
    tipX = x;
    tipY = y;
  }

  // 2. Two-pass lush canopy: back shadow fronds first, then front highlighted fronds with hanging pinnae
  const frondSpecs = [
    // Back layer (darker silhouette depth)
    { a: -2.85, len: 22, droop: 0.048, layer: 0 },
    { a: -2.35, len: 24, droop: 0.042, layer: 0 },
    { a: -1.65, len: 21, droop: 0.036, layer: 0 },
    { a: -0.95, len: 23, droop: 0.042, layer: 0 },
    { a: -0.25, len: 22, droop: 0.048, layer: 0 },
    // Front layer (rich mid + rim highlight)
    { a: -2.6, len: 25, droop: 0.052, layer: 1 },
    { a: -2.0, len: 23, droop: 0.04, layer: 1 },
    { a: -1.3, len: 22, droop: 0.038, layer: 1 },
    { a: -0.6, len: 25, droop: 0.048, layer: 1 },
    { a: 0.12, len: 21, droop: 0.055, layer: 1 },
    { a: 0.62, len: 17, droop: 0.06, layer: 1 },
  ];

  for (const f of frondSpecs) {
    const maxR = Math.round(f.len * scale);
    for (let r = 0; r < maxR; r++) {
      const frac = r / maxR;
      const fx = Math.round(tipX + Math.cos(f.a) * r * 1.25 + sway * frac);
      const fy = Math.round(tipY + Math.sin(f.a) * r * 0.85 + r * r * f.droop);

      // Frond spine
      ctx.fillStyle = f.layer === 0 ? p.palm : frac < 0.72 && r % 3 === 0 ? p.palmHi : p.palmMid;
      ctx.fillRect(fx, fy, 2, 2);

      // Hanging feathery leaflets (pinnae) dropping beneath the spine
      if (r >= 2 && r < maxR - 1) {
        const leafletLen = Math.max(
          2,
          Math.round(Math.sin(frac * Math.PI) * 6.5 * scale)
        );
        ctx.fillStyle = f.layer === 0 ? p.palm : r % 2 === 0 ? p.palmMid : p.palm;
        ctx.fillRect(fx, fy + 2, 1, leafletLen);
        if (f.layer === 1 && frac > 0.2 && frac < 0.75 && r % 2 === 0) {
          ctx.fillStyle = p.palmHi;
          ctx.fillRect(fx, fy, 1, 1);
        }
      }
    }
  }

  // 3. Crown hub + coconut cluster so center never looks hollow
  ctx.fillStyle = p.palm;
  ctx.fillRect(tipX - 3, tipY - 2, 6, 4);
  ctx.fillStyle = p.coconut;
  ctx.fillRect(tipX - 2, tipY + 1, 2, 2);
  ctx.fillRect(tipX + 1, tipY + 1, 2, 2);
  ctx.fillRect(tipX - 1, tipY + 3, 2, 2);
}

function drawCornerCoastalBush(
  ctx: CanvasRenderingContext2D,
  x: number,
  baseY: number,
  w: number,
  p: CoastPalette
): void {
  ctx.fillStyle = p.palm;
  ctx.fillRect(x, baseY - 6, w, 6);
  ctx.fillRect(x + 2, baseY - 9, Math.max(2, w - 4), 4);
  ctx.fillStyle = p.palmMid;
  ctx.fillRect(x + 1, baseY - 7, Math.max(2, w - 3), 2);
  ctx.fillStyle = p.palmHi;
  ctx.fillRect(x + 3, baseY - 9, Math.max(2, w - 7), 1);
}

export type BakeStaticLayerFn = (
  holder: ChillStaticCacheHolder | undefined,
  key: string,
  width: number,
  height: number,
  bake: (ctx: CanvasRenderingContext2D) => Int16Array | undefined,
  bakeFore?: (ctx: CanvasRenderingContext2D) => void
) => { canvas: HTMLCanvasElement; foreCanvas?: HTMLCanvasElement } | null;

/**
 * Serene 240x135 Pixel Resort Coast:
 * Uses 2-layer static cache (`canvas` = sky, `foreCanvas` = islands + ocean + beach)
 * so the sunset sun & halo naturally occlude behind the distant mountain ridge.
 */
let palmCacheMood: ResolvedChillMood | null = null;
const palmLayerCache = new Map<number, HTMLCanvasElement>();

function getOrBakeResortPalmLayer(
  mood: ResolvedChillMood,
  sway: number,
  W: number,
  H: number,
  p: CoastPalette
): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (palmCacheMood !== mood) {
    for (const c of palmLayerCache.values()) {
      c.width = 0;
      c.height = 0;
    }
    palmLayerCache.clear();
    palmCacheMood = mood;
  }
  const existing = palmLayerCache.get(sway);
  if (existing) return existing;
  const off = document.createElement("canvas");
  off.width = W;
  off.height = H;
  const octx = off.getContext("2d");
  if (!octx) return null;
  drawLushCoastPalm(octx, 4, H, -1, Math.round(sway * 0.7), p, 0.68);
  drawLushCoastPalm(octx, W - 4, H, 1, -Math.round(sway * 0.7), p, 0.68);
  drawLushCoastPalm(octx, 18, H, -1, sway, p, 1.0);
  drawLushCoastPalm(octx, W - 16, H, 1, -sway, p, 1.0);
  drawCornerCoastalBush(octx, 0, H, 14, p);
  drawCornerCoastalBush(octx, W - 14, H, 14, p);
  if (palmLayerCache.size >= 5) {
    const oldest = palmLayerCache.keys().next().value;
    if (oldest !== undefined) {
      const old = palmLayerCache.get(oldest);
      if (old) {
        old.width = 0;
        old.height = 0;
      }
      palmLayerCache.delete(oldest);
    }
  }
  palmLayerCache.set(sway, off);
  return off;
}

export function drawResortBeachScene(
  ctx: CanvasRenderingContext2D,
  mood: ResolvedChillMood,
  t: number,
  opts: PixelSceneRenderOptions,
  cacheHolder: ChillStaticCacheHolder | undefined,
  getOrBakeStaticLayer: BakeStaticLayerFn
): void {
  const W = 240;
  const H = 135;
  const p = SERENE_COAST_PALETTES[mood];
  const horizon = 74;
  const seaTop = horizon;
  const sandTop = 114;
  const seaH = sandTop - seaTop;
  const sx = Math.floor(p.sunX * W);
  const sy = Math.floor(p.sunY * H);

  const drawSkyStatic = (target: CanvasRenderingContext2D) => {
    const bands = p.sky.length;
    const bandH = horizon / bands;
    for (let i = 0; i < bands; i++) {
      const y0 = Math.floor(i * bandH);
      const y1 = Math.ceil((i + 1) * bandH);
      target.fillStyle = p.sky[i];
      target.fillRect(0, y0, W, y1 - y0);
      if (i < bands - 1) {
        target.fillStyle = p.sky[i + 1];
        for (let x = 0; x < W; x += 2) {
          target.fillRect(x + (i % 2), y1 - 2, 1, 1);
        }
      }
    }
  };

  const drawHorizonAndShore = (target: CanvasRenderingContext2D) => {
    // Distant pixel tropical islands / mountain ridge on horizon (occludes sunset sun!)
    drawPixelHill(target, 152, horizon, 52, 11, p.islandFar);
    drawPixelHill(target, 180, horizon, 44, 8, p.islandNear);
    drawPixelHill(target, 26, horizon, 32, 6, p.islandNear);

    // Banded pixel ocean
    const seaBands = p.sea.length;
    for (let i = 0; i < seaBands; i++) {
      const y0 = seaTop + Math.floor((i * seaH) / seaBands);
      const y1 = seaTop + Math.ceil(((i + 1) * seaH) / seaBands);
      target.fillStyle = p.sea[i];
      target.fillRect(0, y0, W, y1 - y0);
    }

    // Static sandy beach shore
    for (let i = 0; i < p.sand.length; i++) {
      target.fillStyle = p.sand[i];
      target.fillRect(0, sandTop + i * 7, W, 8);
    }
  };

  const cached = getOrBakeStaticLayer(
    cacheHolder,
    `resort_beach_v2:${mood}`,
    W,
    H,
    (skyCtx) => {
      drawSkyStatic(skyCtx);
      return undefined;
    },
    (foreCtx) => {
      drawHorizonAndShore(foreCtx);
    }
  );

  // 1. Sky layer
  if (cached) {
    ctx.drawImage(cached.canvas, 0, 0);
  } else {
    drawSkyStatic(ctx);
  }

  // 2. Twinkling pixel stars (in sky, behind mountains)
  if (p.stars) {
    for (const st of COAST_STARS) {
      const alpha =
        mood === "night"
          ? 0.45 + 0.55 * Math.sin(t * 2.1 + st.phase)
          : 0.2 + 0.35 * Math.sin(t * 1.8 + st.phase);
      ctx.fillStyle = `rgba(255,252,235,${alpha.toFixed(2)})`;
      ctx.fillRect(Math.floor(st.x * W), Math.floor(st.y * H), st.size, st.size);
    }
  }

  // 3. Pixel Sun / Moon + stepped halo (drawn BEFORE mountains so sunset sun sets behind ridge!)
  ctx.fillStyle = p.sunGlow;
  ctx.fillRect(sx - 13, sy - 9, 26, 18);
  ctx.fillRect(sx - 10, sy - 12, 20, 24);
  ctx.fillStyle = p.sun;
  ctx.fillRect(sx - 7, sy - 5, 14, 10);
  ctx.fillRect(sx - 5, sy - 7, 10, 14);
  if (mood === "night") {
    ctx.fillStyle = p.sky[1];
    ctx.fillRect(sx - 1, sy - 6, 7, 8);
    ctx.fillRect(sx + 1, sy - 4, 6, 7);
  }

  // 4. Slow drifting chunky pixel clouds (behind distant mountain peaks)
  const clouds = [
    { base: 24, y: 20, w: 30, speed: 1.4 },
    { base: 118, y: 14, w: 40, speed: 1.0 },
    { base: 186, y: 28, w: 26, speed: 1.8 },
  ];
  for (const cl of clouds) {
    const cx = Math.floor((cl.base + t * cl.speed) % (W + 50)) - 25;
    ctx.fillStyle = p.cloudShade;
    ctx.fillRect(cx, cl.y + 4, cl.w, 3);
    ctx.fillStyle = p.cloud;
    ctx.fillRect(cx + 3, cl.y + 1, cl.w - 6, 4);
    ctx.fillRect(cx + 8, cl.y - 2, cl.w - 16, 4);
  }

  // 5. Distant mountains/islands + ocean + sandy shore (cleanly occludes lower sun & halo)
  if (cached?.foreCanvas) {
    ctx.drawImage(cached.foreCanvas, 0, 0);
  } else {
    drawHorizonAndShore(ctx);
  }

  // 6. Animated pixel sun/moon shimmer on water
  for (let y = seaTop + 2; y < sandTop - 5; y += 2) {
    const ratio = (y - seaTop) / seaH;
    const maxW = Math.floor(14 + ratio * 22);
    const drift = Math.round(Math.sin(t * 2.4 + y * 0.7) * (2 + ratio * 3));
    const segW = Math.max(
      4,
      Math.floor(maxW * (0.55 + 0.45 * Math.sin(t * 3 + y)))
    );
    ctx.fillStyle =
      mood === "night"
        ? "rgba(210, 238, 255, 0.55)"
        : "rgba(255, 240, 190, 0.65)";
    ctx.fillRect(sx - Math.floor(segW / 2) + drift, y, segW, 1);
  }

  // 7. Tiny pixel sailboat bobbing calmly
  const boatX = Math.floor((68 + t * 0.9) % (W - 40)) + 16;
  const boatY = seaTop + 9 + (Math.sin(t * 2.2) > 0 ? 0 : 1);
  ctx.fillStyle = "#2b1d2e";
  ctx.fillRect(boatX, boatY, 10, 2);
  ctx.fillRect(boatX + 1, boatY + 2, 8, 1);
  ctx.fillStyle = "#fff8ec";
  ctx.fillRect(boatX + 4, boatY - 6, 1, 6);
  ctx.fillRect(boatX + 5, boatY - 5, 2, 4);
  ctx.fillRect(boatX + 7, boatY - 3, 2, 2);

  // 8. Rolling pixel surf foam
  const waveShift = Math.round(Math.sin(t * 1.6) * 2);
  ctx.fillStyle = p.foam;
  for (let x = 0; x < W; x += 6) {
    const wy =
      sandTop -
      2 +
      Math.round(Math.sin(x * 0.08 + t * 1.8) * 1.4) +
      (waveShift > 0 ? 1 : 0);
    ctx.fillRect(x, wy, 5, 1);
    if ((x / 6) % 2 === 0) {
      ctx.fillRect(x + 2, wy + 2, 4, 1);
    }
  }

  // 9. Lush layered tropical palm silhouettes & coastal foliage (cached per (mood, sway) -> 1 drawImage instead of ~1,800 fillRects/frame)
  const sway = Math.round(Math.sin(t * 1.3) * 1.6);
  const palmCanvas = getOrBakeResortPalmLayer(mood, sway, W, H, p);
  if (palmCanvas) {
    ctx.drawImage(palmCanvas, 0, 0);
  } else {
    drawLushCoastPalm(ctx, 4, H, -1, Math.round(sway * 0.7), p, 0.68);
    drawLushCoastPalm(ctx, W - 4, H, 1, -Math.round(sway * 0.7), p, 0.68);
    drawLushCoastPalm(ctx, 18, H, -1, sway, p, 1.0);
    drawLushCoastPalm(ctx, W - 16, H, 1, -sway, p, 1.0);
    drawCornerCoastalBush(ctx, 0, H, 14, p);
    drawCornerCoastalBush(ctx, W - 14, H, 14, p);
  }

  // Warm beach lantern pixel glow at sunset/night
  if (mood === "night" || mood === "sunset") {
    const lx = W - 46;
    const ly = 117;
    ctx.fillStyle = "rgba(255, 206, 107, 0.25)";
    ctx.fillRect(lx - 4, ly - 4, 9, 9);
    ctx.fillStyle = "#ffe08a";
    ctx.fillRect(lx - 1, ly - 1, 3, 3);
  }

  // Tiny pixel seagull gliding high in sky
  const gx = Math.floor((t * 7 + 40) % (W + 30)) - 15;
  const gy = 34 + Math.round(Math.sin(t * 2.5) * 2);
  const wingUp = Math.sin(t * 5.2) > 0;
  ctx.fillStyle = mood === "night" ? "#93c5fd" : "#222038";
  ctx.fillRect(gx, gy, 2, 1);
  ctx.fillRect(gx - 2, wingUp ? gy - 1 : gy + 1, 2, 1);
  ctx.fillRect(gx + 2, wingUp ? gy - 1 : gy + 1, 2, 1);

  drawSceneWorkingMonsters(ctx, "resort_beach", opts.workingMonsters, t);
}
