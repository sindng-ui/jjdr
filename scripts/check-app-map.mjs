#!/usr/bin/env node
/**
 * APP_MAP.md & docs/app_map/*.md 무결성·커버리지·용량 자동 검증 스크립트
 * 사용법: npm run check:map
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HUB_MAX_BYTES = 12 * 1024;
const HUB_MAX_LINES = 120;
const SUB_MAX_BYTES = 30 * 1024;
const SUB_MAX_LINES = 150;

const SOURCE_ROOTS = ["src", "src-tauri/src", "scripts"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".css", ".rs", ".mjs", ".js"]);
const IGNORED_DIRS = new Set(["node_modules", "target", "dist", ".git", "__tests__"]);

/**
 * 마크다운 테이블 첫 번째 열의 소스 파일 경로(`path/to/file` 또는 `.dotfile`)를 추출합니다.
 */
export function extractTableFilePaths(markdown) {
  const paths = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^\|\s*`([^`]+)`\s*\|/);
    if (!match) continue;
    const candidate = match[1].trim();
    if (!candidate.includes("/") && !candidate.startsWith(".")) continue;
    if (candidate.includes("*") || candidate.includes("{") || candidate.includes(" ")) continue;
    paths.push(candidate);
  }
  return paths;
}

/**
 * 코드 블록·인라인 코드 스팬을 제외한 마크다운 상대 파일 링크를 추출합니다.
 */
export function extractRelativeLinks(markdown) {
  const links = [];
  let inFence = false;

  for (const rawLine of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // 인라인 코드 스팬 제거 후 링크 파싱
    const line = rawLine.replace(/`[^`]*`/g, "");
    const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
    let match;
    while ((match = linkRe.exec(line)) !== null) {
      const target = match[1].trim().split("#")[0];
      if (!target || target.startsWith("http://") || target.startsWith("https://") || target.startsWith("mailto:")) {
        continue;
      }
      links.push(target);
    }
  }
  return links;
}

/**
 * 단순 `pub mod ...;` 선언만 담긴 Rust `mod.rs`인지 판별합니다.
 */
function isTrivialRustModFile(absPath) {
  if (path.basename(absPath) !== "mod.rs") return false;
  const content = fs.readFileSync(absPath, "utf8");
  const meaningfulLines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//"));
  return meaningfulLines.every(
    (line) => /^#\[[^\]]+\]$/.test(line) || /^(pub(\([^)]*\))?\s+)?mod\s+[a-zA-Z0-9_]+;$/.test(line),
  );
}

/**
 * 커버리지 체크에서 자동 제외할 테스트/보일러플레이트 파일 여부를 판별합니다.
 */
export function isIgnoredSourceFile(relPath, absPath) {
  const normalized = relPath.replace(/\\/g, "/");
  const base = path.basename(normalized);
  if (base === "vite-env.d.ts") return true;
  if (normalized.includes("/__tests__/")) return true;
  if (/\.test\.[a-z]+$/i.test(base)) return true;
  if (/_tests\.rs$/i.test(base) || base === "tests.rs") return true;
  if (absPath && isTrivialRustModFile(absPath)) return true;
  return false;
}

/**
 * 지정된 루트 디렉터리에서 프로덕션 소스 파일 목록을 수집합니다.
 */
function collectProductionSourceFiles(repoRoot) {
  const collected = [];

  function walk(absDir, relPrefix) {
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(absDir, entry.name), `${relPrefix}/${entry.name}`);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SOURCE_EXTENSIONS.has(ext)) continue;
        const relPath = `${relPrefix}/${entry.name}`;
        const absPath = path.join(absDir, entry.name);
        if (!isIgnoredSourceFile(relPath, absPath)) {
          collected.push(relPath);
        }
      }
    }
  }

  for (const root of SOURCE_ROOTS) {
    walk(path.join(repoRoot, root), root);
  }
  return collected.sort();
}

/**
 * APP_MAP.md 및 docs/app_map/*.md 전체 무결성을 검증합니다.
 */
export function validateAppMap(repoRoot) {
  const hubRel = "APP_MAP.md";
  const hubAbs = path.join(repoRoot, hubRel);
  const subDirAbs = path.join(repoRoot, "docs/app_map");

  const errors = [];
  const stats = [];

  if (!fs.existsSync(hubAbs)) {
    return { ok: false, stats, errors: ["루트 APP_MAP.md 파일이 존재하지 않습니다."], mappedCount: 0 };
  }

  const subFiles = fs.existsSync(subDirAbs)
    ? fs
        .readdirSync(subDirAbs)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => `docs/app_map/${f}`)
    : [];

  const allMapFiles = [hubRel, ...subFiles];
  const hubLinkedSubs = new Set();
  const seenSourcePaths = new Map();

  for (const mapRel of allMapFiles) {
    const mapAbs = path.join(repoRoot, mapRel);
    const content = fs.readFileSync(mapAbs, "utf8");
    const bytes = Buffer.byteLength(content, "utf8");
    const lines = content.split(/\r?\n/).length;
    const isHub = mapRel === hubRel;
    const maxBytes = isHub ? HUB_MAX_BYTES : SUB_MAX_BYTES;
    const maxLines = isHub ? HUB_MAX_LINES : SUB_MAX_LINES;

    stats.push({ file: mapRel, lines, bytes, maxBytes, maxLines });

    if (bytes > maxBytes) {
      errors.push(`[용량 초과] ${mapRel}: ${(bytes / 1024).toFixed(1)} KB > ${(maxBytes / 1024).toFixed(0)} KB 상한`);
    }
    if (lines > maxLines) {
      errors.push(`[줄 수 초과] ${mapRel}: ${lines}줄 > ${maxLines}줄 상한`);
    }

    // 링크 무결성 검사
    for (const target of extractRelativeLinks(content)) {
      const resolved = path.resolve(path.dirname(mapAbs), target);
      if (!fs.existsSync(resolved)) {
        errors.push(`[깨진 링크] ${mapRel} -> ${target}`);
      } else if (isHub) {
        const relFromRoot = path.relative(repoRoot, resolved).replace(/\\/g, "/");
        if (relFromRoot.startsWith("docs/app_map/")) {
          hubLinkedSubs.add(relFromRoot);
        }
      }
    }

    // 소스 파일 경로 실재 여부 & 중복 검사
    for (const srcRel of extractTableFilePaths(content)) {
      if (seenSourcePaths.has(srcRel)) {
        errors.push(`[중복 기재] ${srcRel}: ${seenSourcePaths.get(srcRel)} <-> ${mapRel}`);
      } else {
        seenSourcePaths.set(srcRel, mapRel);
      }

      if (!fs.existsSync(path.join(repoRoot, srcRel))) {
        errors.push(`[유령 경로] ${mapRel}에 기재된 파일이 존재하지 않음: ${srcRel}`);
      }
    }
  }

  // 루트 허브에서 링크되지 않은 고아 하위 맵 검사
  for (const subRel of subFiles) {
    if (!hubLinkedSubs.has(subRel)) {
      errors.push(`[고아 하위 맵] APP_MAP.md에서 링크되지 않음: ${subRel}`);
    }
  }

  // 프로덕션 소스 파일 커버리지 검사
  const prodSources = collectProductionSourceFiles(repoRoot);
  for (const srcRel of prodSources) {
    if (!seenSourcePaths.has(srcRel)) {
      errors.push(`[누락 파일] APP_MAP에 미등록된 소스 파일: ${srcRel}`);
    }
  }

  return {
    ok: errors.length === 0,
    stats,
    errors,
    mappedCount: seenSourcePaths.size,
  };
}

function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const startedAt = Date.now();
  const result = validateAppMap(repoRoot);
  const elapsedMs = Date.now() - startedAt;

  console.log("=== APP_MAP Integrity Check ===");
  for (const item of result.stats) {
    const kb = `${(item.bytes / 1024).toFixed(1)} KB`.padStart(8);
    const lines = `${item.lines} lines`.padStart(10);
    console.log(`  ${item.file.padEnd(40)} ${lines}  ${kb}`);
  }
  console.log(`\nMapped entries: ${result.mappedCount} | Checked in ${elapsedMs}ms`);

  if (!result.ok) {
    console.error(`\nFAIL (${result.errors.length} issue${result.errors.length > 1 ? "s" : ""}):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log("\nPASS: 모든 링크·경로·커버리지·용량 기준을 충족합니다.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
