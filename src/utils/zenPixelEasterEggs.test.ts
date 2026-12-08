import { describe, expect, it } from "vitest";
import {
  MAX_PIXEL_EASTER_EGGS,
  spawnPixelEasterEgg,
  type PixelEasterEgg,
} from "./zenPixelEasterEggs";

describe("zenPixelEasterEggs", () => {
  it("spawns monster_emote when clicking near an active working monster slot", () => {
    const list: PixelEasterEgg[] = [];
    const egg = spawnPixelEasterEgg(list, "rainy_cafe", "night", 36, 140, 10, [
      { x: 34, y: 138 },
    ]);
    expect(egg.kind).toBe("monster_emote");
    expect(list).toHaveLength(1);
  });

  it("spawns scene-appropriate easter eggs for rainy_cafe", () => {
    const list: PixelEasterEgg[] = [];
    const rain = spawnPixelEasterEgg(list, "rainy_cafe", "night", 80, 60, 1);
    const heart = spawnPixelEasterEgg(list, "rainy_cafe", "night", 150, 140, 2);

    expect(rain.kind).toBe("rain_splash");
    expect(heart.kind).toBe("coffee_heart");
  });

  it("never spawns shooting_star in daytime outdoor scenes, only in night sky", () => {
    const list: PixelEasterEgg[] = [];
    const beachDay = spawnPixelEasterEgg(list, "resort_beach", "day", 80, 30, 1);
    const alpineDay = spawnPixelEasterEgg(list, "alpine_chalet", "golden", 80, 30, 2);
    const beachNight = spawnPixelEasterEgg(list, "resort_beach", "night", 80, 30, 3);
    const alpineNight = spawnPixelEasterEgg(list, "alpine_chalet", "night", 80, 30, 4);

    expect(beachDay.kind).toBe("seagull");
    expect(alpineDay.kind).toBe("snow_sparkle");
    expect(beachNight.kind).toBe("shooting_star");
    expect(alpineNight.kind).toBe("shooting_star");
  });

  it("enforces bounded ring buffer size of MAX_PIXEL_EASTER_EGGS", () => {
    const list: PixelEasterEgg[] = [];
    for (let i = 0; i < MAX_PIXEL_EASTER_EGGS + 5; i++) {
      spawnPixelEasterEgg(list, "resort_beach", "day", 50 + i, 90, i);
    }
    expect(list).toHaveLength(MAX_PIXEL_EASTER_EGGS);
  });
});
