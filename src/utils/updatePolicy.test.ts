import { describe, expect, it } from "vitest";
import {
  buildMockUpdateResult,
  formatBytes,
  formatReleaseDate,
  isPrereleaseVersion,
  normalizeUpdateChannel,
  normalizeVersion,
  resolveReleaseNotesMarkdown,
  shouldShowUpdatePopup,
} from "./updatePolicy";
import type { UpdateCheckResult } from "../types/domain";

const sampleUpdate: UpdateCheckResult = {
  current_version: "0.3.0",
  latest_version: "0.4.0",
  has_update: true,
  release_name: "jjdr v0.4.0",
  release_notes: "## What's New\n- Feature A",
  release_url: "https://github.com/sindng-ui/jjdr/releases/tag/v0.4.0",
  published_at: "2026-11-26T09:00:00Z",
  asset_name: "jjdr_0.4.0_x64-setup.exe",
  asset_download_url: "https://example.com/jjdr_0.4.0_x64-setup.exe",
  asset_size_bytes: 12_345_678,
};

describe("updatePolicy", () => {
  it("normalizes version prefixes and whitespace", () => {
    expect(normalizeVersion("  v0.4.0  ")).toBe("0.4.0");
    expect(normalizeVersion("V1.2.3")).toBe("1.2.3");
    expect(normalizeVersion(null)).toBe("");
  });

  it("hides popup when no update is available", () => {
    const upToDate: UpdateCheckResult = {
      ...sampleUpdate,
      latest_version: "0.3.0",
      has_update: false,
    };
    expect(shouldShowUpdatePopup(upToDate, null, false)).toBe(false);
    expect(shouldShowUpdatePopup(upToDate, null, true)).toBe(false);
  });

  it("respects skipped version on automatic check but shows on manual check", () => {
    expect(shouldShowUpdatePopup(sampleUpdate, "0.4.0", false)).toBe(false);
    expect(shouldShowUpdatePopup(sampleUpdate, "v0.4.0", false)).toBe(false);
    expect(shouldShowUpdatePopup(sampleUpdate, "0.4.0", true)).toBe(true);
  });

  it("shows popup again when a newer release arrives after a skipped version", () => {
    const newer: UpdateCheckResult = {
      ...sampleUpdate,
      latest_version: "0.5.0",
    };
    expect(shouldShowUpdatePopup(newer, "0.4.0", false)).toBe(true);
  });

  it("formats bytes, dates, and fallback release notes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(null)).toBe("");

    expect(formatReleaseDate("2026-11-26T09:00:00Z")).toBe("2026-11-26");
    expect(formatReleaseDate("not-a-date")).toBe("");

    expect(resolveReleaseNotesMarkdown("", "0.4.0")).toContain("jjdr v0.4.0");
    expect(resolveReleaseNotesMarkdown("  - Fix bug  ", "0.4.0")).toBe("- Fix bug");
  });

  it("builds a valid DEV mock update payload", () => {
    const mock = buildMockUpdateResult("v0.3.0");
    expect(mock.current_version).toBe("0.3.0");
    expect(mock.has_update).toBe(true);
    expect(mock.is_prerelease).toBe(false);
    expect(mock.is_rollback).toBe(false);
    expect(mock.release_notes).toContain("What's New");

    const betaMock = buildMockUpdateResult("v0.9.0", { prerelease: true });
    expect(betaMock.latest_version).toBe("9.9.9-beta.1");
    expect(betaMock.is_prerelease).toBe(true);
    expect(betaMock.channel).toBe("beta");

    const rollbackMock = buildMockUpdateResult("v0.9.1-beta.2", {
      rollback: true,
    });
    expect(rollbackMock.is_rollback).toBe(true);
    expect(rollbackMock.is_prerelease).toBe(false);
    expect(rollbackMock.channel).toBe("stable");
  });

  it("detects prerelease versions and normalizes update channels", () => {
    expect(isPrereleaseVersion("0.9.1-beta.1")).toBe(true);
    expect(isPrereleaseVersion("v0.9.1-beta.2+build.3")).toBe(true);
    expect(isPrereleaseVersion("0.9.1")).toBe(false);
    expect(isPrereleaseVersion("0.9.1+20261227")).toBe(false);
    expect(isPrereleaseVersion("0.9.1-")).toBe(false);
    expect(isPrereleaseVersion(null)).toBe(false);

    expect(normalizeUpdateChannel("beta")).toBe("beta");
    expect(normalizeUpdateChannel("BETA")).toBe("beta");
    expect(normalizeUpdateChannel("stable")).toBe("stable");
    expect(normalizeUpdateChannel("nightly")).toBe("stable");
    expect(normalizeUpdateChannel(undefined)).toBe("stable");
  });

  it("handles skipped beta version and resurfaces on promoted stable release", () => {
    const betaUpdate: UpdateCheckResult = {
      ...sampleUpdate,
      current_version: "0.9.0",
      latest_version: "0.9.1-beta.1",
      is_prerelease: true,
      channel: "beta",
    };
    expect(shouldShowUpdatePopup(betaUpdate, "0.9.1-beta.1", false)).toBe(false);
    expect(shouldShowUpdatePopup(betaUpdate, "0.9.1-beta.1", true)).toBe(true);

    const promotedStable: UpdateCheckResult = {
      ...sampleUpdate,
      current_version: "0.9.1-beta.1",
      latest_version: "0.9.1",
      is_prerelease: false,
      channel: "beta",
    };
    expect(shouldShowUpdatePopup(promotedStable, "0.9.1-beta.1", false)).toBe(
      true
    );
  });

  it("never shows automatic popup or header pill for rollback payloads", () => {
    const rollbackPayload: UpdateCheckResult = {
      ...sampleUpdate,
      current_version: "0.9.1-beta.2",
      latest_version: "0.9.0",
      has_update: true,
      is_prerelease: false,
      is_rollback: true,
      channel: "stable",
    };
    expect(shouldShowUpdatePopup(rollbackPayload, null, false)).toBe(false);
    expect(shouldShowUpdatePopup(rollbackPayload, null, true)).toBe(true);
  });
});
