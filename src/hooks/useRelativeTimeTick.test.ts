import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "../store/useUiStore";
import { subscribeTicker, useRelativeTimeTick } from "./useRelativeTimeTick";

function Probe({ enabled }: { enabled: boolean }) {
  const tick = useRelativeTimeTick(enabled, 60_000);
  return React.createElement("span", null, String(tick));
}

describe("useRelativeTimeTick", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUiStore.setState({ mainInBackground: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    useUiStore.setState({ mainInBackground: false });
  });

  it("returns constant 0 and schedules zero timers when disabled", () => {
    const html = renderToStaticMarkup(React.createElement(Probe, { enabled: false }));
    expect(html).toBe("<span>0</span>");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ticks while foreground, pauses immediately on background, and emits fresh tick on resume", () => {
    const listener = vi.fn();
    const unsub = subscribeTicker(1_000, listener);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(2_500);
    expect(listener).toHaveBeenCalledTimes(2);

    // Entering background stops interval immediately
    useUiStore.setState({ mainInBackground: true });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(listener).toHaveBeenCalledTimes(2);

    // Returning to foreground emits one immediate tick and restarts interval
    useUiStore.setState({ mainInBackground: false });
    expect(listener).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(1_000);
    expect(listener).toHaveBeenCalledTimes(4);

    unsub();
    expect(vi.getTimerCount()).toBe(0);
  });
});
