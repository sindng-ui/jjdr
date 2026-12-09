import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { subscribeTicker } from "./useRelativeTimeTick";
import { useUiStore } from "../store/useUiStore";

describe("useRelativeTimeTick shared foreground ticker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUiStore.setState({ mainInBackground: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shares a single interval across multiple subscribers and stops when all unsubscribe", () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

    const l1 = vi.fn();
    const l2 = vi.fn();
    const u1 = subscribeTicker(60_000, l1);
    const u2 = subscribeTicker(60_000, l2);

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).toHaveBeenCalledTimes(1);

    u1();
    expect(clearIntervalSpy).not.toHaveBeenCalled();

    u2();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });

  it("pauses ticking when mainInBackground is true and emits immediately on foreground resume", () => {
    const listener = vi.fn();
    const unsub = subscribeTicker(60_000, listener);

    useUiStore.setState({ mainInBackground: true });
    vi.advanceTimersByTime(120_000);
    expect(listener).not.toHaveBeenCalled();

    useUiStore.setState({ mainInBackground: false });
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
  });
});
