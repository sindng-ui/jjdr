import { useEffect, useRef } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { warmProjectFileIndex } from "../services/tauriBridge";
import { normalizePath } from "../workers/dashboardLogic";

/**
 * Quietly warms the Rust backend's shared Base + Delta file index ONLY for
 * projects/worktrees the user has actually focused, debounced so rapid
 * keyboard navigation never wastes CPU or touches the UI thread.
 */
export function useFileIndexWarmup() {
  const lastWarmedRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let prevHydrated = useAppStore.getState().hydrated;
    let prevCardKey = useUiStore.getState().selectedCardKey;
    let prevProjId = useUiStore.getState().selectedProjectId;

    const scheduleWarmup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (!prevHydrated) return;
      if (useAppStore.getState().settings.app_mode === "review_only") return;

      let projectId: string | null = null;
      let worktreePath: string | null = null;

      if (prevCardKey && prevCardKey.startsWith("wt::")) {
        const rest = prevCardKey.slice(4);
        const sepIdx = rest.indexOf("::");
        if (sepIdx > 0) {
          projectId = rest.slice(0, sepIdx);
          const normPath = rest.slice(sepIdx + 2);
          const wts = useAppStore.getState().worktreesByProject[projectId] ?? [];
          const match = wts.find((w) => normalizePath(w.path) === normPath);
          worktreePath = match?.path ?? null;
        }
      } else if (prevProjId) {
        projectId = prevProjId;
      }

      if (!projectId) return;

      const dedupeKey = `${projectId}::${worktreePath ? normalizePath(worktreePath) : "base"}`;
      const prevMs = lastWarmedRef.current.get(dedupeKey) ?? 0;
      if (Date.now() - prevMs < 20_000) {
        return;
      }

      const targetProj = projectId;
      const targetWt = worktreePath;
      timer = setTimeout(() => {
        timer = null;
        if (lastWarmedRef.current.size >= 200) {
          const oldest = lastWarmedRef.current.keys().next().value;
          if (oldest !== undefined) lastWarmedRef.current.delete(oldest);
        }
        lastWarmedRef.current.set(dedupeKey, Date.now());
        void warmProjectFileIndex(targetProj, targetWt).catch(() => {});
      }, 1_200);
    };

    scheduleWarmup();

    const unsubApp = useAppStore.subscribe((s) => {
      if (s.hydrated !== prevHydrated) {
        prevHydrated = s.hydrated;
        scheduleWarmup();
      }
    });
    const unsubUi = useUiStore.subscribe((s) => {
      if (
        s.selectedCardKey !== prevCardKey ||
        s.selectedProjectId !== prevProjId
      ) {
        prevCardKey = s.selectedCardKey;
        prevProjId = s.selectedProjectId;
        scheduleWarmup();
      }
    });

    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubApp();
      unsubUi();
    };
  }, []);
}
