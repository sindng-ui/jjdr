/**
 * Cross-platform Tauri build wrapper for JJDR.
 *
 * Keeps local `npm run tauri:build` behavior aligned with CI
 * (`.github/workflows/release.yml`): on Windows, when `package.json` has a
 * non-MSI-compatible pre-release version (such as `0.9.2-beta.2`) and no
 * explicit bundle flag is provided, it automatically passes `--bundles nsis`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/;
const NUMERIC_ONLY_RE = /^\d+$/;
const MSI_MAX_PRERELEASE_NUMBER = 65535;

/**
 * Checks whether a SemVer string is accepted by the Windows MSI (WiX) bundler.
 * MSI allows either a plain `major.minor.patch` or a numeric-only pre-release
 * identifier `<= 65535`.
 */
export function isMsiCompatibleVersion(version) {
  const trimmed = String(version || "").trim();
  const match = trimmed.match(SEMVER_RE);
  if (!match) {
    return false;
  }
  const prerelease = match[4];
  if (!prerelease) {
    return true;
  }
  if (!NUMERIC_ONLY_RE.test(prerelease)) {
    return false;
  }
  return Number(prerelease) <= MSI_MAX_PRERELEASE_NUMBER;
}

/**
 * Checks whether CLI args before `--` already specify a bundle option or a
 * meta flag (`--help`, `--version`) that should not receive `--bundles nsis`.
 */
export function hasExplicitBundleSelection(argv) {
  for (const raw of argv) {
    const arg = String(raw || "");
    if (arg === "--") {
      break;
    }
    if (
      arg === "--bundles" ||
      arg === "-b" ||
      arg === "--no-bundle" ||
      arg === "--help" ||
      arg === "-h" ||
      arg === "--version" ||
      arg === "-V" ||
      arg.startsWith("--bundles=") ||
      arg.startsWith("-b=")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the final argument vector passed to `@tauri-apps/cli`.
 */
export function resolveTauriBuildArgs(
  version,
  rawArgs = [],
  platform = process.platform
) {
  const argsList = Array.from(rawArgs, (item) => String(item));
  if (
    platform === "win32" &&
    !isMsiCompatibleVersion(version) &&
    !hasExplicitBundleSelection(argsList)
  ) {
    const dashIndex = argsList.indexOf("--");
    const args =
      dashIndex === -1
        ? ["build", ...argsList, "--bundles", "nsis"]
        : [
            "build",
            ...argsList.slice(0, dashIndex),
            "--bundles",
            "nsis",
            ...argsList.slice(dashIndex),
          ];
    return {
      args,
      autoNsis: true,
      reason: `Version "${version}" is a non-MSI-compatible pre-release; defaulting Windows build to --bundles nsis.`,
    };
  }

  return {
    args: ["build", ...argsList],
    autoNsis: false,
    reason: "",
  };
}

/**
 * Resolves the executable entry file of `@tauri-apps/cli` without invoking a shell.
 */
export function resolveTauriCliBin() {
  const require = createRequire(import.meta.url);
  const cliPkgPath = require.resolve("@tauri-apps/cli/package.json");
  const cliPkg = JSON.parse(fs.readFileSync(cliPkgPath, "utf8"));
  const binRel =
    typeof cliPkg.bin === "string"
      ? cliPkg.bin
      : cliPkg.bin?.tauri || "./tauri.js";
  return path.resolve(path.dirname(cliPkgPath), binRel);
}

function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const pkgPath = path.join(repoRoot, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = String(pkg.version || "").trim();

  const { args, autoNsis, reason } = resolveTauriBuildArgs(
    version,
    process.argv.slice(2)
  );

  if (autoNsis) {
    console.log(`[tauri-build] ${reason}`);
  }

  const tauriBin = resolveTauriCliBin();
  const result = spawnSync(process.execPath, [tauriBin, ...args], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  if (result.error) {
    console.error(`[tauri-build] Failed to launch Tauri CLI:`, result.error);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
