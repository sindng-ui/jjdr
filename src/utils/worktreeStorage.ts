import type {
  DriveMediaKind,
  VolumeStorageInfo,
  WorktreeRootMode,
} from "../types/worktreeStorage";

export const WORKTREE_LOW_SPACE_WARN_BYTES = 15 * 1024 * 1024 * 1024;
export const WORKTREE_CRITICAL_SPACE_BLOCK_BYTES = 3 * 1024 * 1024 * 1024;

export interface DriveMediaBadgeMeta {
  label: string;
  shortLabel: string;
  tone: "ready" | "accent" | "warn" | "neutral";
}

export function normalizeWorktreeRootMode(
  raw?: string | null
): WorktreeRootMode {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (trimmed === "repo_sibling") return "repo_sibling";
  if (trimmed === "custom") return "custom";
  return "global";
}

export function formatStorageBytes(bytes?: number | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  const kb = 1024;
  if (bytes >= gb * 1024) {
    return `${(bytes / (gb * 1024)).toFixed(2)} TB`;
  }
  if (bytes >= gb) {
    return `${(bytes / gb).toFixed(1)} GB`;
  }
  if (bytes >= mb) {
    return `${Math.round(bytes / mb)} MB`;
  }
  if (bytes >= kb) {
    return `${Math.round(bytes / kb)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function computeVolumeUsedPercent(
  storage?: Pick<VolumeStorageInfo, "free_bytes" | "total_bytes"> | null
): number {
  if (!storage || storage.total_bytes <= 0) return 0;
  const used = Math.max(0, storage.total_bytes - storage.free_bytes);
  return Math.min(100, Math.max(0, Math.round((used / storage.total_bytes) * 100)));
}

export function isLowDiskSpace(
  storage?: Pick<VolumeStorageInfo, "free_bytes" | "total_bytes"> | null
): boolean {
  if (!storage || storage.total_bytes <= 0) return false;
  return storage.free_bytes < WORKTREE_LOW_SPACE_WARN_BYTES;
}

export function isCriticalDiskSpace(
  storage?: Pick<VolumeStorageInfo, "free_bytes" | "total_bytes"> | null
): boolean {
  if (!storage || storage.total_bytes <= 0) return false;
  return storage.free_bytes < WORKTREE_CRITICAL_SPACE_BLOCK_BYTES;
}

export function getDriveMediaBadgeMeta(
  kind?: DriveMediaKind | string | null,
  filesystem?: string | null
): DriveMediaBadgeMeta {
  const fs = (filesystem ?? "").trim();
  switch (kind) {
    case "dev_drive":
      return {
        label: fs ? `Dev Drive · ${fs}` : "Dev Drive · ReFS",
        shortLabel: "Dev Drive",
        tone: "ready",
      };
    case "ssd":
      return {
        label: fs ? `SSD · ${fs}` : "SSD",
        shortLabel: "SSD",
        tone: "accent",
      };
    case "hdd":
      return {
        label: fs ? `HDD (저속) · ${fs}` : "HDD (저속)",
        shortLabel: "HDD",
        tone: "warn",
      };
    case "network":
      return {
        label: "네트워크 드라이브",
        shortLabel: "NET",
        tone: "warn",
      };
    default:
      return {
        label: fs ? `로컬 · ${fs}` : "로컬 볼륨",
        shortLabel: "로컬",
        tone: "neutral",
      };
  }
}

export function getDriveMediaBadgeStyle(
  tone: DriveMediaBadgeMeta["tone"]
): { background: string; border: string; color: string } {
  switch (tone) {
    case "ready":
      return {
        background: "var(--ready-soft)",
        border: "1px solid var(--ready-border)",
        color: "var(--ready-fg)",
      };
    case "accent":
      return {
        background: "var(--accent-soft)",
        border: "1px solid var(--accent-border)",
        color: "var(--accent)",
      };
    case "warn":
      return {
        background: "var(--warn-soft)",
        border: "1px solid var(--warn-border)",
        color: "var(--warn-fg)",
      };
    default:
      return {
        background: "var(--pill-bg)",
        border: "1px solid var(--pill-border)",
        color: "var(--text-muted)",
      };
  }
}

export const DEV_DRIVE_CPP_CSHARP_TIPS: ReadonlyArray<{
  title: string;
  command: string;
  desc: string;
}> = [
  {
    title: "짧은 영문 Worktree 루트 권장",
    command: "V:\\wt",
    desc: "MSVC/CMake/MSBuild 260자 경로 제한(MAX_PATH) 및 한글·공백 이슈를 예방합니다.",
  },
  {
    title: "Git 대형 레포 상태 조회 가속 (레포별 1회)",
    command:
      "git config core.fsmonitor true && git config core.untrackedCache true && git config feature.manyFiles true",
    desc: "D: HDD 메인 레포와 Dev Drive 워크트리 모두에서 git status 지연을 크게 줄입니다.",
  },
  {
    title: "C# NuGet / C++ vcpkg 캐시 Dev Drive 배치",
    command: "setx NUGET_PACKAGES V:\\.cache\\nuget",
    desc: "워크트리마다 패키지를 중복 복원하지 않고 Dev Drive ReFS 캐시를 공유합니다.",
  },
];
