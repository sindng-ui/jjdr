import { describe, expect, it } from "vitest";
import {
  CHILL_AUDIO_ASSETS,
  ChillSoundscapeEngine,
  computeCoastalTrainMotion,
  computeGlacierExpressMotion,
  computeSeagullVisitEnvelope,
  WINTER_CELESTA_MELODY,
} from "./zenChillAudio";

describe("zenChillAudio real-audio & winter celesta motion-sync", () => {
  it("exposes all 5 local streaming sound assets and winter celesta melody", () => {
    expect(CHILL_AUDIO_ASSETS.waves).toContain("waves.mp3");
    expect(CHILL_AUDIO_ASSETS.seagulls).toContain("seagulls.mp3");
    expect(CHILL_AUDIO_ASSETS.train).toContain("train.ogg");
    expect(CHILL_AUDIO_ASSETS.stream).toContain("stream.ogg");
    expect(CHILL_AUDIO_ASSETS.snowWalk).toContain("walk-in-snow.mp3");
    expect(WINTER_CELESTA_MELODY.length).toBe(16);
  });

  it("gates seagull visits sparsely with smooth fade-in and fade-out", () => {
    expect(computeSeagullVisitEnvelope(1.0, 20)).toBe(0);
    expect(computeSeagullVisitEnvelope(4.5, 20)).toBeCloseTo(0.5, 2);
    expect(computeSeagullVisitEnvelope(6.0, 20)).toBe(1);
    expect(computeSeagullVisitEnvelope(8.1, 20)).toBeCloseTo(0.5, 2);
    expect(computeSeagullVisitEnvelope(12.0, 20)).toBe(0);
  });

  it("pans coastal tram smoothly from left to right and mutes when off-screen", () => {
    const enteringLeft = computeCoastalTrainMotion(4.2);
    const center = computeCoastalTrainMotion(10.3);
    const exitingRight = computeCoastalTrainMotion(16.5);
    const offScreen = computeCoastalTrainMotion(0.2);

    expect(enteringLeft.onScreen).toBe(true);
    expect(enteringLeft.pan).toBeLessThan(0);

    expect(center.onScreen).toBe(true);
    expect(center.proximity).toBeGreaterThan(0.85);
    expect(Math.abs(center.pan)).toBeLessThan(0.2);

    expect(exitingRight.onScreen).toBe(true);
    expect(exitingRight.pan).toBeGreaterThan(0);

    expect(offScreen.onScreen).toBe(false);
    expect(offScreen.proximity).toBe(0);
  });

  it("computes Glacier Express viaduct stereo pan and proximity", () => {
    const entering = computeGlacierExpressMotion(2.5);
    const midViaduct = computeGlacierExpressMotion(10.3);
    expect(entering.onScreen).toBe(true);
    expect(entering.pan).toBeLessThan(0);
    expect(midViaduct.proximity).toBeGreaterThan(0.9);
  });

  it("stays silent on custom_photo and fails safely in headless environments", () => {
    const engine = new ChillSoundscapeEngine();
    expect(() =>
      engine.syncFrame(5, {
        scene: "custom_photo",
        mood: "sunset",
        motion: true,
        snow: false,
        volume: 50,
        photoAmbient: "ocean",
      })
    ).not.toThrow();
    expect(engine.isRunning()).toBe(false);

    expect(() =>
      engine.syncFrame(5, {
        scene: "resort_beach",
        mood: "sunset",
        motion: true,
        snow: false,
        volume: 50,
        photoAmbient: "ocean",
      })
    ).not.toThrow();
    expect(() =>
      engine.syncFrame(10.3, {
        scene: "glacier_express",
        mood: "sunset",
        motion: true,
        snow: false,
        volume: 60,
        photoAmbient: "ocean",
      })
    ).not.toThrow();
    expect(() => engine.stop()).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();
  });

  it("does not initialize audio profiles or start decoders while paused in background", () => {
    const engine = new ChillSoundscapeEngine();
    engine.setPaused(true);
    engine.syncFrame(5, {
      scene: "resort_beach",
      mood: "sunset",
      motion: true,
      snow: false,
      volume: 60,
      photoAmbient: "ocean",
    });
    expect(engine.isRunning()).toBe(false);
    engine.dispose();
  });
});
