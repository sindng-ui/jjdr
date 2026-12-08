import type { WorkerPersona } from "./workerPersona";
import { px } from "./zenPixelCommon";
import type { PixelBackdropScene } from "./zenPixelScenes";

export interface WorkingBackdropMonster {
  key: string;
  persona: WorkerPersona;
}

interface WorkerSlotCoord {
  x: number;
  y: number;
}

/**
 * Curated non-overlapping left/right flank anchor slots per pixel scene so assigned
 * working monsters sit visibly on the open left/right edges (away from the centered
 * bottom Active Missions cards and away from trees, chalets, and snowmen).
 * Ordered alternating Left -> Right flanks so 1..6 workers stay balanced and unobstructed.
 */
const SCENE_WORKER_SLOTS: Record<PixelBackdropScene, WorkerSlotCoord[]> = {
  resort_beach: [
    { x: 38, y: 112 },
    { x: 196, y: 112 },
    { x: 56, y: 115 },
    { x: 178, y: 115 },
    { x: 24, y: 118 },
    { x: 214, y: 117 },
  ],
  coastal_train: [
    { x: 28, y: 141 },
    { x: 284, y: 141 },
    { x: 50, y: 146 },
    { x: 262, y: 146 },
    { x: 16, y: 151 },
    { x: 300, y: 150 },
  ],
  alpine_chalet: [
    { x: 30, y: 135 },
    { x: 286, y: 136 },
    { x: 54, y: 142 },
    { x: 262, y: 142 },
    { x: 18, y: 149 },
    { x: 298, y: 149 },
  ],
  glacier_express: [
    { x: 32, y: 138 },
    { x: 282, y: 138 },
    { x: 56, y: 144 },
    { x: 256, y: 136 },
    { x: 18, y: 150 },
    { x: 298, y: 148 },
  ],
  rainy_cafe: [
    { x: 34, y: 138 },
    { x: 282, y: 138 },
    { x: 58, y: 142 },
    { x: 256, y: 142 },
    { x: 20, y: 148 },
    { x: 298, y: 148 },
  ],
};

export function getSceneWorkerSlots(
  scene: PixelBackdropScene
): ReadonlyArray<WorkerSlotCoord> {
  return SCENE_WORKER_SLOTS[scene] ?? [];
}

/**
 * Renders a crisp pixel-art representation of a task's assigned `WorkerPersona`
 * actively working (typing bounce, tiny glowing laptop, and occasional focus spark).
 */
export function drawWorkingPersonaPixel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  persona: WorkerPersona,
  t: number,
  slotIdx: number
): void {
  const { body, shade, accent, belly, cheek } = persona.palette;
  const phase = slotIdx * 1.45 + x * 0.13;
  // Energetic working bob (slightly livelier than chilling ambient monsters)
  const bob =
    persona.bodyType === "ghost"
      ? Math.round(Math.sin(t * 4.2 + phase) * 1.3)
      : Math.round(Math.sin(t * 5.2 + phase) * 0.8);
  const my = y + bob;

  // Ground shadow
  px(ctx, x - 4, y + 8, 10, 2, "rgba(0, 0, 0, 0.26)");

  // Headgear / Ears / Horns / Antennae per bodyType
  if (persona.bodyType === "horned") {
    px(ctx, x - 4, my - 3, 2, 3, accent);
    px(ctx, x + 4, my - 3, 2, 3, accent);
    px(ctx, x - 3, my - 4, 1, 1, accent);
    px(ctx, x + 4, my - 4, 1, 1, accent);
  } else if (persona.bodyType === "catbot") {
    px(ctx, x - 4, my - 3, 2, 2, body);
    px(ctx, x + 4, my - 3, 2, 2, body);
    px(ctx, x - 3, my - 2, 1, 1, accent);
    px(ctx, x + 4, my - 2, 1, 1, accent);
  } else if (persona.bodyType === "alien") {
    px(ctx, x - 2, my - 3, 1, 3, body);
    px(ctx, x + 3, my - 3, 1, 3, body);
    px(ctx, x - 3, my - 4, 2, 2, accent);
    px(ctx, x + 3, my - 4, 2, 2, accent);
  } else if (persona.bodyType === "golem") {
    px(ctx, x - 5, my, 12, 7, shade);
    px(ctx, x - 3, my - 2, 8, 2, accent);
  }

  // Main body silhouette
  if (persona.bodyType === "golem") {
    px(ctx, x - 4, my, 10, 7, body);
  } else if (persona.bodyType === "ghost") {
    px(ctx, x - 4, my, 10, 6, body);
    px(ctx, x - 3, my - 1, 8, 7, body);
    // Wavy ghost hem
    px(ctx, x - 4, my + 6, 2, 2, body);
    px(ctx, x, my + 6, 2, 2, body);
    px(ctx, x + 4, my + 6, 2, 2, body);
  } else {
    px(ctx, x - 4, my, 10, 7, body);
    px(ctx, x - 3, my - 1, 8, 9, body);
    px(ctx, x - 4, my + 6, 10, 1, shade);
  }

  // Belly patch
  px(ctx, x - 2, my + 3, 6, 4, belly);

  // Eyes per eyeType
  if (persona.eyeType === "cyclops") {
    px(ctx, x - 1, my + 1, 4, 3, "#ffffff");
    px(ctx, x, my + 1, 2, 2, "#0f172a");
    px(ctx, x, my + 1, 1, 1, accent);
  } else if (persona.eyeType === "visor") {
    px(ctx, x - 3, my + 1, 8, 2, "#0f172a");
    const scan = Math.floor(t * 6 + slotIdx) % 4;
    px(ctx, x - 2 + scan, my + 1, 3, 1, accent);
  } else if (persona.eyeType === "glasses") {
    px(ctx, x - 3, my + 1, 3, 2, "#0f172a");
    px(ctx, x + 2, my + 1, 3, 2, "#0f172a");
    px(ctx, x, my + 1, 2, 1, "#94a3b8");
    px(ctx, x - 2, my + 1, 1, 1, "#ffffff");
    px(ctx, x + 3, my + 1, 1, 1, "#ffffff");
  } else if (persona.eyeType === "starry") {
    px(ctx, x - 2, my + 1, 2, 2, "#0f172a");
    px(ctx, x + 2, my + 1, 2, 2, "#0f172a");
    px(ctx, x - 2, my + 1, 1, 1, "#fde047");
    px(ctx, x + 2, my + 1, 1, 1, "#fde047");
  } else {
    px(ctx, x - 2, my + 1, 2, 2, "#0f172a");
    px(ctx, x + 2, my + 1, 2, 2, "#0f172a");
    px(ctx, x - 2, my + 1, 1, 1, "#ffffff");
    px(ctx, x + 2, my + 1, 1, 1, "#ffffff");
  }

  // Cheeks
  px(ctx, x - 3, my + 3, 1, 1, cheek);
  px(ctx, x + 4, my + 3, 1, 1, cheek);

  // Typing paws + tiny glowing pixel laptop right in front of the worker
  const tap = Math.floor(t * 8 + slotIdx) % 2;
  px(ctx, x - 5, my + 4 + tap, 2, 2, body);
  px(ctx, x + 5, my + 4 + (1 - tap), 2, 2, body);

  // Tiny laptop base & glowing screen
  const screenGlow = Math.floor(t * 5 + slotIdx) % 2 === 0 ? "#38bdf8" : "#a7f3d0";
  px(ctx, x + 6, y + 6, 5, 2, "#334155");
  px(ctx, x + 8, y + 3, 3, 3, "#1e293b");
  px(ctx, x + 8, y + 4, 2, 2, screenGlow);

  // Occasional focus spark pixel above head to show active work
  if (Math.sin(t * 4.5 + phase) > 0.55) {
    px(ctx, x + 5, my - 4, 1, 1, "#fde047");
    px(ctx, x + 6, my - 5, 1, 1, "#ffffff");
  }
}

export function drawSceneWorkingMonsters(
  ctx: CanvasRenderingContext2D,
  scene: PixelBackdropScene,
  workers: WorkingBackdropMonster[] | undefined,
  t: number
): void {
  if (!workers || workers.length === 0) return;
  const slots = SCENE_WORKER_SLOTS[scene];
  const count = Math.min(workers.length, slots.length);
  for (let i = 0; i < count; i++) {
    const slot = slots[i];
    drawWorkingPersonaPixel(ctx, slot.x, slot.y, workers[i].persona, t, i);
  }
}
