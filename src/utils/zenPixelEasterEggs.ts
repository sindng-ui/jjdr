import type { ResolvedChillMood } from "./zenChillBackdrop";
import { px } from "./zenPixelCommon";
import type { PixelBackdropScene } from "./zenPixelScenes";

export const MAX_PIXEL_EASTER_EGGS = 8;

export type PixelEasterEggKind =
  | "shooting_star"
  | "water_ripple"
  | "seagull"
  | "snow_sparkle"
  | "chimney_puff"
  | "rain_splash"
  | "coffee_heart"
  | "monster_emote";

export interface PixelEasterEgg {
  id: number;
  kind: PixelEasterEggKind;
  x: number;
  y: number;
  bornSec: number;
  ttlSec: number;
  variant: number;
}

export interface WorkerSlotHit {
  x: number;
  y: number;
}

let nextEggId = 1;

function pushBoundedEgg(
  list: PixelEasterEgg[],
  egg: Omit<PixelEasterEgg, "id">
): PixelEasterEgg {
  const item: PixelEasterEgg = { ...egg, id: nextEggId++ };
  if (list.length >= MAX_PIXEL_EASTER_EGGS) {
    list.shift();
  }
  list.push(item);
  return item;
}

/**
 * Spawns a scene-aware interactive pixel easter egg at `(pxX, pxY)` inside the
 * bounded 8-slot ring buffer (0 extra timers — rendered inside the existing 12fps loop).
 */
export function spawnPixelEasterEgg(
  list: PixelEasterEgg[],
  scene: PixelBackdropScene,
  mood: ResolvedChillMood,
  pxX: number,
  pxY: number,
  nowSec: number,
  workingSlots: ReadonlyArray<WorkerSlotHit> = []
): PixelEasterEgg {
  // 1. Check if user clicked near a working monster -> pop pixel emote bubble!
  for (let i = 0; i < workingSlots.length; i++) {
    const slot = workingSlots[i];
    const dx = pxX - slot.x;
    const dy = pxY - (slot.y + 2);
    if (dx * dx + dy * dy <= 16 * 16) {
      return pushBoundedEgg(list, {
        kind: "monster_emote",
        x: slot.x,
        y: slot.y - 10,
        bornSec: nowSec,
        ttlSec: 2.0,
        variant: (nextEggId + i) % 4,
      });
    }
  }

  // 2. Scene & time-of-day-aware interactive toy (shooting stars ONLY in night sky!)
  if (scene === "rainy_cafe") {
    if (pxY > 118) {
      return pushBoundedEgg(list, {
        kind: "coffee_heart",
        x: pxX,
        y: pxY,
        bornSec: nowSec,
        ttlSec: 2.1,
        variant: nextEggId % 2,
      });
    }
    return pushBoundedEgg(list, {
      kind: "rain_splash",
      x: pxX,
      y: pxY,
      bornSec: nowSec,
      ttlSec: 1.5,
      variant: nextEggId % 3,
    });
  }

  if (scene === "resort_beach" || scene === "coastal_train") {
    if (pxY < 72) {
      return pushBoundedEgg(list, {
        kind: mood === "night" ? "shooting_star" : "seagull",
        x: pxX,
        y: pxY,
        bornSec: nowSec,
        ttlSec: mood === "night" ? 1.6 : 2.2,
        variant: nextEggId % 2,
      });
    }
    return pushBoundedEgg(list, {
      kind: "water_ripple",
      x: pxX,
      y: pxY,
      bornSec: nowSec,
      ttlSec: 1.7,
      variant: 0,
    });
  }

  // Winter scenes (alpine_chalet / glacier_express)
  if (pxY < 75) {
    return pushBoundedEgg(list, {
      kind: mood === "night" ? "shooting_star" : "snow_sparkle",
      x: pxX,
      y: pxY,
      bornSec: nowSec,
      ttlSec: 1.6,
      variant: nextEggId % 2,
    });
  }
  return pushBoundedEgg(list, {
    kind: nextEggId % 2 === 0 ? "snow_sparkle" : "chimney_puff",
    x: pxX,
    y: pxY,
    bornSec: nowSec,
    ttlSec: 1.9,
    variant: nextEggId % 2,
  });
}

/**
 * Prunes expired easter eggs in-place and renders active ones onto the pixel canvas.
 */
export function pruneAndDrawPixelEasterEggs(
  ctx: CanvasRenderingContext2D,
  list: PixelEasterEgg[],
  nowSec: number
): void {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    const age = nowSec - e.bornSec;
    if (age < 0 || age >= e.ttlSec) {
      list.splice(i, 1);
      continue;
    }
    const p = age / e.ttlSec; // 0..1
    const alpha = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85;
    const a = Math.max(0.08, Math.min(1, alpha));

    if (e.kind === "shooting_star") {
      const sx = Math.round(e.x + p * 44);
      const sy = Math.round(e.y + p * 22);
      px(ctx, sx, sy, 2, 2, `rgba(255, 252, 224, ${a.toFixed(2)})`);
      px(ctx, sx - 3, sy - 1, 3, 1, `rgba(255, 244, 190, ${(a * 0.7).toFixed(2)})`);
      px(ctx, sx - 7, sy - 3, 4, 1, `rgba(180, 220, 255, ${(a * 0.4).toFixed(2)})`);
    } else if (e.kind === "water_ripple") {
      const r = Math.round(2 + p * 12);
      const col = `rgba(220, 248, 255, ${(a * 0.75).toFixed(2)})`;
      px(ctx, e.x - r, e.y, r * 2, 1, col);
      px(ctx, e.x - Math.round(r * 0.7), e.y - 2, Math.round(r * 1.4), 1, col);
      px(ctx, e.x - Math.round(r * 0.7), e.y + 2, Math.round(r * 1.4), 1, col);
    } else if (e.kind === "seagull") {
      const gx = Math.round(e.x + p * 28);
      const gy = Math.round(e.y - p * 16 + Math.sin(age * 9) * 2);
      const wing = Math.sin(age * 11) > 0 ? -1 : 1;
      const col = `rgba(255, 255, 255, ${a.toFixed(2)})`;
      px(ctx, gx - 2, gy + wing, 2, 1, col);
      px(ctx, gx, gy, 2, 1, col);
      px(ctx, gx + 2, gy + wing, 2, 1, col);
    } else if (e.kind === "snow_sparkle") {
      const spread = Math.round(2 + p * 9);
      const col = `rgba(235, 248, 255, ${a.toFixed(2)})`;
      px(ctx, e.x - spread, e.y, 2, 1, col);
      px(ctx, e.x + spread, e.y, 2, 1, col);
      px(ctx, e.x, e.y - spread, 1, 2, col);
      px(ctx, e.x, e.y + spread, 1, 2, col);
    } else if (e.kind === "chimney_puff") {
      const py = Math.round(e.y - p * 18);
      const col = `rgba(240, 244, 252, ${(a * 0.65).toFixed(2)})`;
      px(ctx, e.x - 2, py, 5, 3, col);
      px(ctx, e.x - 1, py - 2, 3, 2, col);
    } else if (e.kind === "rain_splash") {
      const sp = Math.round(1 + p * 7);
      const col = `rgba(175, 224, 255, ${a.toFixed(2)})`;
      px(ctx, e.x - sp, e.y - Math.round(sp * 0.5), 1, 2, col);
      px(ctx, e.x + sp, e.y - Math.round(sp * 0.5), 1, 2, col);
      px(ctx, e.x, e.y + Math.round(p * 10), 1, 3, col);
    } else if (e.kind === "coffee_heart") {
      const hy = Math.round(e.y - p * 16);
      const col = `rgba(255, 160, 180, ${a.toFixed(2)})`;
      px(ctx, e.x - 2, hy, 2, 2, col);
      px(ctx, e.x + 1, hy, 2, 2, col);
      px(ctx, e.x - 1, hy + 2, 3, 1, col);
      px(ctx, e.x, hy + 3, 1, 1, col);
    } else if (e.kind === "monster_emote") {
      const by = Math.round(e.y - Math.sin(Math.min(1, p * 2.5) * Math.PI * 0.5) * 6);
      px(ctx, e.x - 5, by - 5, 11, 9, `rgba(16, 20, 32, ${(a * 0.88).toFixed(2)})`);
      px(ctx, e.x - 4, by - 4, 9, 7, `rgba(248, 250, 255, ${(a * 0.95).toFixed(2)})`);
      const iconCol =
        e.variant === 0
          ? `rgba(232, 92, 120, ${a.toFixed(2)})`
          : e.variant === 1
          ? `rgba(232, 178, 56, ${a.toFixed(2)})`
          : `rgba(72, 176, 224, ${a.toFixed(2)})`;
      px(ctx, e.x - 1, by - 2, 3, 3, iconCol);
    }
  }
}
