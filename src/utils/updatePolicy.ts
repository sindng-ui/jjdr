import type { UpdateChannel, UpdateCheckResult } from "../types/domain";

export function normalizeVersion(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^[vV]/, "").trim();
}

export function isPrereleaseVersion(raw: string | null | undefined): boolean {
  const norm = normalizeVersion(raw);
  if (!norm) return false;
  const withoutBuild = norm.split("+")[0] ?? "";
  const dashIdx = withoutBuild.indexOf("-");
  return dashIdx > 0 && dashIdx < withoutBuild.length - 1;
}

export function normalizeUpdateChannel(raw: unknown): UpdateChannel {
  return typeof raw === "string" && raw.trim().toLowerCase() === "beta"
    ? "beta"
    : "stable";
}

/**
 * Determine whether the update modal should open for a check result.
 * - Manual checks ignore `skippedVersion` so users can revisit skipped releases.
 * - Automatic startup checks suppress the modal when the exact latest version was skipped.
 */
export function shouldShowUpdatePopup(
  result: UpdateCheckResult | null | undefined,
  skippedVersion: string | null | undefined,
  manual: boolean
): boolean {
  if (!result || !result.has_update) return false;
  if (!manual && result.is_rollback) return false;
  if (manual) return true;
  const skipped = normalizeVersion(skippedVersion);
  const latest = normalizeVersion(result.latest_version);
  if (skipped && latest && skipped === latest) {
    return false;
  }
  return true;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatReleaseDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function resolveReleaseNotesMarkdown(
  notes: string | null | undefined,
  latestVersion: string
): string {
  const trimmed = notes?.trim() ?? "";
  if (trimmed.length > 0) return trimmed;
  const norm = normalizeVersion(latestVersion) || "latest";
  return `### jjdr v${norm}\n\n- 새로운 버전이 릴리즈되었습니다.\n- 자세한 변경 내역은 GitHub Releases 페이지를 확인해 주세요.`;
}

export function buildMockUpdateResult(
  currentVersion = "0.3.0",
  options?: { prerelease?: boolean; rollback?: boolean }
): UpdateCheckResult {
  const isRollback = Boolean(options?.rollback);
  const isPrerelease = !isRollback && Boolean(options?.prerelease);
  const latestVersion = isRollback
    ? "0.9.0"
    : isPrerelease
    ? "9.9.9-beta.1"
    : "9.9.9";
  const assetName = `jjdr_${latestVersion}_x64-setup.exe`;

  return {
    current_version: normalizeVersion(currentVersion) || "0.3.0",
    latest_version: latestVersion,
    has_update: true,
    release_name: isRollback
      ? `jjdr v${latestVersion} (Stable Rollback Preview)`
      : isPrerelease
      ? `jjdr v${latestVersion} (Beta Preview)`
      : `jjdr v${latestVersion} (Preview)`,
    release_notes: isRollback
      ? [
          `## Stable Release v${latestVersion}`,
          "",
          "- 현재 베타 테스트 빌드에서 검증된 최신 정식 버전으로 안전하게 복귀합니다.",
          "- `herdr-core`에서 실행 중인 AI 세션은 그대로 유지됩니다.",
        ].join("\n")
      : isPrerelease
      ? [
          `## What's New in v${latestVersion} (Beta)`,
          "",
          "- **Beta 테스트 프리릴리즈** 미리보기입니다.",
          "- 테스트 완료 후 정식 버전이 출시되면 자동으로 정식 버전으로 전환됩니다.",
          "- 회사 프록시 환경에서도 Rate Limit 없이 `beta.json` CDN 피드로 동작합니다.",
        ].join("\n")
      : [
          "## What's New",
          "",
          "- **GitHub Releases 자동 업데이트 팝업** 추가 (What's New Markdown 지원)",
          "- **원클릭 인스톨러 다운로드 & 실행** — 업데이트 중에도 `herdr-core` AI 세션 무손실 유지",
          "- **이 버전 건너뛰기(Skip)** 영속 저장 및 설정에서 수동 업데이트 확인 지원",
          "",
          "> [!TIP]",
          "> 현재 화면은 DEV 모드 미리보기입니다. 로컬 Mock 서버(`npm run test:update-mock`)로 실제 다운로드 진행률까지 E2E 테스트할 수 있습니다.",
        ].join("\n"),
    release_url: isPrerelease
      ? `https://github.com/sindng-ui/jjdr/releases/tag/v${latestVersion}`
      : "https://github.com/sindng-ui/jjdr/releases/latest",
    published_at: new Date().toISOString(),
    asset_name: assetName,
    asset_download_url: `http://127.0.0.1:18420/assets/${assetName}`,
    asset_size_bytes: 2 * 1024 * 1024,
    is_prerelease: isPrerelease,
    channel: isPrerelease ? "beta" : "stable",
    is_rollback: isRollback,
  };
}
