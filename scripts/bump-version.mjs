#!/usr/bin/env node
/**
 * SemVer helper CLI for JJDR beta & stable release workflows.
 *
 * Usage:
 *   npm run version:beta                 # 0.9.0 -> 0.9.1-beta.1, 0.9.1-beta.1 -> 0.9.1-beta.2
 *   npm run version:beta -- --minor      # 0.9.0 -> 0.10.0-beta.1
 *   npm run version:beta -- --major      # 0.9.0 -> 1.0.0-beta.1
 *   npm run version:beta -- --dry-run    # Preview without modifying package.json
 *   npm run version:promote              # 0.9.1-beta.2 -> 0.9.1
 *   npm run version:promote -- --version=0.9.2 --dry-run
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const STRICT_STABLE_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseSemverParts(raw) {
  const trimmed = String(raw || "").trim();
  const match = trimmed.match(SEMVER_RE);
  if (!match) {
    throw new Error(`Invalid SemVer string: "${raw}"`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || "",
    build: match[5] || "",
  };
}

export function computeNextBetaVersion(currentVersion, level = "patch") {
  const parsed = parseSemverParts(currentVersion);
  const normLevel =
    level === "major" || level === "minor" || level === "patch"
      ? level
      : "patch";

  if (!parsed.prerelease) {
    if (normLevel === "major") {
      return `${parsed.major + 1}.0.0-beta.1`;
    }
    if (normLevel === "minor") {
      return `${parsed.major}.${parsed.minor + 1}.0-beta.1`;
    }
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}-beta.1`;
  }

  if (normLevel === "major") {
    return `${parsed.major + 1}.0.0-beta.1`;
  }
  if (normLevel === "minor") {
    return `${parsed.major}.${parsed.minor + 1}.0-beta.1`;
  }

  const betaMatch = parsed.prerelease.match(/^beta\.(\d+)$/i);
  if (betaMatch) {
    const nextNum = Number(betaMatch[1]) + 1;
    return `${parsed.major}.${parsed.minor}.${parsed.patch}-beta.${nextNum}`;
  }

  return `${parsed.major}.${parsed.minor}.${parsed.patch}-beta.1`;
}

export function computePromotedStableVersion(
  currentVersion,
  explicitTarget = ""
) {
  const explicit = String(explicitTarget || "").trim();
  if (explicit) {
    const match = explicit.match(STRICT_STABLE_RE);
    if (!match) {
      throw new Error(
        `Invalid target stable version "${explicit}". Expected numeric SemVer like 0.9.1.`
      );
    }
    return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`;
  }

  const parsed = parseSemverParts(currentVersion);
  if (!parsed.prerelease) {
    throw new Error(
      `Current version "${currentVersion}" is already a stable version. Pass --version=X.Y.Z to bump explicitly.`
    );
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

function parseCli(argv) {
  const mode = argv.find((a) => !a.startsWith("--")) || "";
  const flags = new Map();
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eq = raw.indexOf("=");
    if (eq === -1) {
      flags.set(raw.slice(2), "true");
    } else {
      flags.set(raw.slice(2, eq), raw.slice(eq + 1));
    }
  }
  return { mode, flags };
}

function main() {
  const { mode, flags } = parseCli(process.argv.slice(2));
  if (mode !== "beta" && mode !== "promote") {
    console.error(
      "Usage: node scripts/bump-version.mjs <beta|promote> [--minor|--major] [--version=X.Y.Z] [--dry-run]"
    );
    process.exit(1);
  }

  const pkgPath = path.resolve(process.cwd(), "package.json");
  const pkgRaw = fs.readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(pkgRaw);
  const currentVersion = String(pkg.version || "").trim();
  const dryRun = flags.get("dry-run") === "true";

  let nextVersion;
  if (mode === "beta") {
    const level =
      flags.get("major") === "true"
        ? "major"
        : flags.get("minor") === "true"
        ? "minor"
        : "patch";
    nextVersion = computeNextBetaVersion(currentVersion, level);
  } else {
    nextVersion = computePromotedStableVersion(
      currentVersion,
      flags.get("version") || ""
    );
  }

  if (dryRun) {
    console.log(`[dry-run] ${currentVersion} -> ${nextVersion}`);
    return;
  }

  pkg.version = nextVersion;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
  console.log(`Updated package.json version: ${currentVersion} -> ${nextVersion}`);
  if (mode === "beta") {
    console.log(
      `Next step: git add package.json && git commit -m "chore(release): v${nextVersion}" && git push`
    );
  } else {
    console.log(
      `Next step: git add package.json && git commit -m "chore(release): promote to v${nextVersion}" && git push origin main`
    );
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
