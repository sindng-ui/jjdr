import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BgOverlayPosition,
  LivingPillMode,
  OverlayActionSentEvent,
} from "../types/domain";
import {
  COMPANION_EXIT_WIDTH_PX,
  readSavedCompanionWindowBounds,
  readSavedFullWindowBounds,
  writeSavedCompanionWindowBounds,
  writeSavedFullWindowBounds,
  type SavedWindowBounds,
} from "../utils/companionLayout";
import { isTauriRuntime } from "./tauriBridge";

export interface WindowSizeSnapshot {
  width: number;
  height: number;
}

export type WindowBoundsSnapshot = SavedWindowBounds;

export async function windowSetAlwaysOnTop(pinned: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return pinned;
  return invoke<boolean>("window_set_always_on_top", { pinned });
}

export async function windowGetLogicalSize(): Promise<WindowSizeSnapshot> {
  if (!isTauriRuntime()) {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  return invoke<WindowSizeSnapshot>("window_get_logical_size");
}

export async function windowToggleCompanionSize(
  targetCompanion: boolean,
  savedBounds?: WindowBoundsSnapshot | null
): Promise<WindowBoundsSnapshot> {
  if (!isTauriRuntime()) {
    return {
      x: savedBounds?.x ?? null,
      y: savedBounds?.y ?? null,
      width: targetCompanion ? 1380 : 420,
      height: savedBounds?.height ?? 860,
      maximized: false,
    };
  }
  return invoke<WindowBoundsSnapshot>("window_toggle_companion_size", {
    targetCompanion,
    savedBounds: savedBounds ?? null,
  });
}

let companionToggleInFlight: Promise<WindowBoundsSnapshot> | null = null;

/**
 * Bidirectional Companion Rail <-> Full App switcher:
 * - Serializes rapid toggles via an in-flight guard so double-clicks / shortcut mashing
 *   can never race `window_toggle_companion_size` or corrupt saved bounds.
 * - Restores the target mode's last saved position/size (and maximized state for Full),
 *   or smart-docks/centers on the active monitor if no prior snapshot exists.
 * - Persists the departing mode's live bounds returned by Rust.
 */
export async function toggleCompanionWindowMode(
  targetCompanion: boolean
): Promise<WindowBoundsSnapshot> {
  if (companionToggleInFlight) {
    return companionToggleInFlight;
  }
  const run = (async () => {
    const savedTarget = targetCompanion
      ? readSavedCompanionWindowBounds()
      : readSavedFullWindowBounds();

    const prev = await windowToggleCompanionSize(targetCompanion, savedTarget);

    if (targetCompanion) {
      if (prev.maximized || (prev.width >= 960 && prev.height >= 620)) {
        writeSavedFullWindowBounds(prev);
      }
    } else if (prev.width <= COMPANION_EXIT_WIDTH_PX && prev.height >= 400) {
      writeSavedCompanionWindowBounds(prev);
    }

    return prev;
  })();
  companionToggleInFlight = run;
  try {
    return await run;
  } finally {
    if (companionToggleInFlight === run) {
      companionToggleInFlight = null;
    }
  }
}

export async function resizeOverlayWindow(
  mode: LivingPillMode,
  position: BgOverlayPosition
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("resize_overlay_window", { mode, position });
}

export async function setOverlayInteractiveFocus(
  interactive: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("set_overlay_interactive_focus", { interactive });
}

export async function overlayQuickReply(
  address: string,
  text?: string | null,
  keys?: string[] | null
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("overlay_quick_reply", {
    address,
    text: text ?? null,
    keys: keys ?? null,
  });
}

export async function dismissLivingPillSession(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("dismiss_living_pill_session");
}

export async function listenOverlayActionSent(
  handler: (event: OverlayActionSentEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<OverlayActionSentEvent>("jjdr:overlay-action-sent", (e) =>
    handler(e.payload)
  );
}

export async function listenLivingPillHidden(
  handler: () => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen("jjdr:living-pill-hidden", () => handler());
}
