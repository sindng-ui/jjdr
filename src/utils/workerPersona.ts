export type MonsterBodyType =
  | "blob"
  | "horned"
  | "catbot"
  | "golem"
  | "ghost"
  | "alien";

export type MonsterEyeType = "round" | "cyclops" | "visor" | "starry" | "glasses";

export type MonsterMouthType = "smile" | "fang" | "cat" | "ooh";

export interface MonsterPalette {
  body: string;
  shade: string;
  accent: string;
  belly: string;
  cheek: string;
}

export interface WorkerPersona {
  name: string;
  role: string;
  bodyType: MonsterBodyType;
  eyeType: MonsterEyeType;
  mouthType: MonsterMouthType;
  palette: MonsterPalette;
}

const MONSTER_NAMES = [
  "Mochi", "Boba", "Poko", "Nori", "Kibo", "Taco", "Zuzu", "Milo",
  "Pip", "Luma", "Koko", "Bibi", "Sora", "Toto", "Roku", "Yuzu",
  "Gigi", "Dodo", "Neko", "Fuzu", "Baku", "Chibi", "Pika", "Tori",
  "Momo", "Kuma", "Ruru", "Sabi", "Otis", "Vivi", "Wisp", "Ziggy",
  "Miso", "Udon", "Puff", "Juno", "Kiki", "Tofu", "Mimi", "Bori",
  "Lulu", "Pebble", "Sprout", "Spark", "Pixel", "Byte", "Glitch", "Cosmo",
] as const;

const MONSTER_ROLES = [
  "Code Gremlin",
  "Bug Hunter",
  "Patch Wizard",
  "Build Goblin",
  "Test Sprite",
  "Refactor Imp",
  "Merge Knight",
  "Logic Slime",
  "Type Sentinel",
  "PR Alchemist",
  "Diff Ninja",
  "Stack Yeti",
] as const;

const BODY_TYPES: MonsterBodyType[] = [
  "blob",
  "horned",
  "catbot",
  "golem",
  "ghost",
  "alien",
];

const EYE_TYPES: MonsterEyeType[] = [
  "round",
  "cyclops",
  "visor",
  "starry",
  "glasses",
];

const MOUTH_TYPES: MonsterMouthType[] = ["smile", "fang", "cat", "ooh"];

const PALETTES: MonsterPalette[] = [
  { body: "#34d399", shade: "#059669", accent: "#a7f3d0", belly: "#d1fae5", cheek: "#fb7185" },
  { body: "#60a5fa", shade: "#2563eb", accent: "#bfdbfe", belly: "#dbeafe", cheek: "#f472b6" },
  { body: "#a78bfa", shade: "#7c3aed", accent: "#ddd6fe", belly: "#ede9fe", cheek: "#fb7185" },
  { body: "#fb923c", shade: "#ea580c", accent: "#fed7aa", belly: "#ffedd5", cheek: "#f43f5e" },
  { body: "#f472b6", shade: "#db2777", accent: "#fbcfe8", belly: "#fce7f3", cheek: "#fde047" },
  { body: "#2dd4bf", shade: "#0d9488", accent: "#99f6e4", belly: "#ccfbf1", cheek: "#fda4af" },
  { body: "#facc15", shade: "#ca8a04", accent: "#fef08a", belly: "#fef9c3", cheek: "#fb7185" },
  { body: "#fb7185", shade: "#e11d48", accent: "#fecdd3", belly: "#ffe4e6", cheek: "#fde047" },
];

/** Fast deterministic FNV-1a 32-bit hash */
export function hashPersonaSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const MAX_PERSONA_CACHE = 300;
const personaCache = new Map<string, WorkerPersona>();

/**
 * Generates a stable monster character persona (name, role, SVG traits, palette)
 * for any worktree path / branch so the same worker always keeps the same face
 * across Dispatch and Inbox views.
 */
export function getWorkerPersona(seed: string): WorkerPersona {
  const normalized = seed.trim().toLowerCase() || "worker-default";
  const cached = personaCache.get(normalized);
  if (cached) return cached;

  const h1 = hashPersonaSeed(normalized);
  const h2 = hashPersonaSeed(`${normalized}::traits`);
  const h3 = hashPersonaSeed(`${normalized}::color`);

  const persona: WorkerPersona = {
    name: MONSTER_NAMES[h1 % MONSTER_NAMES.length],
    role: MONSTER_ROLES[(h1 >>> 6) % MONSTER_ROLES.length],
    bodyType: BODY_TYPES[h2 % BODY_TYPES.length],
    eyeType: EYE_TYPES[(h2 >>> 4) % EYE_TYPES.length],
    mouthType: MOUTH_TYPES[(h2 >>> 9) % MOUTH_TYPES.length],
    palette: PALETTES[h3 % PALETTES.length],
  };

  if (personaCache.size >= MAX_PERSONA_CACHE) {
    const oldestKey = personaCache.keys().next().value;
    if (oldestKey !== undefined) personaCache.delete(oldestKey);
  }
  personaCache.set(normalized, persona);
  return persona;
}

/**
 * Resolves maximally distinct monster personas across a set of simultaneously active
 * working seeds (e.g. Zen Working cards, Chill pixel backdrop, Companion Active list):
 * - 1..6 workers: zero overlap on bodyType, palette color, AND name
 * - 7..8 workers: zero overlap on palette color, (bodyType, palette) pair, AND name
 * - 9..48 workers: zero overlap on all 48 (bodyType x palette) pairs AND 48 names
 * Preserves each worker's deterministic base persona whenever there is no collision.
 */
export function assignDistinctWorkerPersonas(
  seeds: readonly string[]
): Map<string, WorkerPersona> {
  const result = new Map<string, WorkerPersona>();
  if (seeds.length === 0) return result;

  const usedNames = new Set<string>();
  const pairCounts = new Map<string, number>();
  const bodyCounts = new Map<MonsterBodyType, number>();
  const paletteCounts = new Map<number, number>();
  const eyeCounts = new Map<MonsterEyeType, number>();
  const mouthCounts = new Map<MonsterMouthType, number>();

  for (const b of BODY_TYPES) bodyCounts.set(b, 0);
  for (let p = 0; p < PALETTES.length; p++) paletteCounts.set(p, 0);
  for (const e of EYE_TYPES) eyeCounts.set(e, 0);
  for (const m of MOUTH_TYPES) mouthCounts.set(m, 0);

  for (const rawSeed of seeds) {
    const normalized = rawSeed.trim().toLowerCase() || "worker-default";
    if (result.has(normalized)) continue;

    const base = getWorkerPersona(normalized);
    const h1 = hashPersonaSeed(normalized);
    const h2 = hashPersonaSeed(`${normalized}::traits`);
    const h3 = hashPersonaSeed(`${normalized}::color`);

    // 1. Distinct name (48 names)
    let chosenName = base.name;
    if (usedNames.has(chosenName) && usedNames.size < MONSTER_NAMES.length) {
      for (let step = 1; step < MONSTER_NAMES.length; step++) {
        const cand = MONSTER_NAMES[(h1 + step) % MONSTER_NAMES.length];
        if (!usedNames.has(cand)) {
          chosenName = cand;
          break;
        }
      }
    }

    // 2. Distinct (bodyType, palette) pair prioritizing zero body/palette reuse first
    const baseBodyIdx = BODY_TYPES.indexOf(base.bodyType);
    const basePalIdx = PALETTES.indexOf(base.palette);
    let chosenBody = base.bodyType;
    let chosenPalIdx = basePalIdx >= 0 ? basePalIdx : h3 % PALETTES.length;

    const basePairKey = `${chosenBody}:${chosenPalIdx}`;
    const baseHasBodyConflict = (bodyCounts.get(chosenBody) ?? 0) > 0;
    const baseHasPalConflict = (paletteCounts.get(chosenPalIdx) ?? 0) > 0;
    const baseHasPairConflict = (pairCounts.get(basePairKey) ?? 0) > 0;

    if (baseHasBodyConflict || baseHasPalConflict || baseHasPairConflict) {
      let bestScore = Number.POSITIVE_INFINITY;
      let bestBody = chosenBody;
      let bestPal = chosenPalIdx;

      for (let bi = 0; bi < BODY_TYPES.length; bi++) {
        const b = BODY_TYPES[(Math.max(0, baseBodyIdx) + bi) % BODY_TYPES.length];
        const bCount = bodyCounts.get(b) ?? 0;
        for (let pi = 0; pi < PALETTES.length; pi++) {
          const p = (chosenPalIdx + pi) % PALETTES.length;
          const pCount = paletteCounts.get(p) ?? 0;
          const pairUse = pairCounts.get(`${b}:${p}`) ?? 0;
          // Strongly prioritize: (1) unused pair, (2) both body & palette unused, (3) balanced spread
          const score =
            pairUse * 10_000 +
            (bCount > 0 ? 100 : 0) +
            (pCount > 0 ? 120 : 0) +
            (bCount + pCount) * 10;
          if (score < bestScore) {
            bestScore = score;
            bestBody = b;
            bestPal = p;
            if (score === 0) break;
          }
        }
        if (bestScore === 0) break;
      }
      chosenBody = bestBody;
      chosenPalIdx = bestPal;
    }

    // 3. Spread eye & mouth traits gently when bodyType repeats
    let chosenEye = base.eyeType;
    if ((bodyCounts.get(chosenBody) ?? 0) > 0) {
      let minEye = eyeCounts.get(chosenEye) ?? 0;
      const startEye = (h2 >>> 4) % EYE_TYPES.length;
      for (let i = 0; i < EYE_TYPES.length; i++) {
        const cand = EYE_TYPES[(startEye + i) % EYE_TYPES.length];
        const c = eyeCounts.get(cand) ?? 0;
        if (c < minEye) {
          minEye = c;
          chosenEye = cand;
        }
      }
    }

    let chosenMouth = base.mouthType;
    if ((bodyCounts.get(chosenBody) ?? 0) > 0) {
      let minMouth = mouthCounts.get(chosenMouth) ?? 0;
      const startMouth = (h2 >>> 9) % MOUTH_TYPES.length;
      for (let i = 0; i < MOUTH_TYPES.length; i++) {
        const cand = MOUTH_TYPES[(startMouth + i) % MOUTH_TYPES.length];
        const c = mouthCounts.get(cand) ?? 0;
        if (c < minMouth) {
          minMouth = c;
          chosenMouth = cand;
        }
      }
    }

    usedNames.add(chosenName);
    const finalPairKey = `${chosenBody}:${chosenPalIdx}`;
    pairCounts.set(finalPairKey, (pairCounts.get(finalPairKey) ?? 0) + 1);
    bodyCounts.set(chosenBody, (bodyCounts.get(chosenBody) ?? 0) + 1);
    paletteCounts.set(chosenPalIdx, (paletteCounts.get(chosenPalIdx) ?? 0) + 1);
    eyeCounts.set(chosenEye, (eyeCounts.get(chosenEye) ?? 0) + 1);
    mouthCounts.set(chosenMouth, (mouthCounts.get(chosenMouth) ?? 0) + 1);

    const resolved: WorkerPersona =
      chosenName === base.name &&
      chosenBody === base.bodyType &&
      chosenPalIdx === basePalIdx &&
      chosenEye === base.eyeType &&
      chosenMouth === base.mouthType
        ? base
        : {
            ...base,
            name: chosenName,
            bodyType: chosenBody,
            eyeType: chosenEye,
            mouthType: chosenMouth,
            palette: PALETTES[chosenPalIdx],
          };

    result.set(normalized, resolved);
  }

  return result;
}
