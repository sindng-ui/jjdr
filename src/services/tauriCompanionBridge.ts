import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BgOverlayPosition,
  LivingPillMode,
  OverlayActionSentEvent,
} from "../types/domain";
import { isTauriRuntime } from "./tauriBridge";

export interface WindowSizeSnapshot {
  width: number;
  height: number;
}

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
  savedFullWidth?: number | null,
  savedFullHeight?: number | null
): Promise<WindowSizeSnapshot> {
  if (!isTauriRuntime()) {
    return {
      width: targetCompanion ? 420 : savedFullWidth ?? 1380,
      height: savedFullHeight ?? 860,
    };
  }
  return invoke<WindowSizeSnapshot>("window_toggle_companion_size", {
    targetCompanion,
    savedFullWidth: savedFullWidth ?? null,
    savedFullHeight: savedFullHeight ?? null,
  });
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
