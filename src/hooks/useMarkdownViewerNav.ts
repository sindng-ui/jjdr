import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore, type MarkdownViewerTarget } from "../store/useUiStore";
import { openExternalUrl, readTextFile } from "../services/tauriBridge";
import {
  classifyMarkdownHref,
  computeRelativeDisplayPath,
  pushMarkdownNavHistory,
  type MarkdownNavEntry,
} from "../utils/markdownLinkResolver";
import { recordRecentFile } from "../utils/quickOpenMode";

interface UseMarkdownViewerNavParams {
  target: MarkdownViewerTarget | null;
  renderedHtml: string;
  rendering: boolean;
  scrollBodyRef: React.RefObject<HTMLDivElement | null>;
  jumpToHeadingId: (rawId: string) => void;
}

/**
 * Manages bounded Back/Forward navigation history (max 40), scroll/heading restoration,
 * and safe non-navigating link resolution for `MarkdownViewerModal`.
 */
export function useMarkdownViewerNav({
  target,
  renderedHtml,
  rendering,
  scrollBodyRef,
  jumpToHeadingId,
}: UseMarkdownViewerNavParams) {
  const navHistoryRef = useRef<{ stack: MarkdownNavEntry[]; index: number }>({
    stack: [],
    index: -1,
  });
  const navigatingViaHistoryRef = useRef(false);
  const pendingHeadingRef = useRef<string | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);
  const lastRenderedPathRef = useRef<string | null>(null);
  const [navCaps, setNavCaps] = useState({ canBack: false, canForward: false });

  const syncNavCaps = useCallback(() => {
    const { stack, index } = navHistoryRef.current;
    const canBack = index > 0;
    const canForward = index >= 0 && index < stack.length - 1;
    setNavCaps((prev) =>
      prev.canBack === canBack && prev.canForward === canForward
        ? prev
        : { canBack, canForward }
    );
  }, []);

  useEffect(() => {
    if (!target) {
      navHistoryRef.current = { stack: [], index: -1 };
      navigatingViaHistoryRef.current = false;
      pendingHeadingRef.current = null;
      pendingScrollTopRef.current = null;
      lastRenderedPathRef.current = null;
      syncNavCaps();
      return;
    }

    if (navigatingViaHistoryRef.current) {
      navigatingViaHistoryRef.current = false;
      return;
    }

    const cur = navHistoryRef.current;
    const curTop = cur.index >= 0 ? cur.stack[cur.index] : null;
    const samePath =
      curTop &&
      curTop.target.absolutePath.toLowerCase() === target.absolutePath.toLowerCase();
    if (!samePath) {
      if (curTop && scrollBodyRef.current) {
        curTop.scrollTop = scrollBodyRef.current.scrollTop;
      }
      navHistoryRef.current = pushMarkdownNavHistory(cur.stack, cur.index, {
        target,
        scrollTop: 0,
      });
      syncNavCaps();
    }
  }, [target, scrollBodyRef, syncNavCaps]);

  const goHistory = useCallback(
    (delta: -1 | 1) => {
      const cur = navHistoryRef.current;
      const nextIdx = cur.index + delta;
      if (nextIdx < 0 || nextIdx >= cur.stack.length) return;
      if (cur.index >= 0 && cur.stack[cur.index] && scrollBodyRef.current) {
        cur.stack[cur.index].scrollTop = scrollBodyRef.current.scrollTop;
      }
      cur.index = nextIdx;
      const nextEntry = cur.stack[nextIdx];
      navigatingViaHistoryRef.current = true;
      pendingHeadingRef.current = null;
      pendingScrollTopRef.current = nextEntry.scrollTop;
      syncNavCaps();
      useUiStore.getState().setMarkdownViewerTarget(nextEntry.target);
    },
    [scrollBodyRef, syncNavCaps]
  );

  // Restore scroll position or jump to pending heading after a linked/history document renders
  useEffect(() => {
    if (!target || rendering || !renderedHtml) return;
    const isNewDoc = lastRenderedPathRef.current !== target.absolutePath;
    lastRenderedPathRef.current = target.absolutePath;

    const heading = pendingHeadingRef.current;
    if (heading) {
      pendingHeadingRef.current = null;
      pendingScrollTopRef.current = null;
      requestAnimationFrame(() => jumpToHeadingId(heading));
      return;
    }
    const restoreTop = pendingScrollTopRef.current;
    if (restoreTop !== null) {
      pendingScrollTopRef.current = null;
      requestAnimationFrame(() => {
        if (scrollBodyRef.current) {
          scrollBodyRef.current.scrollTop = restoreTop;
        }
      });
      return;
    }
    if (isNewDoc && scrollBodyRef.current) {
      scrollBodyRef.current.scrollTop = 0;
    }
  }, [target, rendering, renderedHtml, scrollBodyRef, jumpToHeadingId]);

  const handleAnchorLink = useCallback(
    (href: string) => {
      if (!target) return;
      const action = classifyMarkdownHref(href, target.absolutePath, target.rootPath);
      if (action.kind === "noop") return;
      if (action.kind === "blocked") {
        useUiStore.getState().showToast(action.reason, "info", 2400);
        return;
      }
      if (action.kind === "anchor") {
        jumpToHeadingId(action.headingId);
        return;
      }
      if (action.kind === "external") {
        void openExternalUrl(action.url).catch((err) =>
          useUiStore.getState().showToast(String(err), "error")
        );
        return;
      }

      // Probe candidate local paths via readTextFile without letting WebView2 navigate
      void (async () => {
        let resolvedPath: string | null = null;
        for (const candidate of action.candidatePaths) {
          try {
            await readTextFile(candidate);
            resolvedPath = candidate;
            break;
          } catch {
            // Try next candidate fallback (e.g. repo root)
          }
        }
        if (!resolvedPath) {
          useUiStore
            .getState()
            .showToast(`링크된 파일을 열 수 없습니다: ${href}`, "info", 2600);
          return;
        }

        const projects = useAppStore.getState().projects;
        const normRoot = target.rootPath.replace(/\\/g, "/").toLowerCase();
        const matchedProject =
          projects.find(
            (p) => p.repo_path.replace(/\\/g, "/").toLowerCase() === normRoot
          ) ??
          projects.find((p) => p.name === target.projectName) ??
          null;
        const relativePath = computeRelativeDisplayPath(resolvedPath, target.rootPath);

        if (matchedProject && relativePath) {
          recordRecentFile({
            projectId: matchedProject.id,
            rootPath: target.rootPath,
            relativePath,
          });
        }

        if (action.isMarkdown) {
          if (
            resolvedPath.toLowerCase() === target.absolutePath.toLowerCase() &&
            action.headingId
          ) {
            jumpToHeadingId(action.headingId);
            return;
          }
          pendingHeadingRef.current = action.headingId ?? null;
          pendingScrollTopRef.current = null;
          useUiStore.getState().setMarkdownViewerTarget({
            absolutePath: resolvedPath,
            relativePath: relativePath || resolvedPath,
            projectName: target.projectName,
            rootPath: target.rootPath,
          });
        } else {
          useUiStore.getState().setCodeViewerTarget({
            absolutePath: resolvedPath,
            relativePath: relativePath || resolvedPath,
            projectName: target.projectName,
            rootPath: target.rootPath,
            projectId: matchedProject?.id,
            repoPath: matchedProject?.repo_path,
            initialLine: action.initialLine,
          });
        }
      })();
    },
    [target, jumpToHeadingId]
  );

  return {
    canBack: navCaps.canBack,
    canForward: navCaps.canForward,
    goHistory,
    handleAnchorLink,
  };
}
