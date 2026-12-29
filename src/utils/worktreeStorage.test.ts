import { describe, expect, it } from "vitest";
import {
  computeVolumeUsedPercent,
  formatStorageBytes,
  getDriveMediaBadgeMeta,
  isCriticalDiskSpace,
  isLowDiskSpace,
  normalizeWorktreeRootMode,
  WORKTREE_CRITICAL_SPACE_BLOCK_BYTES,
  WORKTREE_LOW_SPACE_WARN_BYTES,
} from "./worktreeStorage";

describe("worktreeStorage pure helpers", () => {
  it("normalizes worktree_root_mode safely", () => {
    expect(normalizeWorktreeRootMode("repo_sibling")).toBe("repo_sibling");
    expect(normalizeWorktreeRootMode("CUSTOM")).toBe("custom");
    expect(normalizeWorktreeRootMode("global")).toBe("global");
    expect(normalizeWorktreeRootMode("")).toBe("global");
    expect(normalizeWorktreeRootMode(null)).toBe("global");
    expect(normalizeWorktreeRootMode("unexpected")).toBe("global");
  });

  it("formats storage bytes cleanly across B/KB/MB/GB/TB", () => {
    expect(formatStorageBytes(512)).toBe("512 B");
    expect(formatStorageBytes(2048)).toBe("2 KB");
    expect(formatStorageBytes(512 * 1024 * 1024)).toBe("512 MB");
    expect(formatStorageBytes(61.6 * 1024 * 1024 * 1024)).toBe("61.6 GB");
    expect(formatStorageBytes(1.5 * 1024 * 1024 * 1024 * 1024)).toBe("1.50 TB");
  });

  it("computes volume utilization and low/critical space guards accurately", () => {
    const total = 100 * 1024 * 1024 * 1024;
    expect(computeVolumeUsedPercent({ total_bytes: total, free_bytes: 25 * 1024 * 1024 * 1024 })).toBe(75);
    expect(computeVolumeUsedPercent({ total_bytes: 0, free_bytes: 0 })).toBe(0);

    expect(
      isLowDiskSpace({
        total_bytes: total,
        free_bytes: WORKTREE_LOW_SPACE_WARN_BYTES - 1,
      })
    ).toBe(true);
    expect(
      isLowDiskSpace({
        total_bytes: total,
        free_bytes: WORKTREE_LOW_SPACE_WARN_BYTES,
      })
    ).toBe(false);

    expect(
      isCriticalDiskSpace({
        total_bytes: total,
        free_bytes: WORKTREE_CRITICAL_SPACE_BLOCK_BYTES - 1,
      })
    ).toBe(true);
    expect(
      isCriticalDiskSpace({
        total_bytes: total,
        free_bytes: WORKTREE_CRITICAL_SPACE_BLOCK_BYTES,
      })
    ).toBe(false);
  });

  it("maps drive media kinds to badges including Dev Drive ReFS and HDD", () => {
    expect(getDriveMediaBadgeMeta("dev_drive", "ReFS")).toEqual({
      label: "Dev Drive · ReFS",
      shortLabel: "Dev Drive",
      tone: "ready",
    });
    expect(getDriveMediaBadgeMeta("ssd", "NTFS").tone).toBe("accent");
    expect(getDriveMediaBadgeMeta("hdd", "NTFS").tone).toBe("warn");
    expect(getDriveMediaBadgeMeta("network", "").shortLabel).toBe("NET");
  });
});
