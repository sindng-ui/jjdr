#!/usr/bin/env node
/**
 * Moves plan markdown files in `docs/` older than 7 days into `docs/history/`.
 * Usage:
 *   node scripts/archive-old-plans.mjs [--dry-run] [--days=7]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MS_PER_DAY = 86_400_000;

/**
 * Returns true if `filename` is a plan markdown file eligible for 7-day archival.
 */
export function isPlanMarkdownFile(filename) {
  const lower = filename.toLowerCase();
  return lower.endsWith(".md") && lower.includes("plan");
}

/**
 * Extracts YYYY-MM-DD date from a filename if present; falls back to `mtimeMs`.
 */
export function parsePlanDateMs(filename, mtimeMs) {
  const match = filename.match(/(20\d{2}-\d{2}-\d{2})/);
  if (match) {
    const parsed = Date.parse(`${match[1]}T00:00:00Z`);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return mtimeMs;
}

/**
 * Finds `docs/*.md` plan files strictly older than `maxAgeDays`.
 */
export function findArchivablePlanFiles(docsDir, nowMs = Date.now(), maxAgeDays = 7) {
  if (!fs.existsSync(docsDir)) return [];
  const cutoffMs = nowMs - maxAgeDays * MS_PER_DAY;
  const entries = fs.readdirSync(docsDir, { withFileTypes: true });
  const candidates = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!isPlanMarkdownFile(entry.name)) continue;
    const fullPath = path.join(docsDir, entry.name);
    const stat = fs.statSync(fullPath);
    const docDateMs = parsePlanDateMs(entry.name, stat.mtimeMs);
    if (docDateMs < cutoffMs) {
      candidates.push({
        name: entry.name,
        fullPath,
        ageDays: Math.floor((nowMs - docDateMs) / MS_PER_DAY),
      });
    }
  }

  return candidates.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Moves archivable plan files into `historyDir` (or lists them when `dryRun` is true).
 */
export function archiveOldPlans({
  docsDir,
  historyDir = path.join(docsDir, "history"),
  nowMs = Date.now(),
  maxAgeDays = 7,
  dryRun = false,
}) {
  const candidates = findArchivablePlanFiles(docsDir, nowMs, maxAgeDays);
  const moved = [];
  const skipped = [];

  if (!dryRun && candidates.length > 0) {
    fs.mkdirSync(historyDir, { recursive: true });
  }

  for (const item of candidates) {
    const dest = path.join(historyDir, item.name);
    if (fs.existsSync(dest)) {
      skipped.push({ ...item, reason: "already exists in history/" });
      continue;
    }
    if (!dryRun) {
      fs.renameSync(item.fullPath, dest);
    }
    moved.push({ ...item, dest });
  }

  return { moved, skipped };
}

function runCli() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const daysArg = args.find((a) => a.startsWith("--days="));
  const maxAgeDays = daysArg ? Math.max(1, Number(daysArg.split("=")[1]) || 7) : 7;

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const docsDir = path.join(repoRoot, "docs");
  const { moved, skipped } = archiveOldPlans({ docsDir, maxAgeDays, dryRun });

  const prefix = dryRun ? "[dry-run] " : "";
  if (moved.length === 0 && skipped.length === 0) {
    console.log(`${prefix}No plan docs older than ${maxAgeDays} days found in docs/.`);
    return;
  }
  for (const item of moved) {
    console.log(`${prefix}Moved (${item.ageDays}d): docs/${item.name} -> docs/history/${item.name}`);
  }
  for (const item of skipped) {
    console.log(`${prefix}Skipped: docs/${item.name} (${item.reason})`);
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  runCli();
}
