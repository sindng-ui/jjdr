import React, { useEffect, useState } from "react";
import {
  DownloadCloud,
  Eye,
  FlaskConical,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { getAppVersion } from "../../services/tauriBridge";
import {
  clearSkippedUpdateVersion,
  runManualUpdateCheck,
  runStableRollbackCheck,
  setUpdateChannelPreference,
} from "../../hooks/useUpdateChecker";
import {
  buildMockUpdateResult,
  isPrereleaseVersion,
  normalizeUpdateChannel,
} from "../../utils/updatePolicy";
import type { UpdateChannel } from "../../types/domain";

interface UpdateSettingsSectionProps {
  showTopDivider?: boolean;
}

export const UpdateSettingsSection = React.memo(function UpdateSettingsSection({
  showTopDivider = false,
}: UpdateSettingsSectionProps) {
  const skippedVersion = useAppStore((s) => s.settings.skipped_update_version);
  const updateChannel = normalizeUpdateChannel(
    useAppStore((s) => s.settings.update_channel)
  );
  const cachedAppVersion = useUiStore((s) => s.appVersion);
  const setAppVersionInStore = useUiStore((s) => s.setAppVersion);
  const openUpdateModal = useUiStore((s) => s.openUpdateModal);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  const [fallbackVersion, setFallbackVersion] = useState<string>("0.4.5");
  const [checking, setChecking] = useState(false);
  const [switchingChannel, setSwitchingChannel] = useState(false);
  const [checkingRollback, setCheckingRollback] = useState(false);

  const appVersion = cachedAppVersion || fallbackVersion;
  const runningBeta = isPrereleaseVersion(appVersion);

  useEffect(() => {
    if (cachedAppVersion) return;
    let active = true;
    void getAppVersion()
      .then((v) => {
        if (active && v) {
          setFallbackVersion(v);
          setAppVersionInStore(v);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cachedAppVersion, setAppVersionInStore]);

  const busy = checking || switchingChannel || checkingRollback;

  const handleCheckNow = async () => {
    if (busy) return;
    setChecking(true);
    try {
      const res = await runManualUpdateCheck(updateChannel);
      if (res?.has_update) {
        setSettingsOpen(false);
      }
    } finally {
      setChecking(false);
    }
  };

  const handleSelectChannel = async (next: UpdateChannel) => {
    if (busy || next === updateChannel) return;
    setSwitchingChannel(true);
    try {
      const res = await setUpdateChannelPreference(next);
      if (res?.has_update) {
        setSettingsOpen(false);
      }
    } finally {
      setSwitchingChannel(false);
    }
  };

  const handleRollbackToStable = async () => {
    if (busy) return;
    setCheckingRollback(true);
    try {
      const res = await runStableRollbackCheck();
      if (res?.has_update) {
        setSettingsOpen(false);
      }
    } finally {
      setCheckingRollback(false);
    }
  };

  const handlePreviewMock = (prerelease = false) => {
    setSettingsOpen(false);
    openUpdateModal(buildMockUpdateResult(appVersion, { prerelease }));
  };

  return (
    <div
      id="settings-updates"
      className={showTopDivider ? "pt-4 space-y-3" : "space-y-3"}
      style={
        showTopDivider ? { borderTop: "1px solid var(--divider)" } : undefined
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <DownloadCloud
            className="w-3.5 h-3.5"
            style={{ color: "var(--accent)" }}
          />
          <span
            className="font-bold text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            앱 업데이트 (GitHub Releases)
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {runningBeta && (
            <span
              className="text-[10px] font-mono-code font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full"
              style={{
                background: "var(--action-soft)",
                color: "var(--action-fg)",
              }}
            >
              BETA
            </span>
          )}
          <span
            className="text-[11px] font-mono-code px-2 py-0.5 rounded-full"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-muted)",
            }}
          >
            현재 v{appVersion}
          </span>
        </div>
      </div>

      {/* Update Channel Selector */}
      <div
        className="rounded-xl p-2.5 flex items-center justify-between gap-2 flex-wrap"
        style={{
          background: "var(--input-bg)",
          border: "1px solid var(--input-border)",
        }}
      >
        <div className="min-w-0 space-y-0.5">
          <div
            className="text-[11.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            업데이트 채널
          </div>
          <p className="text-[10.5px]" style={{ color: "var(--text-muted)" }}>
            {updateChannel === "beta"
              ? "베타 프리릴리즈를 먼저 받으며, 정식 버전 출시 시 자동 전환됩니다."
              : "검증된 정식 릴리즈만 받습니다. (기본값)"}
          </p>
        </div>

        <div
          className="inline-flex items-center rounded-full p-0.5 shrink-0"
          style={{
            background: "var(--pill-bg)",
            border: "1px solid var(--divider)",
          }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSelectChannel("stable")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
              updateChannel === "stable" ? "jjdr-pill-active" : ""
            }`}
            style={
              updateChannel === "stable"
                ? undefined
                : { color: "var(--text-muted)" }
            }
          >
            <ShieldCheck className="w-3 h-3" />
            <span>Stable (정식)</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSelectChannel("beta")}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-50 ${
              updateChannel === "beta" ? "jjdr-pill-active" : ""
            }`}
            style={
              updateChannel === "beta"
                ? undefined
                : { color: "var(--text-muted)" }
            }
          >
            <FlaskConical className="w-3 h-3" />
            <span>Beta (베타)</span>
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
          {skippedVersion
            ? `건너뛴 버전: v${skippedVersion} (더 높은 버전 출시 시 자동 알림)`
            : "앱 실행 시 선택한 채널의 최신 GitHub 릴리즈를 자동으로 확인합니다."}
        </p>

        <div className="flex items-center gap-1.5 flex-wrap">
          {runningBeta && (
            <button
              type="button"
              onClick={() => void handleRollbackToStable()}
              disabled={busy}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
              style={{ color: "var(--ready-fg)" }}
              title="베타 빌드에서 최신 정식 버전으로 안전하게 되돌립니다"
            >
              {checkingRollback ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <History className="w-3 h-3" />
              )}
              <span>
                {checkingRollback ? "조회 중..." : "최신 정식 버전으로 복귀"}
              </span>
            </button>
          )}
          {skippedVersion && (
            <button
              type="button"
              onClick={() => void clearSkippedUpdateVersion()}
              disabled={busy}
              className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50"
              style={{ color: "var(--text-secondary)" }}
            >
              <RotateCcw className="w-3 h-3" />
              <span>Skip 해제</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCheckNow()}
            disabled={busy}
            className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
            style={{ color: "var(--accent)" }}
          >
            {checking || switchingChannel ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <DownloadCloud className="w-3 h-3" />
            )}
            <span>{checking ? "확인 중..." : "지금 업데이트 확인"}</span>
          </button>
          {import.meta.env.DEV && (
            <>
              <button
                type="button"
                onClick={() => handlePreviewMock(false)}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                style={{ color: "var(--text-muted)" }}
                title="DEV 모드 전용: 정식 업데이트 팝업 미리보기"
              >
                <Eye className="w-3 h-3" />
                <span>Mock</span>
              </button>
              <button
                type="button"
                onClick={() => handlePreviewMock(true)}
                className="jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer"
                style={{ color: "var(--action-fg)" }}
                title="DEV 모드 전용: 베타 업데이트 팝업 미리보기"
              >
                <FlaskConical className="w-3 h-3" />
                <span>Beta Mock</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
});
