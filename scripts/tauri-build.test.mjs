import { describe, expect, it } from "vitest";
import {
  hasExplicitBundleSelection,
  isMsiCompatibleVersion,
  resolveTauriBuildArgs,
} from "./tauri-build.mjs";

describe("tauri-build", () => {
  it("validates MSI-compatible SemVer strings accurately", () => {
    expect(isMsiCompatibleVersion("0.9.2")).toBe(true);
    expect(isMsiCompatibleVersion("v0.9.2")).toBe(true);
    expect(isMsiCompatibleVersion("0.9.2-0")).toBe(true);
    expect(isMsiCompatibleVersion("0.9.2-65535")).toBe(true);
    expect(isMsiCompatibleVersion("0.9.2-65536")).toBe(false);
    expect(isMsiCompatibleVersion("0.9.2-beta.2")).toBe(false);
    expect(isMsiCompatibleVersion("0.9.2-rc.1")).toBe(false);
    expect(isMsiCompatibleVersion("not-a-version")).toBe(false);
  });

  it("detects explicit bundle or meta flags before `--` only", () => {
    expect(hasExplicitBundleSelection(["--bundles", "msi"])).toBe(true);
    expect(hasExplicitBundleSelection(["--bundles=msi"])).toBe(true);
    expect(hasExplicitBundleSelection(["-b", "nsis"])).toBe(true);
    expect(hasExplicitBundleSelection(["-b=nsis"])).toBe(true);
    expect(hasExplicitBundleSelection(["--no-bundle"])).toBe(true);
    expect(hasExplicitBundleSelection(["--help"])).toBe(true);
    expect(hasExplicitBundleSelection(["-h"])).toBe(true);
    expect(hasExplicitBundleSelection(["--version"])).toBe(true);
    expect(hasExplicitBundleSelection(["-V"])).toBe(true);
    expect(hasExplicitBundleSelection(["--debug"])).toBe(false);
    expect(hasExplicitBundleSelection(["--", "--bundles", "msi"])).toBe(false);
  });

  it("injects --bundles nsis on Windows for non-MSI pre-release versions", () => {
    const betaWin = resolveTauriBuildArgs("0.9.2-beta.2", [], "win32");
    expect(betaWin.autoNsis).toBe(true);
    expect(betaWin.args).toEqual(["build", "--bundles", "nsis"]);

    const betaWithCargoPassthrough = resolveTauriBuildArgs(
      "0.9.2-beta.2",
      ["--debug", "--", "--features", "foo"],
      "win32"
    );
    expect(betaWithCargoPassthrough.autoNsis).toBe(true);
    expect(betaWithCargoPassthrough.args).toEqual([
      "build",
      "--debug",
      "--bundles",
      "nsis",
      "--",
      "--features",
      "foo",
    ]);
  });

  it("preserves args when bundle flags, stable versions, or non-Windows platforms are used", () => {
    expect(resolveTauriBuildArgs("0.9.2-beta.2", ["--no-bundle"], "win32")).toEqual({
      args: ["build", "--no-bundle"],
      autoNsis: false,
      reason: "",
    });

    expect(
      resolveTauriBuildArgs("0.9.2-beta.2", ["--bundles", "msi"], "win32")
    ).toEqual({
      args: ["build", "--bundles", "msi"],
      autoNsis: false,
      reason: "",
    });

    expect(resolveTauriBuildArgs("0.9.2-beta.2", ["--help"], "win32")).toEqual({
      args: ["build", "--help"],
      autoNsis: false,
      reason: "",
    });

    expect(resolveTauriBuildArgs("0.9.2", [], "win32")).toEqual({
      args: ["build"],
      autoNsis: false,
      reason: "",
    });

    expect(resolveTauriBuildArgs("0.9.2-beta.2", [], "darwin")).toEqual({
      args: ["build"],
      autoNsis: false,
      reason: "",
    });
  });
});
