import { describe, expect, it } from "vitest";
// @ts-expect-error Pure ESM release helper script under scripts/
import { computeNextBetaVersion, computePromotedStableVersion } from "../../scripts/bump-version.mjs";
// @ts-expect-error Pure ESM release helper script under scripts/
import { compareSemverStrings, selectPreviousReleaseTag } from "../../scripts/generate-release-notes.mjs";
// @ts-expect-error Pure ESM release helper script under scripts/
import { buildLatestManifest } from "../../scripts/generate-latest-manifest.mjs";

describe("releaseScripts", () => {
  it("computes next beta versions for patch, minor, major, and consecutive betas", () => {
    expect(computeNextBetaVersion("0.9.0")).toBe("0.9.1-beta.1");
    expect(computeNextBetaVersion("0.9.1-beta.1")).toBe("0.9.1-beta.2");
    expect(computeNextBetaVersion("0.9.1-beta.9")).toBe("0.9.1-beta.10");
    expect(computeNextBetaVersion("0.9.0", "minor")).toBe("0.10.0-beta.1");
    expect(computeNextBetaVersion("0.9.0", "major")).toBe("1.0.0-beta.1");
    expect(computeNextBetaVersion("0.9.1-rc.1")).toBe("0.9.1-beta.1");
  });

  it("promotes beta versions to stable and validates explicit targets", () => {
    expect(computePromotedStableVersion("0.9.1-beta.2")).toBe("0.9.1");
    expect(computePromotedStableVersion("0.9.1-beta.1", "0.9.2")).toBe("0.9.2");
    expect(computePromotedStableVersion("0.9.0", "v0.9.1")).toBe("0.9.1");
    expect(() => computePromotedStableVersion("0.9.0")).toThrow();
    expect(() =>
      computePromotedStableVersion("0.9.1-beta.1", "0.9.1-beta.2")
    ).toThrow();
  });

  it("selects previous stable tag for stable releases and immediate previous tag for betas", () => {
    const tags = [
      "v0.8.18",
      "v0.9.0",
      "v0.9.1-beta.1",
      "v0.9.1-beta.2",
      "v0.9.1-beta.10",
    ];

    // Stable 0.9.1 must aggregate all beta commits since v0.9.0
    expect(selectPreviousReleaseTag("0.9.1", tags)).toBe("v0.9.0");
    // Beta 0.9.1-beta.10 compares against beta.2 (numeric SemVer sort, not lexicographic)
    expect(selectPreviousReleaseTag("0.9.1-beta.10", tags)).toBe(
      "v0.9.1-beta.2"
    );
    expect(selectPreviousReleaseTag("0.9.1-beta.2", tags)).toBe(
      "v0.9.1-beta.1"
    );
    expect(selectPreviousReleaseTag("0.9.1-beta.1", tags)).toBe("v0.9.0");
    expect(compareSemverStrings("0.9.1-beta.2", "0.9.1-beta.10")).toBeLessThan(
      0
    );
    expect(compareSemverStrings("0.9.1-beta.10", "0.9.1")).toBeLessThan(0);
  });

  it("auto-detects prerelease metadata when building CDN update manifests", () => {
    const betaManifest = buildLatestManifest({
      version: "0.9.1-beta.2",
      repo: "sindng-ui/jjdr",
      releaseNotes: "## Beta",
      assets: [],
      publishedAt: "2026-12-27T00:00:00Z",
    });
    expect(betaManifest.prerelease).toBe(true);
    expect(betaManifest.name).toBe("jjdr v0.9.1-beta.2 (Beta)");
    expect(betaManifest.tag_name).toBe("v0.9.1-beta.2");

    const stableManifest = buildLatestManifest({
      version: "0.9.1",
      repo: "sindng-ui/jjdr",
      releaseNotes: "## Stable",
      assets: [],
      publishedAt: "2026-12-27T00:00:00Z",
    });
    expect(stableManifest.prerelease).toBe(false);
    expect(stableManifest.name).toBe("jjdr v0.9.1");
  });
});
