import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createXtermRevealGate } from "./xtermRevealGate";

describe("createXtermRevealGate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(overrides?: Partial<Parameters<typeof createXtermRevealGate>[0]>) {
    const events: string[] = [];
    let rafSeq = 0;
    const gate = createXtermRevealGate({
      settleMs: 60,
      maxWaitMs: 260,
      emptyMs: 140,
      scheduleRaf: (cb) => {
        rafSeq += 1;
        setTimeout(cb, 16);
        return rafSeq;
      },
      cancelRaf: () => {},
      onHide: () => events.push("hide"),
      onBeforeReveal: () => events.push("beforeReveal"),
      onShow: () => events.push("show"),
      ...overrides,
    });
    return { gate, events };
  }

  it("keeps screen hidden across multiple replay chunks until parsing settles", () => {
    const { gate, events } = setup();
    gate.beginSwitch(1);
    expect(events).toEqual(["hide"]);

    // First chunk arrives and finishes parsing
    gate.onBytesQueued(1);
    gate.onWriteParsed(1, false);
    vi.advanceTimersByTime(40);
    expect(events).toEqual(["hide"]);

    // Second chunk arrives before settleMs expires -> resets settle timer
    gate.onBytesQueued(1);
    gate.onWriteParsed(1, false);
    vi.advanceTimersByTime(50);
    expect(events).toEqual(["hide"]);

    // 60ms settle completes + 1 rAF (16ms) reveals atomically
    vi.advanceTimersByTime(10);
    expect(events).toEqual(["hide", "beforeReveal"]);
    vi.advanceTimersByTime(16);
    expect(events).toEqual(["hide", "beforeReveal", "show"]);
  });

  it("caps reveal latency for continuously streaming sessions once current write parses", () => {
    const { gate, events } = setup();
    gate.beginSwitch(2);
    gate.onBytesQueued(2);

    // Keep queueing every 40ms past maxWaitMs (260ms)
    for (let t = 0; t < 240; t += 40) {
      gate.onWriteParsed(2, true);
      vi.advanceTimersByTime(40);
    }
    expect(events).toEqual(["hide"]);

    // Cap fires at 260ms; reveal triggers immediately when pending writes drain
    vi.advanceTimersByTime(30);
    gate.onWriteParsed(2, false);
    expect(events).toEqual(["hide", "beforeReveal"]);
    vi.advanceTimersByTime(16);
    expect(events).toEqual(["hide", "beforeReveal", "show"]);
  });

  it("ignores stale generations and reveals empty terminals after emptyMs", () => {
    const { gate, events } = setup();
    gate.beginSwitch(1);
    gate.beginSwitch(2);

    // Stale generation 1 events must be ignored
    gate.onBytesQueued(1);
    gate.onWriteParsed(1, false);
    gate.onAttachResolved(2, false);

    vi.advanceTimersByTime(139);
    expect(events).toEqual(["hide", "hide"]);
    vi.advanceTimersByTime(1 + 16);
    expect(events).toEqual(["hide", "hide", "beforeReveal", "show"]);
  });
});
