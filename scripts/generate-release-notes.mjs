/**
 * Generate structured Markdown "What's New" release notes from Git history
 * (and optional CHANGELOG.md section / workflow_dispatch custom notes).
 *
 * Used by `.github/workflows/release.yml` to populate GitHub Release body so
 * both GitHub Releases and jjdr's in-app UpdateModal display real change notes.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RECORD_SEP = "\x1e";
const FIELD_SEP = "\x1f";
const TRAILER_RE =
  /^(co-authored-by|signed-off-by|reviewed-by|acked-by|tested-by|change-id):/i;
const VERSION_SCOPE_RE = /^v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?$/i;

export function normalizeVersion(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^[vV]/, "")
    .trim();
}

export function extractChangelogSection(changelogText, version) {
  if (!changelogText || !version) return "";
  const norm = normalizeVersion(version);
  if (!norm) return "";
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRe = new RegExp(
    `^##\\s+\\[?v?${escaped}\\]?(?:\\s|$|\\().*$`,
    "im"
  );
  const match = headingRe.exec(changelogText);
  if (!match) return "";

  const startIdx = match.index + match[0].length;
  const rest = changelogText.slice(startIdx);
  const nextHeadingIdx = rest.search(/^##\s+/m);
  const section =
    nextHeadingIdx === -1 ? rest : rest.slice(0, nextHeadingIdx);
  return section.trim();
}

export function parseGitLogOutput(rawLog) {
  if (!rawLog || !rawLog.trim()) return [];
  const commits = [];
  for (const record of rawLog.split(RECORD_SEP)) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const [hash = "", shortHash = "", subject = "", body = ""] =
      trimmed.split(FIELD_SEP);
    if (!subject.trim()) continue;
    commits.push({
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      subject: subject.trim(),
      body: body.trim(),
    });
  }
  return commits;
}

export function extractBodyBullets(body) {
  if (!body) return [];
  const bullets = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || TRAILER_RE.test(line)) continue;
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      bullets.push(bulletMatch[1].trim());
    }
  }
  return bullets;
}

export function classifyCommit(commit) {
  const subject = commit.subject.trim();
  const ccMatch =
    /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(subject);

  if (ccMatch) {
    const type = ccMatch[1].toLowerCase();
    const rawScope = (ccMatch[2] ?? "").trim();
    const breaking = Boolean(ccMatch[3]);
    const desc = ccMatch[4].trim();
    const scope =
      rawScope && !VERSION_SCOPE_RE.test(rawScope) ? rawScope : "";

    let category = "other";
    if (type === "feat") category = "feat";
    else if (type === "fix") category = "fix";
    else if (type === "perf" || type === "refactor" || type === "style") {
      category = "improve";
    }

    return {
      category,
      scope,
      breaking,
      description: desc,
      bullets: extractBodyBullets(commit.body),
      shortHash: commit.shortHash,
      hash: commit.hash,
    };
  }

  // Handle legacy commits like "v0.2.0: ..." or plain descriptive subjects
  const plainDesc = subject.replace(/^v?\d+\.\d+\.\d+\s*:\s*/i, "").trim();
  return {
    category: "general",
    scope: "",
    breaking: false,
    description: plainDesc || subject,
    bullets: extractBodyBullets(commit.body),
    shortHash: commit.shortHash,
    hash: commit.hash,
  };
}

function formatCommitEntry(entry, repo) {
  const prefixParts = [];
  if (entry.breaking) prefixParts.push("**[BREAKING]**");
  if (entry.scope) prefixParts.push(`**${entry.scope}**:`);
  const prefix = prefixParts.length > 0 ? `${prefixParts.join(" ")} ` : "";

  const commitRef =
    entry.shortHash && repo
      ? ` ([${entry.shortHash}](https://github.com/${repo}/commit/${entry.hash || entry.shortHash}))`
      : entry.shortHash
      ? ` (\`${entry.shortHash}\`)`
      : "";

  const lines = [`- ${prefix}${entry.description}${commitRef}`];
  for (const sub of entry.bullets.slice(0, 6)) {
    lines.push(`  - ${sub}`);
  }
  return lines.join("\n");
}

export function buildReleaseNotesMarkdown({
  version,
  previousTag = "",
  commits = [],
  repo = "sindng-ui/jjdr",
  changelogSection = "",
  customNotes = "",
}) {
  const normVersion = normalizeVersion(version) || "0.0.0";
  const currentTag = `v${normVersion}`;
  const blocks = [`## What's New in ${currentTag}`];

  const cleanCustom = customNotes.trim();
  if (cleanCustom) {
    blocks.push(cleanCustom);
  }

  const cleanChangelog = changelogSection.trim();
  if (cleanChangelog) {
    blocks.push(cleanChangelog);
  }

  const groups = {
    feat: [],
    fix: [],
    improve: [],
    general: [],
    other: [],
  };

  for (const commit of commits) {
    const entry = classifyCommit(commit);
    groups[entry.category].push(entry);
  }

  const sectionDefs = [
    ["feat", "### ✨ 새로운 기능"],
    ["fix", "### 🐛 버그 수정"],
    ["improve", "### ⚡ 성능 & 개선"],
    ["general", "### 📌 주요 변경사항"],
    ["other", "### 📝 기타 변경사항"],
  ];

  let addedCommitSection = false;
  for (const [key, title] of sectionDefs) {
    if (groups[key].length === 0) continue;
    addedCommitSection = true;
    const items = groups[key].map((e) => formatCommitEntry(e, repo)).join("\n");
    blocks.push(`${title}\n${items}`);
  }

  if (!cleanCustom && !cleanChangelog && !addedCommitSection) {
    blocks.push("- 최신 안정성 및 성능 개선 사항이 반영되었습니다.");
  }

  if (previousTag && repo) {
    blocks.push(
      `**Full Changelog**: [${previousTag}...${currentTag}](https://github.com/${repo}/compare/${previousTag}...${currentTag})`
    );
  }

  return blocks.join("\n\n").trim() + "\n";
}

function runGit(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function parseSemverForSort(raw) {
  const norm = normalizeVersion(raw);
  if (!norm) return null;
  const withoutBuild = norm.split("+")[0] || "";
  const dashIdx = withoutBuild.indexOf("-");
  const coreStr = dashIdx === -1 ? withoutBuild : withoutBuild.slice(0, dashIdx);
  const preStr = dashIdx === -1 ? "" : withoutBuild.slice(dashIdx + 1);
  const nums = coreStr.split(".");
  if (nums.length < 2 || nums.length > 3) return null;
  const major = Number(nums[0]);
  const minor = Number(nums[1]);
  const patch = nums.length === 3 ? Number(nums[2]) : 0;
  if (![major, minor, patch].every((n) => Number.isInteger(n) && n >= 0)) {
    return null;
  }
  const prerelease = preStr
    ? preStr.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return { major, minor, patch, prerelease };
}

export function compareSemverStrings(a, b) {
  const pa = parseSemverForSort(a);
  const pb = parseSemverForSort(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return String(x).localeCompare(String(y));
  }
  return 0;
}

/**
 * Pick the comparison base tag for release notes:
 * - Stable releases compare against the latest strictly older *stable* tag so all
 *   beta iteration commits are included in the final What's New notes.
 * - Prerelease builds compare against the latest strictly older tag (stable or beta).
 */
export function selectPreviousReleaseTag(currentVersion, tags = []) {
  const currentNorm = normalizeVersion(currentVersion);
  const currentTag = `v${currentNorm}`;
  const currentIsPrerelease = currentNorm.includes("-");

  const candidates = tags
    .map((t) => String(t || "").trim())
    .filter((t) => {
      if (!t || t === currentTag) return false;
      const norm = normalizeVersion(t);
      if (!parseSemverForSort(norm)) return false;
      if (!currentIsPrerelease && norm.includes("-")) return false;
      return compareSemverStrings(norm, currentNorm) < 0;
    });

  candidates.sort((a, b) => compareSemverStrings(b, a));
  return candidates[0] ?? "";
}

export function findPreviousReleaseTag(currentVersion) {
  const rawTags = runGit(["tag", "--list", "v*"]);
  if (!rawTags) return "";
  const tags = rawTags
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean);
  return selectPreviousReleaseTag(currentVersion, tags);
}

export function collectCommitsSinceTag(previousTag) {
  const format = `--format=%H${FIELD_SEP}%h${FIELD_SEP}%s${FIELD_SEP}%b${RECORD_SEP}`;
  const range = previousTag ? `${previousTag}..HEAD` : "HEAD";
  const raw = runGit(["log", range, "--no-merges", format]);
  const commits = parseGitLogOutput(raw);
  if (commits.length > 0) return commits;

  // Fallback when tag already points to HEAD (e.g. manual re-run)
  const fallbackRaw = runGit(["log", "-n", "1", "--no-merges", format]);
  return parseGitLogOutput(fallbackRaw);
}

function writeGithubOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) {
    throw new Error("GITHUB_OUTPUT environment variable is not set.");
  }
  const delimiter = `JJDR_NOTES_EOF_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  const payload = `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
  fs.appendFileSync(outputPath, payload, "utf8");
}

function parseCliArgs(argv) {
  const map = new Map();
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eqIdx = raw.indexOf("=");
    if (eqIdx === -1) {
      map.set(raw.slice(2), "true");
    } else {
      map.set(raw.slice(2, eqIdx), raw.slice(eqIdx + 1));
    }
  }
  return map;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const pkgPath = path.resolve(process.cwd(), "package.json");
  const pkgVersion = fs.existsSync(pkgPath)
    ? JSON.parse(fs.readFileSync(pkgPath, "utf8")).version
    : "0.0.0";

  const version = args.get("version") || pkgVersion;
  const repo =
    args.get("repo") || process.env.GITHUB_REPOSITORY || "sindng-ui/jjdr";
  const customNotes =
    args.get("custom-notes") || process.env.CUSTOM_NOTES || "";

  const changelogPath = path.resolve(process.cwd(), "CHANGELOG.md");
  const changelogSection = fs.existsSync(changelogPath)
    ? extractChangelogSection(fs.readFileSync(changelogPath, "utf8"), version)
    : "";

  const previousTag = args.get("from-tag") ?? findPreviousReleaseTag(version);
  const commits = collectCommitsSinceTag(previousTag);

  const markdown = buildReleaseNotesMarkdown({
    version,
    previousTag,
    commits,
    repo,
    changelogSection,
    customNotes,
  });

  const outFile = args.get("output");
  if (outFile) {
    fs.writeFileSync(path.resolve(process.cwd(), outFile), markdown, "utf8");
  }

  const ghOutName = args.get("github-output");
  if (ghOutName) {
    writeGithubOutput(ghOutName, markdown);
  }

  process.stdout.write(markdown);
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main();
}
