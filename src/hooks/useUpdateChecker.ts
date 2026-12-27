import { useEffect, useRef } from "react";
import {
  checkForUpdate,
  checkStableRollback,
  getAppVersion,
  isTauriRuntime,
  saveSettings,
} from "../services/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  normalizeUpdateChannel,
  normalizeVersion,
  shouldShowUpdatePopup,
} from "../utils/updatePolicy";
import type { UpdateChannel, UpdateCheckResult } from "../types/domain";

const STARTUP_CHECK_DELAY_MS = 2500;
let updateCheckSeq = 0;

export async function runManualUpdateCheck(
  channelOverride?: UpdateChannel
): Promise<UpdateCheckResult | null> {
  const ui = useUiStore.getState();
  if (!isTauriRuntime()) {
    ui.showToast("데스크톱 앱(Tauri) 환경에서만 업데이트를 확인할 수 있습니다.", "info");
    return null;
  }

  const channel =
    channelOverride ??
    normalizeUpdateChannel(useAppStore.getState().settings.update_channel);
  const seq = ++updateCheckSeq;

  try {
    const result = await checkForUpdate(channel);
    if (seq !== updateCheckSeq) return null;
    ui.setUpdateInfo(result);
    if (shouldShowUpdatePopup(result, null, true)) {
      ui.setUpdateModalOpen(true);
    } else {
      const channelSuffix = channel === "beta" ? " · Beta 채널" : "";
      ui.showToast(
        `최신 버전을 사용 중입니다 (v${result.current_version}${channelSuffix})`,
        "success"
      );
    }
    return result;
  } catch (err) {
    if (seq !== updateCheckSeq) return null;
    ui.showToast(`업데이트 확인 실패: ${String(err)}`, "error");
    return null;
  }
}

export async function setUpdateChannelPreference(
  nextChannel: UpdateChannel
): Promise<UpdateCheckResult | null> {
  const normalized = normalizeUpdateChannel(nextChannel);
  const current = useAppStore.getState().settings;
  const next = {
    ...current,
    update_channel: normalized,
    skipped_update_version: null,
  };
  useAppStore.getState().setSettings(next);
  await saveSettings(next).catch(() => {});

  const ui = useUiStore.getState();
  const label = normalized === "beta" ? "Beta" : "Stable";
  if (!isTauriRuntime()) {
    ui.showToast(`업데이트 채널을 ${label}로 변경했습니다.`, "info");
    return null;
  }

  const seq = ++updateCheckSeq;
  try {
    const result = await checkForUpdate(normalized);
    if (seq !== updateCheckSeq) return null;
    ui.setUpdateInfo(result);
    if (shouldShowUpdatePopup(result, null, true)) {
      ui.setUpdateModalOpen(true);
    } else {
      ui.showToast(
        `${label} 채널로 변경했습니다 (현재 최신 v${result.current_version})`,
        "success"
      );
    }
    return result;
  } catch (err) {
    if (seq !== updateCheckSeq) return null;
    ui.showToast(
      `${label} 채널로 저장했으나 업데이트 확인에 실패했습니다: ${String(err)}`,
      "error"
    );
    return null;
  }
}

export async function persistStableChannelOnRollback(): Promise<void> {
  const current = useAppStore.getState().settings;
  if (normalizeUpdateChannel(current.update_channel) === "stable") return;
  const next = {
    ...current,
    update_channel: "stable" as const,
    skipped_update_version: null,
  };
  useAppStore.getState().setSettings(next);
  await saveSettings(next).catch(() => {});
}

export async function runStableRollbackCheck(): Promise<UpdateCheckResult | null> {
  const ui = useUiStore.getState();
  if (!isTauriRuntime()) {
    ui.showToast("데스크톱 앱(Tauri) 환경에서만 정식 버전 복귀를 실행할 수 있습니다.", "info");
    return null;
  }

  const seq = ++updateCheckSeq;
  try {
    const result = await checkStableRollback();
    if (seq !== updateCheckSeq) return null;
    if (result.has_update) {
      ui.setUpdateInfo(result);
      ui.setUpdateModalOpen(true);
    } else {
      ui.showToast(
        "현재 이미 정식 버전이거나 복귀 가능한 정식 릴리즈가 없습니다.",
        "info"
      );
    }
    return result;
  } catch (err) {
    if (seq !== updateCheckSeq) return null;
    ui.showToast(`정식 버전 조회 실패: ${String(err)}`, "error");
    return null;
  }
}

export async function skipUpdateVersion(version: string): Promise<void> {
  const norm = normalizeVersion(version);
  if (!norm) return;
  const current = useAppStore.getState().settings;
  const next = { ...current, skipped_update_version: norm };
  useAppStore.getState().setSettings(next);
  await saveSettings(next).catch(() => {});
  useUiStore.getState().setUpdateModalOpen(false);
  useUiStore
    .getState()
    .showToast(`v${norm} 업데이트를 건너뛰었습니다.`, "info");
}

export async function clearSkippedUpdateVersion(): Promise<void> {
  const current = useAppStore.getState().settings;
  if (!current.skipped_update_version) return;
  const next = { ...current, skipped_update_version: null };
  useAppStore.getState().setSettings(next);
  await saveSettings(next).catch(() => {});
  useUiStore
    .getState()
    .showToast("건너뛴 업데이트 버전 기록을 초기화했습니다.", "info");
}

/**
 * Fetches current app version once for global header/settings badges and performs a single
 * non-blocking GitHub Release check shortly after initial hydration and startup routing complete.
 */
export function useUpdateChecker() {
  const checkedRef = useRef(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    void getAppVersion()
      .then((ver) => {
        if (!cancelled && ver) {
          useUiStore.getState().setAppVersion(ver);
        }
      })
      .catch(() => {});

    let unsubApp: (() => void) | null = null;
    let unsubUi: (() => void) | null = null;

    const detachSubs = () => {
      unsubApp?.();
      unsubApp = null;
      unsubUi?.();
      unsubUi = null;
    };

    const maybeRun = () => {
      if (
        checkedRef.current ||
        !useAppStore.getState().hydrated ||
        !useUiStore.getState().startupReady
      ) {
        return;
      }
      checkedRef.current = true;
      detachSubs();
      timer = setTimeout(() => {
        timer = null;
        const channel = normalizeUpdateChannel(
          useAppStore.getState().settings.update_channel
        );
        const seq = ++updateCheckSeq;
        void checkForUpdate(channel)
          .then((result) => {
            if (cancelled || seq !== updateCheckSeq) return;
            const ui = useUiStore.getState();
            ui.setUpdateInfo(result);
            const skipped = useAppStore.getState().settings.skipped_update_version;
            if (shouldShowUpdatePopup(result, skipped, false)) {
              ui.setUpdateModalOpen(true);
            }
          })
          .catch((err) => {
            // Stay completely silent on offline / rate-limit errors during startup
            console.debug("[jjdr:updater] Startup check skipped:", err);
          });
      }, STARTUP_CHECK_DELAY_MS);
    };

    maybeRun();
    if (!checkedRef.current) {
      unsubApp = useAppStore.subscribe(maybeRun);
      unsubUi = useUiStore.subscribe(maybeRun);
    }

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      detachSubs();
    };
  }, []);
}
