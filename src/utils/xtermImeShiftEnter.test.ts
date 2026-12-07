import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createImeShiftEnterCoordinator } from "./xtermImeShiftEnter";

describe("createImeShiftEnterCoordinator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends Shift+Enter synchronously when not composing (English)", () => {
    const coord = createImeShiftEnterCoordinator();
    const sent: number[] = [];

    coord.handleShiftEnter(7, (ch) => sent.push(ch));

    expect(sent).toEqual([7]);
    coord.dispose();
  });

  it("defers Shift+Enter right after compositionend so Hangul syllable arrives first", () => {
    const coord = createImeShiftEnterCoordinator();
    const events: string[] = [];

    coord.onCompositionStart();
    coord.onCompositionEnd();

    // keydown(Shift+Enter) fires before xterm's setTimeout(0) compositionend flush
    coord.handleShiftEnter(3, (ch) => events.push(`shift-enter:${ch}`));
    expect(events).toEqual([]);

    // Next tick: xterm emits finalized Hangul syllable via onData
    const shouldAppend = coord.consumePendingAfterData(3);
    expect(shouldAppend).toBe(true);
    events.push("data:녕");
    if (shouldAppend) {
      events.push("shift-enter:3");
    }

    // Fallback timer must not double-send
    vi.advanceTimersByTime(50);
    expect(events).toEqual(["data:녕", "shift-enter:3"]);
    coord.dispose();
  });

  it("flushes deferred Shift+Enter via fallback timer if no onData arrives (empty composition)", () => {
    const coord = createImeShiftEnterCoordinator({ fallbackDelayMs: 24 });
    const sent: number[] = [];

    coord.onCompositionStart();
    coord.onCompositionEnd();
    coord.handleShiftEnter(5, (ch) => sent.push(ch));
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(23);
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(sent).toEqual([5]);
    coord.dispose();
  });

  it("does not emit Shift+Enter if disposed or channel switched before onData", () => {
    const coord = createImeShiftEnterCoordinator();
    const sent: number[] = [];

    coord.onCompositionStart();
    coord.handleShiftEnter(1, (ch) => sent.push(ch));
    expect(coord.consumePendingAfterData(2)).toBe(false);

    coord.onCompositionStart();
    coord.handleShiftEnter(4, (ch) => sent.push(ch));
    coord.dispose();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([]);
  });
});
