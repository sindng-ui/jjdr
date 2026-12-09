import { describe, expect, it } from "vitest";
import { formatCompactElapsed, formatElapsed } from "./format";

describe("format elapsed helpers", () => {
  it("clamps negative durations to 0s", () => {
    expect(formatElapsed(-5_000)).toBe("0s");
    expect(formatCompactElapsed(-5_000)).toBe("0s");
    expect(formatCompactElapsed(0)).toBe("0s");
  });

  it("formats compact single-unit labels across seconds, minutes, hours, and days", () => {
    expect(formatCompactElapsed(42_000)).toBe("42s");
    expect(formatCompactElapsed(7 * 60_000)).toBe("7m");
    expect(formatCompactElapsed(59 * 60_000 + 59_000)).toBe("59m");
    expect(formatCompactElapsed(3 * 3600_000 + 25 * 60_000)).toBe("3h");
    expect(formatCompactElapsed(24 * 3600_000)).toBe("1d");
    expect(formatCompactElapsed(50 * 3600_000)).toBe("2d");
  });
});
