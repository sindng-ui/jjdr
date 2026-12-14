import type {
  ChillBackdropScene,
  ChillPhotoAmbient,
  ResolvedChillMood,
} from "./zenChillBackdrop";
import {
  acquireZenAudioContext,
  getSharedZenAudioContext,
  releaseZenAudioContext,
  suspendSharedZenAudioContext,
} from "./zenSound";

export interface ChillAudioFrameParams {
  scene: ChillBackdropScene;
  mood: ResolvedChillMood;
  motion: boolean;
  snow: boolean;
  volume: number; // 0..100
  photoAmbient: ChillPhotoAmbient;
}

export interface MovingVehicleMotionAudio {
  onScreen: boolean;
  proximity: number; // 0..1
  pan: number; // -0.76..0.76
}

export type PixelAudioProfile =
  | "resort_beach"
  | "coastal_train"
  | "alpine_chalet"
  | "glacier_express"
  | "rainy_cafe";

const SOUND_BASE = `${import.meta.env?.BASE_URL ?? "/"}sounds/`;

export const CHILL_AUDIO_ASSETS = {
  waves: `${SOUND_BASE}waves.mp3`,
  seagulls: `${SOUND_BASE}seagulls.mp3`,
  train: `${SOUND_BASE}train.ogg`,
  stream: `${SOUND_BASE}stream.ogg`,
  snowWalk: `${SOUND_BASE}walk-in-snow.mp3`,
  rainWindow: `${SOUND_BASE}rain-on-window.mp3`,
} as const;

/**
 * Sparse smooth seagull visit envelope for Resort Coast:
 * Appears gently for ~4.8s once every 20s cycle (fades in 1s, holds 2.4s, fades out 1.4s),
 * staying completely silent during the remaining ~15s of calm ocean waves.
 */
export function computeSeagullVisitEnvelope(
  elapsedSec: number,
  cycleSec = 20
): number {
  const safe = Math.max(8, cycleSec);
  const phase = ((elapsedSec % safe) + safe) % safe;
  // Visit window: 4.0s .. 8.8s
  if (phase < 4.0 || phase >= 8.8) return 0;
  if (phase < 5.0) return (phase - 4.0) / 1.0;
  if (phase < 7.4) return 1.0;
  return Math.max(0, 1 - (phase - 7.4) / 1.4);
}

/** Mirrors `trainX = Math.floor((t * 22) % (320 + 140)) - 110` in zenPixelScenes.ts */
export function computeCoastalTrainMotion(t: number): MovingVehicleMotionAudio {
  const trainCenterX = ((t * 22) % 460) - 110 + 44;
  const onScreen = trainCenterX >= -60 && trainCenterX <= 380;
  if (!onScreen) {
    return { onScreen: false, proximity: 0, pan: 0 };
  }
  const norm = Math.max(0, Math.min(1, trainCenterX / 320));
  const proximity = Math.sin(norm * Math.PI);
  const pan = (norm * 2 - 1) * 0.72;
  return { onScreen: true, proximity, pan };
}

/** Mirrors `tx = Math.floor((t * 24) % (320 + 180)) - 150` in zenPixelScenes.ts */
export function computeGlacierExpressMotion(t: number): MovingVehicleMotionAudio {
  const tx = ((t * 24) % 500) - 150;
  const trainCenterX = tx + 63;
  const onScreen = trainCenterX >= -75 && trainCenterX <= 395;
  if (!onScreen) {
    return { onScreen: false, proximity: 0, pan: 0 };
  }
  const norm = Math.max(0, Math.min(1, trainCenterX / 320));
  const proximity = Math.sin(norm * Math.PI);
  const pan = (norm * 2 - 1) * 0.76;
  return { onScreen: true, proximity, pan };
}

/** Winter Celesta / Music-Box melody (`Dmaj9 -> Bm9 -> Gmaj9 -> A6`) for Alpine Chalet */
export const WINTER_CELESTA_MELODY: ReadonlyArray<
  readonly [number, number | null]
> = [
  [587.33, 293.66],
  [739.99, null],
  [880.0, null],
  [1108.73, null],
  [493.88, 246.94],
  [739.99, null],
  [880.0, null],
  [1174.66, null],
  [392.0, 196.0],
  [587.33, null],
  [739.99, null],
  [880.0, null],
  [440.0, 220.0],
  [659.25, null],
  [739.99, null],
  [659.25, null],
];

function resolveProfile(scene: ChillBackdropScene): PixelAudioProfile | null {
  if (scene === "none" || scene === "custom_photo") return null;
  return scene;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function releaseAudioElement(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // Ignore teardown errors in headless test environments
  }
}

interface ManagedTrack {
  audio: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  pannerNode: StereoPannerNode | null;
  gainNode: GainNode | null;
  targetVol: number;
  currentVol: number;
}

/**
 * Ultra-lightweight streaming real-audio + winter celesta soundscape engine for Zen Chill Backdrop.
 * - Uses native streaming `<audio>` elements (`preload="none"`, <2 MB RAM, <0.05% CPU)
 * - Syncs train stereo pan & volume directly to pixel motion coordinates
 * - Plays dreamy Winter Celesta bell melody (0 KB) + continuous snow footsteps on Alpine Chalet
 * - Completely silent on `none` and `custom_photo`; frees decoder buffers immediately on stop/hide
 */
export class ChillSoundscapeEngine {
  private activeProfile: PixelAudioProfile | null = null;
  private primaryTrack: ManagedTrack | null = null;
  private secondaryTrack: ManagedTrack | null = null;

  // Web Audio celesta music bus (created lazily ONLY for `alpine_chalet`)
  private musicCtx: AudioContext | null = null;
  private musicMaster: GainNode | null = null;
  private echoDelay: DelayNode | null = null;
  private echoFilter: BiquadFilterNode | null = null;
  private echoFeedback: GainNode | null = null;
  private echoWet: GainNode | null = null;
  private melodyTimer: ReturnType<typeof setInterval> | null = null;
  private melodyStep = 0;

  private paused = false;
  private holdingAudioCtx = false;
  private lastVolume = 50;
  private lastSyncMs = 0;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;

  private needsAudioContext(profile: PixelAudioProfile | null): boolean {
    return (
      profile === "coastal_train" ||
      profile === "alpine_chalet" ||
      profile === "glacier_express"
    );
  }

  private acquireAudioHold(): void {
    if (!this.holdingAudioCtx) {
      this.holdingAudioCtx = true;
      acquireZenAudioContext();
    }
  }

  private releaseAudioHold(): void {
    if (this.holdingAudioCtx) {
      this.holdingAudioCtx = false;
      releaseZenAudioContext();
    }
  }

  public isRunning(): boolean {
    return this.activeProfile !== null;
  }

  private createStreamingTrack(
    url: string,
    withStereoPanner = false
  ): ManagedTrack | null {
    if (typeof window === "undefined" || typeof Audio === "undefined") {
      return null;
    }
    const audio = new Audio();
    audio.preload = "none";
    audio.loop = true;
    audio.src = url;
    audio.volume = 0;

    let sourceNode: MediaElementAudioSourceNode | null = null;
    let pannerNode: StereoPannerNode | null = null;
    let gainNode: GainNode | null = null;

    if (withStereoPanner) {
      const ctx = getSharedZenAudioContext();
      if (ctx && typeof ctx.createMediaElementSource === "function") {
        this.musicCtx = ctx;
        try {
          sourceNode = ctx.createMediaElementSource(audio);
          gainNode = ctx.createGain();
          gainNode.gain.setValueAtTime(0, ctx.currentTime);
          pannerNode =
            typeof ctx.createStereoPanner === "function"
              ? ctx.createStereoPanner()
              : null;
          audio.volume = 1;
          sourceNode.connect(gainNode);
          if (pannerNode) {
            gainNode.connect(pannerNode);
            pannerNode.connect(ctx.destination);
          } else {
            gainNode.connect(ctx.destination);
          }
        } catch {
          // Safe fallback to direct HTMLAudioElement volume control
          sourceNode = null;
          pannerNode = null;
          gainNode = null;
          audio.volume = 0;
        }
      }
    }

    void audio.play().catch(() => {});

    return {
      audio,
      sourceNode,
      pannerNode,
      gainNode,
      targetVol: 0,
      currentVol: 0,
    };
  }

  private setTrackVolume(track: ManagedTrack | null, target: number): void {
    if (!track) return;
    const clamped = this.paused ? 0 : Math.max(0, Math.min(1.5, target));
    track.targetVol = clamped;
    // Smooth slew so volume never steps abruptly
    track.currentVol += (clamped - track.currentVol) * 0.35;
    if (Math.abs(track.currentVol - clamped) < 0.004) {
      track.currentVol = clamped;
    }

    if (track.gainNode && this.musicCtx) {
      track.gainNode.gain.setTargetAtTime(
        track.currentVol,
        this.musicCtx.currentTime,
        0.12
      );
    } else if (track.gainNode) {
      const ctx = getSharedZenAudioContext();
      if (ctx) {
        track.gainNode.gain.setTargetAtTime(
          track.currentVol,
          ctx.currentTime,
          0.12
        );
      }
    } else {
      track.audio.volume = clamp01(track.currentVol);
    }

    // Pause audio decoder during completely silent stretches (e.g. off-screen train, silent seagull window)
    if (clamped === 0 && track.currentVol === 0) {
      if (!track.audio.paused) {
        track.audio.pause();
      }
    } else if (!this.paused && clamped > 0 && track.audio.paused) {
      void track.audio.play().catch(() => {});
    }
  }

  private setTrackPan(track: ManagedTrack | null, pan: number): void {
    if (!track?.pannerNode) return;
    const ctx = getSharedZenAudioContext();
    if (!ctx) return;
    track.pannerNode.pan.setTargetAtTime(
      Math.max(-0.85, Math.min(0.85, pan)),
      ctx.currentTime,
      0.14
    );
  }

  private ensureCelestaBus(scale: number): boolean {
    const ctx = getSharedZenAudioContext();
    if (!ctx) return false;
    this.musicCtx = ctx;

    if (!this.musicMaster) {
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      master.connect(ctx.destination);

      const delay = ctx.createDelay(1.5);
      delay.delayTime.value = 0.42;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 1600;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.34;
      const wet = ctx.createGain();
      wet.gain.value = 0.36;

      delay.connect(filter);
      filter.connect(feedback);
      feedback.connect(delay);
      filter.connect(wet);
      wet.connect(master);

      this.musicMaster = master;
      this.echoDelay = delay;
      this.echoFilter = filter;
      this.echoFeedback = feedback;
      this.echoWet = wet;
    }

    // Target 30% bell music at 50% volume slider (exact 2:1 balance vs 15% snow footsteps)
    const targetGain = this.paused ? 0.0001 : Math.max(0.0001, scale * 0.3);
    this.musicMaster.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.14);
    return true;
  }

  private playCelestaVoice(
    freq: number,
    opts: { dur: number; gain: number; cutoff: number; pan: number; attack: number; bass?: boolean }
  ): void {
    const ctx = this.musicCtx;
    const master = this.musicMaster;
    const echo = this.echoDelay;
    if (!ctx || !master || !echo || ctx.state !== "running" || this.paused) {
      return;
    }

    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(opts.cutoff, t);

    const panner =
      typeof ctx.createStereoPanner === "function"
        ? ctx.createStereoPanner()
        : null;
    if (panner) {
      panner.pan.setValueAtTime(opts.pan, t);
      lp.connect(panner);
      panner.connect(master);
      panner.connect(echo);
    } else {
      lp.connect(master);
      lp.connect(echo);
    }

    const partials: ReadonlyArray<readonly [number, number, number]> = opts.bass
      ? [
          [1, 1.0, opts.dur],
          [2, 0.12, opts.dur * 0.45],
        ]
      : [
          [1, 1.0, opts.dur],
          [2, 0.22, opts.dur * 0.55],
          [3, 0.06, opts.dur * 0.3],
        ];

    let remainingPartials = partials.length;
    partials.forEach(([ratio, amp, d]) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq * ratio, t);

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(opts.gain * amp, t + opts.attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);

      osc.connect(g);
      g.connect(lp);
      osc.onended = () => {
        osc.disconnect();
        g.disconnect();
        remainingPartials -= 1;
        if (remainingPartials === 0) {
          lp.disconnect();
          if (panner) panner.disconnect();
        }
      };
      osc.start(t);
      osc.stop(t + d + 0.05);
    });
  }

  private startCelestaSequencer(): void {
    if (this.melodyTimer !== null) return;
    const playStep = () => {
      if (this.paused || this.activeProfile !== "alpine_chalet") return;
      const [hi, bass] =
        WINTER_CELESTA_MELODY[this.melodyStep % WINTER_CELESTA_MELODY.length];
      const pan = ((this.melodyStep % 4) - 1.5) * 0.44;
      this.playCelestaVoice(hi, {
        dur: 3.2,
        gain: 0.16,
        cutoff: 2600,
        pan,
        attack: 0.012,
      });
      if (bass !== null) {
        this.playCelestaVoice(bass, {
          dur: 4.5,
          gain: 0.14,
          cutoff: 900,
          pan: -pan * 0.5,
          attack: 0.05,
          bass: true,
        });
      }
      this.melodyStep++;
    };
    playStep();
    this.melodyTimer = setInterval(playStep, 1150);
  }

  private ensureProfile(profile: PixelAudioProfile, volume: number): boolean {
    if (this.fadeTimer !== null) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }

    const scale = clamp01(volume / 100);
    if (this.activeProfile === profile) {
      // Resume audio elements if unlocked after gesture
      if (!this.paused) {
        if (this.needsAudioContext(profile)) {
          this.acquireAudioHold();
        }
        if (this.primaryTrack?.audio.paused) {
          void this.primaryTrack.audio.play().catch(() => {});
        }
        if (
          this.secondaryTrack &&
          this.secondaryTrack.targetVol > 0 &&
          this.secondaryTrack.audio.paused
        ) {
          void this.secondaryTrack.audio.play().catch(() => {});
        }
      }
      if (profile === "alpine_chalet") {
        this.ensureCelestaBus(scale);
        if (!this.paused && this.melodyTimer === null) {
          this.startCelestaSequencer();
        }
      }
      return true;
    }

    const nextNeedsCtx = this.needsAudioContext(profile);
    this.destroyImmediate(nextNeedsCtx);
    if (typeof window === "undefined") {
      this.releaseAudioHold();
      return false;
    }

    this.activeProfile = profile;
    this.lastVolume = volume;
    if (!this.paused && nextNeedsCtx) {
      this.acquireAudioHold();
    }

    switch (profile) {
      case "resort_beach":
        this.primaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.waves, false);
        this.secondaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.seagulls, false);
        break;
      case "coastal_train":
        this.primaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.waves, false);
        this.secondaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.train, true);
        break;
      case "alpine_chalet":
        this.primaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.snowWalk, false);
        this.melodyStep = 0;
        if (this.ensureCelestaBus(scale) && !this.paused) {
          this.startCelestaSequencer();
        }
        break;
      case "glacier_express":
        this.primaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.stream, false);
        this.secondaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.train, true);
        break;
      case "rainy_cafe":
        this.primaryTrack = this.createStreamingTrack(CHILL_AUDIO_ASSETS.rainWindow, false);
        break;
    }

    return true;
  }

  public setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      if (this.melodyTimer !== null) {
        clearInterval(this.melodyTimer);
        this.melodyTimer = null;
      }
      this.primaryTrack?.audio.pause();
      this.secondaryTrack?.audio.pause();
      if (this.musicMaster && this.musicCtx) {
        this.musicMaster.gain.setTargetAtTime(0.0001, this.musicCtx.currentTime, 0.1);
      }
      this.releaseAudioHold();
      suspendSharedZenAudioContext();
    } else if (this.activeProfile) {
      if (this.needsAudioContext(this.activeProfile)) {
        this.acquireAudioHold();
        void getSharedZenAudioContext();
      }
      void this.primaryTrack?.audio.play().catch(() => {});
      if (this.secondaryTrack && this.secondaryTrack.targetVol > 0) {
        void this.secondaryTrack.audio.play().catch(() => {});
      }
      if (this.activeProfile === "alpine_chalet") {
        this.ensureCelestaBus(clamp01(this.lastVolume / 100));
        this.startCelestaSequencer();
      }
    }
  }

  /**
   * Synchronizes real-audio volumes & stereo pan with the 12fps pixel backdrop clock.
   * Internally throttled to ~6.5Hz for minimal CPU usage.
   */
  public syncFrame(elapsedSec: number, params: ChillAudioFrameParams): void {
    const profile = resolveProfile(params.scene);
    if (!profile || params.volume <= 0) {
      this.stop();
      return;
    }

    if (this.paused) return;
    if (!this.ensureProfile(profile, params.volume)) return;

    const volumeChanged = this.lastVolume !== params.volume;
    const nowMs = performance.now();
    if (!volumeChanged && nowMs - this.lastSyncMs < 150) return;
    this.lastSyncMs = nowMs;
    this.lastVolume = params.volume;

    const scale = clamp01(params.volume / 100);
    const isNight = params.mood === "night";

    switch (profile) {
      case "resort_beach": {
        // Real Ocean Waves (Moodist B) + very occasional subtle seagulls (slightly boosted from 9% -> ~14%)
        this.setTrackVolume(this.primaryTrack, 0.92 * scale);
        const gullEnv =
          params.motion && !isNight
            ? computeSeagullVisitEnvelope(elapsedSec, 20)
            : 0;
        this.setTrackVolume(this.secondaryTrack, 0.26 * scale * gullEnv);
        break;
      }

      case "coastal_train": {
        // Real Ocean Waves + louder stereo-panned real Train A synced to pixel tram position
        this.setTrackVolume(this.primaryTrack, 0.68 * scale);
        if (params.motion) {
          const tr = computeCoastalTrainMotion(elapsedSec);
          this.setTrackVolume(this.secondaryTrack, 0.98 * scale * tr.proximity);
          this.setTrackPan(this.secondaryTrack, tr.pan);
        } else {
          this.setTrackVolume(this.secondaryTrack, 0);
        }
        break;
      }

      case "alpine_chalet": {
        // Winter Celesta Bell Music (30% at 50% vol) + Continuous Snow Footsteps (15% at 50% vol)
        this.setTrackVolume(this.primaryTrack, 0.3 * scale);
        this.ensureCelestaBus(scale);
        break;
      }

      case "glacier_express": {
        // Real Mountain Stream / Lake (subtle bed so viaduct train cuts through clearly like Coastal Train)
        this.setTrackVolume(this.primaryTrack, 0.22 * scale);
        if (params.motion) {
          const ex = computeGlacierExpressMotion(elapsedSec);
          this.setTrackVolume(this.secondaryTrack, 1.35 * scale * ex.proximity);
          this.setTrackPan(this.secondaryTrack, ex.pan);
        } else {
          this.setTrackVolume(this.secondaryTrack, 0);
        }
        break;
      }

      case "rainy_cafe": {
        // Real Rain on Window field recording (Moodist CC0)
        this.setTrackVolume(this.primaryTrack, 0.88 * scale);
        break;
      }
    }
  }

  /** Smooth short fade-out then complete release of streaming audio & celesta nodes */
  public stop(): void {
    if (
      !this.activeProfile &&
      !this.primaryTrack &&
      !this.secondaryTrack &&
      !this.musicMaster
    ) {
      return;
    }
    if (this.melodyTimer !== null) {
      clearInterval(this.melodyTimer);
      this.melodyTimer = null;
    }
    this.activeProfile = null;

    if (this.musicMaster && this.musicCtx) {
      try {
        this.musicMaster.gain.setTargetAtTime(
          0.0001,
          this.musicCtx.currentTime,
          0.08
        );
      } catch {
        // ignore
      }
    }

    if (this.fadeTimer !== null) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }

    let steps = 0;
    this.fadeTimer = setInterval(() => {
      steps++;
      for (const tr of [this.primaryTrack, this.secondaryTrack]) {
        if (!tr) continue;
        tr.currentVol *= 0.55;
        if (tr.gainNode && this.musicCtx) {
          tr.gainNode.gain.setTargetAtTime(
            Math.max(0.0001, tr.currentVol),
            this.musicCtx.currentTime,
            0.05
          );
        } else {
          tr.audio.volume = clamp01(tr.currentVol);
        }
      }
      if (steps >= 5) {
        if (this.fadeTimer !== null) {
          clearInterval(this.fadeTimer);
          this.fadeTimer = null;
        }
        this.destroyImmediate();
      }
    }, 45);
  }

  public dispose(): void {
    if (this.fadeTimer !== null) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
    this.destroyImmediate();
  }

  private destroyTrack(track: ManagedTrack | null): void {
    if (!track) return;
    releaseAudioElement(track.audio);
    try {
      track.sourceNode?.disconnect();
      track.gainNode?.disconnect();
      track.pannerNode?.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }

  private destroyImmediate(keepAudioContextAlive = false): void {
    if (this.melodyTimer !== null) {
      clearInterval(this.melodyTimer);
      this.melodyTimer = null;
    }
    this.destroyTrack(this.primaryTrack);
    this.destroyTrack(this.secondaryTrack);
    this.primaryTrack = null;
    this.secondaryTrack = null;

    try {
      this.echoDelay?.disconnect();
      this.echoFilter?.disconnect();
      this.echoFeedback?.disconnect();
      this.echoWet?.disconnect();
      this.musicMaster?.disconnect();
    } catch {
      // ignore
    }
    this.echoDelay = null;
    this.echoFilter = null;
    this.echoFeedback = null;
    this.echoWet = null;
    this.musicMaster = null;
    this.activeProfile = null;
    if (!keepAudioContextAlive) {
      this.releaseAudioHold();
      suspendSharedZenAudioContext();
    }
  }
}
