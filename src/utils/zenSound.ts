const SFX_STORAGE_KEY = "jjdr.zen_sfx_enabled";
const AUDIO_IDLE_SUSPEND_MS = 2500;

let sharedAudioCtx: AudioContext | null = null;
let activeContinuousHolders = 0;
let idleSuspendTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleSuspendTimer(): void {
  if (idleSuspendTimer !== null) {
    clearTimeout(idleSuspendTimer);
    idleSuspendTimer = null;
  }
}

export function acquireZenAudioContext(): void {
  activeContinuousHolders += 1;
  clearIdleSuspendTimer();
}

export function releaseZenAudioContext(): void {
  activeContinuousHolders = Math.max(0, activeContinuousHolders - 1);
  if (activeContinuousHolders === 0) {
    scheduleIdleSuspend();
  }
}

export function suspendSharedZenAudioContext(): void {
  clearIdleSuspendTimer();
  if (
    activeContinuousHolders === 0 &&
    sharedAudioCtx &&
    sharedAudioCtx.state === "running"
  ) {
    void sharedAudioCtx.suspend().catch(() => {});
  }
}

function scheduleIdleSuspend(): void {
  clearIdleSuspendTimer();
  if (activeContinuousHolders > 0 || !sharedAudioCtx) return;
  idleSuspendTimer = setTimeout(() => {
    idleSuspendTimer = null;
    if (
      activeContinuousHolders === 0 &&
      sharedAudioCtx &&
      sharedAudioCtx.state === "running"
    ) {
      void sharedAudioCtx.suspend().catch(() => {});
    }
  }, AUDIO_IDLE_SUSPEND_MS);
}

export function readStoredZenSfxEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(SFX_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function writeStoredZenSfxEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(SFX_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // ignore storage errors
  }
}

export function getSharedZenAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  clearIdleSuspendTimer();
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new AudioCtx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function getLazyAudioContext(): AudioContext | null {
  const ctx = getSharedZenAudioContext();
  if (ctx) scheduleIdleSuspend();
  return ctx;
}

function playTone(
  ctx: AudioContext,
  opts: {
    type: OscillatorType;
    startFreq: number;
    endFreq: number;
    startAt: number;
    duration: number;
    gain: number;
  }
) {
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.startFreq, opts.startAt);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(20, opts.endFreq),
    opts.startAt + opts.duration
  );

  gainNode.gain.setValueAtTime(0.0001, opts.startAt);
  gainNode.gain.linearRampToValueAtTime(opts.gain, opts.startAt + 0.008);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, opts.startAt + opts.duration);

  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.onended = () => {
    osc.disconnect();
    gainNode.disconnect();
  };
  osc.start(opts.startAt);
  osc.stop(opts.startAt + opts.duration + 0.01);
}

/** Tactile heavy stamp thump ("THUNK!") for CLEARED / APPROVED / HIRED! */
export function playZenStampSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "sine",
    startFreq: 165,
    endFreq: 48,
    startAt: t,
    duration: 0.11,
    gain: 0.14,
  });
  playTone(ctx, {
    type: "triangle",
    startFreq: 680,
    endFreq: 210,
    startAt: t,
    duration: 0.045,
    gain: 0.06,
  });
}

/** Crisp arcade mechanical click ("CLACK!") for lever pull / gacha turn / next worker */
export function playZenLeverSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "triangle",
    startFreq: 860,
    endFreq: 380,
    startAt: t,
    duration: 0.036,
    gain: 0.07,
  });
  playTone(ctx, {
    type: "sine",
    startFreq: 1240,
    endFreq: 960,
    startAt: t + 0.042,
    duration: 0.03,
    gain: 0.05,
  });
}

/** Heavy executive wooden/rubber Desk Stamp double-thud + metallic latch click */
export function playZenDeskStampSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "triangle",
    startFreq: 155,
    endFreq: 48,
    startAt: t,
    duration: 0.13,
    gain: 0.24,
  });
  playTone(ctx, {
    type: "sine",
    startFreq: 760,
    endFreq: 340,
    startAt: t + 0.025,
    duration: 0.045,
    gain: 0.09,
  });
  playTone(ctx, {
    type: "sine",
    startFreq: 210,
    endFreq: 92,
    startAt: t + 0.055,
    duration: 0.08,
    gain: 0.07,
  });
}

/** Crisp rotary punch + perforated ticket tear flick for Zen Pebble Slip */
export function playZenTicketStampSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "triangle",
    startFreq: 215,
    endFreq: 54,
    startAt: t,
    duration: 0.11,
    gain: 0.2,
  });
  playTone(ctx, {
    type: "sine",
    startFreq: 940,
    endFreq: 400,
    startAt: t + 0.02,
    duration: 0.045,
    gain: 0.08,
  });
  playTone(ctx, {
    type: "triangle",
    startFreq: 430,
    endFreq: 170,
    startAt: t + 0.31,
    duration: 0.065,
    gain: 0.065,
  });
}

/** Upbeat two-note deploy chime for DISPATCHED! / HIRED! */
export function playZenDeploySfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "sine",
    startFreq: 523.25,
    endFreq: 523.25,
    startAt: t,
    duration: 0.09,
    gain: 0.08,
  });
  playTone(ctx, {
    type: "sine",
    startFreq: 783.99,
    endFreq: 880,
    startAt: t + 0.075,
    duration: 0.14,
    gain: 0.09,
  });
}

/** Calm 3-note chime when reaching Zen All Clear */
export function playZenAllClearSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  const notes = [523.25, 659.25, 783.99];
  notes.forEach((freq, i) => {
    playTone(ctx, {
      type: "sine",
      startFreq: freq,
      endFreq: freq,
      startAt: t + i * 0.08,
      duration: 0.22,
      gain: 0.07,
    });
  });
}

/** Subtle 120ms low-frequency synth glide for Zen Dispatch project switching */
export function playZenWarpSfx(enabled: boolean): void {
  if (!enabled) return;
  const ctx = getLazyAudioContext();
  if (!ctx) return;
  const t = ctx.currentTime;
  playTone(ctx, {
    type: "sine",
    startFreq: 185,
    endFreq: 310,
    startAt: t,
    duration: 0.12,
    gain: 0.042,
  });
  playTone(ctx, {
    type: "triangle",
    startFreq: 410,
    endFreq: 540,
    startAt: t + 0.028,
    duration: 0.075,
    gain: 0.024,
  });
}

/** Formats combo float text for consecutive Zen Inbox clears */
export function formatZenComboLabel(
  combo: number,
  isApproval: boolean
): string {
  if (combo >= 5) return `${combo}x ON FIRE!`;
  if (combo >= 3) return `${combo}x STREAK!`;
  if (combo === 2) return "2x COMBO!";
  return isApproval ? "+1 Approved!" : "+1 Cleared!";
}
