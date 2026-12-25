import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function walkFiles(dirRel: string, extensions: Set<string>): string[] {
  const start = path.join(ROOT, dirRel);
  if (!fs.existsSync(start)) return [];
  const out: string[] = [];
  const stack = [start];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "target"
      ) {
        continue;
      }
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (extensions.has(path.extname(entry.name))) {
        out.push(full);
      }
    }
  }
  return out;
}

function relPath(absPath: string): string {
  return path.relative(ROOT, absPath).replace(/\\/g, "/");
}

function readUtf8(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const WHOLE_COLLECTION_PATTERNS: RegExp[] = [
  /useAppStore\s*\(\s*\(?\s*([a-zA-Z0-9_]+)\s*\)?\s*=>\s*\1\.(?:computed\.allSessions|terminals|previews)\b(?![.[])/,
  /useAppStore\s*\(\s*\(?\s*([a-zA-Z0-9_]+)\s*\)?\s*=>\s*\{\s*return\s+\1\.(?:computed\.allSessions|terminals|previews)\b(?![.[])/,
  /useAppStore\s*\(\s*\(\s*\{\s*(?:terminals|previews)\s*\}\s*\)\s*=>\s*(?:terminals|previews)\b/,
];

function hasWholeCollectionSubscription(source: string): boolean {
  return WHOLE_COLLECTION_PATTERNS.some((re) => re.test(source));
}

describe("JJDR Performance Contracts (Static Architecture Guardrails)", () => {
  it("enforces Zero-Blur across all frontend styles, components, hooks, and utils", () => {
    const files = walkFiles("src", new Set([".ts", ".tsx", ".css"])).filter(
      (f) => !relPath(f).endsWith("performanceContracts.test.ts")
    );
    const violations: string[] = [];
    // Catch CSS backdrop-filter/backdropFilter, filter: blur(...), drop-shadow(...), and Tailwind backdrop-blur / blur-{size} / drop-shadow utilities
    // without flagging DOM element `.blur()` method calls.
    const blurPattern =
      /\bbackdrop-blur\b|backdrop-filter\s*:|backdropFilter\s*:|filter\s*:\s*(?:blur|drop-shadow)\s*\(|(?<![.\w-])blur-(?:xs|sm|md|lg|xl|2xl|3xl|\[)|(?<![.\w-])drop-shadow(?:-(?:sm|md|lg|xl|2xl|\[)|\b)/i;

    for (const file of files) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      if (blurPattern.test(code)) {
        violations.push(relPath(file));
      }
    }

    expect(violations).toEqual([]);
  });

  it("enforces strict 900-line ceiling on every frontend and Rust source file", () => {
    const feFiles = walkFiles("src", new Set([".ts", ".tsx", ".css"]));
    const rsFiles = walkFiles("src-tauri/src", new Set([".rs"]));
    const violations: string[] = [];

    for (const file of [...feFiles, ...rsFiles]) {
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).length;
      if (lines > 900) {
        violations.push(`${relPath(file)} (${lines} lines)`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("forbids whole-map non-atomic store subscriptions in always-live UI views, hooks, and App.tsx", () => {
    const strictDirs = [
      "src/components/board",
      "src/components/attention",
      "src/components/terminal",
      "src/components/layout",
      "src/components/shared",
      "src/components/zen",
      "src/components/rail",
      "src/components/reviewOnly",
      "src/components/overlay",
      "src/components/flow",
      "src/hooks",
    ];
    const targetFiles = [
      ...strictDirs.flatMap((dir) => walkFiles(dir, new Set([".ts", ".tsx"]))),
      path.join(ROOT, "src/App.tsx"),
    ];
    const violations: string[] = [];

    for (const file of targetFiles) {
      const text = stripComments(fs.readFileSync(file, "utf8"));
      if (hasWholeCollectionSubscription(text)) {
        violations.push(relPath(file));
      }
    }

    expect(violations).toEqual([]);
  });

  it("ratchets modal/team whole-collection subscriptions to known lazy modals only", () => {
    const allowedFiles = new Set([
      "src/components/modals/CommandPalette.tsx",
      "src/components/modals/WorkspaceSearchModal.tsx",
    ]);
    const unexpected: string[] = [];

    for (const dir of ["src/components/modals", "src/components/team"]) {
      for (const file of walkFiles(dir, new Set([".ts", ".tsx"]))) {
        const rel = relPath(file);
        const text = stripComments(fs.readFileSync(file, "utf8"));
        if (hasWholeCollectionSubscription(text) && !allowedFiles.has(rel)) {
          unexpected.push(rel);
        }
      }
    }

    expect(unexpected).toEqual([]);
  });

  it("keeps FE performanceSettings.ts and Rust projects.rs constants 1:1 aligned without oversized scrollback hardcodes", () => {
    const fe = readUtf8("src/utils/performanceSettings.ts");
    const rs = readUtf8("src-tauri/src/store/projects.rs");
    const xtermHook = stripComments(readUtf8("src/hooks/useXtermSession.ts"));
    const attachRs = stripComments(readUtf8("src-tauri/src/commands/attach.rs"));

    const extractNum = (src: string, name: string): number => {
      const m = src.match(new RegExp(`${name}[^=]*=\\s*([0-9_]+)`));
      expect(m, `Missing constant ${name}`).not.toBeNull();
      return Number(m![1].replace(/_/g, ""));
    };

    const keys = [
      "DEFAULT_TERMINAL_SCROLLBACK_LINES",
      "MIN_TERMINAL_SCROLLBACK_LINES",
      "MAX_TERMINAL_SCROLLBACK_LINES",
      "DEFAULT_ATTACH_HISTORY_LINES",
      "MIN_ATTACH_HISTORY_LINES",
      "MAX_ATTACH_HISTORY_LINES",
    ];
    for (const key of keys) {
      const feVal = extractNum(fe, key);
      const rsKey = key.replace(
        "ATTACH_HISTORY_LINES",
        "TERMINAL_ATTACH_HISTORY_LINES"
      );
      const rsVal = extractNum(rs, rsKey);
      expect(feVal, `FE/BE mismatch for ${key}`).toBe(rsVal);
    }

    // Prevent regression to unbounded 100k scrollback or hardcoded 20k attach history literals
    expect(xtermHook).not.toMatch(/scrollback\s*:\s*(?:60|80|100)[_,]?000/);
    expect(attachRs).not.toMatch(/pub\s+const\s+ATTACH_HISTORY_LINES[^=]*=\s*20[_,]?000/);
  });

  it("verifies backend preview line cap, finished-terminal GC, BG polling backoff, wake cooldown, and sync debounces", () => {
    const stateGcRs = readUtf8("src-tauri/src/herdr/state_gc.rs");
    const workerSync = readUtf8("src/hooks/useDashboardWorkerSync.ts");
    const herdrSync = readUtf8("src/hooks/useHerdrSync.ts");

    const previewLinesMatch = stateGcRs.match(
      /PREVIEW_READ_LINES\s*:\s*u32\s*=\s*([0-9_]+)/
    );
    expect(previewLinesMatch).not.toBeNull();
    expect(Number(previewLinesMatch![1].replace(/_/g, ""))).toBeLessThanOrEqual(
      150
    );
    expect(stateGcRs).toContain("should_skip_unchanged_screen");

    const fgSecs = Number(
      stateGcRs.match(/FG_SYNC_INTERVAL_SECS\s*:\s*u64\s*=\s*([0-9_]+)/)![1]
    );
    const bgSecs = Number(
      stateGcRs.match(/BG_SYNC_INTERVAL_SECS\s*:\s*u64\s*=\s*([0-9_]+)/)![1]
    );
    expect(bgSecs).toBeGreaterThanOrEqual(fgSecs * 3);

    const wakeCooldownMatch = stateGcRs.match(
      /BG_WAKE_MIN_COOLDOWN_MS\s*:\s*u64\s*=\s*([0-9_]+)/
    );
    expect(wakeCooldownMatch).not.toBeNull();
    expect(
      Number(wakeCooldownMatch![1].replace(/_/g, ""))
    ).toBeGreaterThanOrEqual(2_000);

    expect(stateGcRs).toMatch(/FINISHED_TERMINAL_RETENTION_MS/);

    const uiDebounce = Number(
      workerSync.match(/UI_STATE_SAVE_DEBOUNCE_MS\s*=\s*([0-9_]+)/)![1].replace(/_/g, "")
    );
    expect(uiDebounce).toBeGreaterThanOrEqual(1500);

    const wtCooldown = Number(
      herdrSync.match(/WORKTREE_REFRESH_COOLDOWN_MS\s*=\s*([0-9_]+)/)![1].replace(/_/g, "")
    );
    expect(wtCooldown).toBeGreaterThanOrEqual(10_000);
  });

  it("ensures every infinite CSS and Tailwind animation in the main window is paused under [data-jjdr-idle='true']", () => {
    const cssFiles = walkFiles("src", new Set([".css"]));
    const tsxFiles = walkFiles("src", new Set([".ts", ".tsx"])).filter(
      (f) => !relPath(f).endsWith("performanceContracts.test.ts")
    );
    const allowedOverlayOnly = new Set([".jjdr-overlay-beacon"]);
    const infiniteClasses = new Set<string>();
    const pausedClasses = new Set<string>();

    for (const file of cssFiles) {
      const css = stripComments(fs.readFileSync(file, "utf8"));

      // Collect selectors declaring an infinite animation (shorthand or longhand)
      const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
      let match: RegExpExecArray | null;
      while ((match = ruleRe.exec(css)) !== null) {
        const selector = match[1].trim();
        const body = match[2];
        const isInfinite =
          /animation\s*:[^;]*\binfinite\b/i.test(body) ||
          /animation-iteration-count\s*:\s*infinite\b/i.test(body);
        if (isInfinite) {
          for (const cls of selector.match(/\.[a-zA-Z0-9_-]+/g) ?? []) {
            infiniteClasses.add(cls);
          }
        }
        if (
          selector.includes('data-jjdr-idle="true"') &&
          /animation-play-state\s*:\s*paused/i.test(body)
        ) {
          for (const cls of selector.match(/\.[a-zA-Z0-9_-]+/g) ?? []) {
            pausedClasses.add(cls);
          }
        }
      }
    }

    // Also ensure any Tailwind built-in infinite animation utilities used in TS/TSX are paused
    const tailwindInfiniteRe = /\b(animate-(?:spin|pulse|bounce|ping))\b/g;
    for (const file of tsxFiles) {
      const code = stripComments(fs.readFileSync(file, "utf8"));
      let m: RegExpExecArray | null;
      while ((m = tailwindInfiniteRe.exec(code)) !== null) {
        infiniteClasses.add(`.${m[1]}`);
      }
    }

    expect(infiniteClasses.size).toBeGreaterThan(0);
    const uncovered = [...infiniteClasses].filter(
      (cls) => !pausedClasses.has(cls) && !allowedOverlayOnly.has(cls)
    );
    expect(uncovered).toEqual([]);
  });

  it("enforces ADE-Zero-Impact: always-live ADE surfaces must not statically import code-intel/search/modal bridges", () => {
    const adeDirs = [
      "src/components/zen",
      "src/components/board",
      "src/components/attention",
      "src/components/rail",
      "src/components/terminal",
      "src/components/flow",
    ];
    const forbiddenImportRe =
      /^\s*import\s+[\s\S]*?\bfrom\s+["'][^"']*(?:tauriSymbolSearchBridge|CodeViewerModal|QuickFileModal|WorkspaceSearchModal|ShortcutGuideModal)["']/m;
    const violations: string[] = [];

    for (const dir of adeDirs) {
      for (const file of walkFiles(dir, new Set([".ts", ".tsx"]))) {
        if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
        const code = stripComments(fs.readFileSync(file, "utf8"));
        if (forbiddenImportRe.test(code)) {
          violations.push(relPath(file));
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids `.liveDigest ??` fallback (must check `!== undefined` to preserve empty-string digests)", () => {
    const violations: string[] = [];
    for (const file of walkFiles("src", new Set([".ts", ".tsx"]))) {
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      const code = stripComments(fs.readFileSync(file, "utf8"));
      if (/\.liveDigest\s*\?\?/.test(code)) {
        violations.push(relPath(file));
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids raw synchronous `std::process::Command::new(\"git\")` in Rust commands/, symbols/, and flow/ production code (must use async semaphore git)", () => {
    const dirs = [
      "src-tauri/src/commands",
      "src-tauri/src/symbols",
      "src-tauri/src/flow",
    ];
    const violations: string[] = [];
    for (const dir of dirs) {
      for (const file of walkFiles(dir, new Set([".rs"]))) {
        if (file.endsWith("_tests.rs") || file.endsWith("tests.rs")) continue;
        const raw = fs.readFileSync(file, "utf8");
        const prodOnly = raw.split(/\n#\[cfg\(test\)\]/)[0] ?? raw;
        const code = stripComments(prodOnly);
        if (/std::process::Command::new\(\s*"git"\s*\)/.test(code)) {
          violations.push(relPath(file));
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("enforces tearing-free disabled snapshot in useRelativeTimeTick.ts", () => {
    const code = stripComments(readUtf8("src/hooks/useRelativeTimeTick.ts"));
    expect(code).toMatch(/DISABLED_SNAPSHOT\s*=\s*\(\s*\)\s*=>\s*0/);
    expect(code).not.toMatch(/DISABLED_SNAPSHOT\s*=\s*\(\s*\)\s*=>\s*Date\.now\(\)/);
    const hookBody = code.slice(code.indexOf("export function useRelativeTimeTick"));
    expect(hookBody).not.toContain("Date.now()");
  });

  it("enforces lazy App loading in main.tsx so overlay window never imports main bundle eagerly", () => {
    const code = stripComments(readUtf8("src/main.tsx"));
    expect(code).toMatch(/lazy\s*\(\s*\(\s*\)\s*=>\s*import\(\s*["']\.\/App["']\s*\)/);
    expect(code).not.toMatch(/^\s*import\s+App\s+from\s+["']\.\/App["']/m);
  });

  it("enforces monitor-off/locked guard in Rust overlay.rs", () => {
    const code = stripComments(readUtf8("src-tauri/src/commands/overlay.rs"));
    expect(code).toContain("is_display_off_or_locked()");
  });

  it("enforces timeout and kill_on_drop(true) in Rust git/inspect.rs run_git", () => {
    const code = stripComments(readUtf8("src-tauri/src/git/inspect.rs"));
    expect(code).toMatch(/tokio::time::timeout|timeout\(/);
    expect(code).toContain("kill_on_drop(true)");
  });
});
