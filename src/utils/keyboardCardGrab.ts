import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import { normalizePath } from "../workers/dashboardLogic";
import type { NavDirection } from "./spatialNav";
import { swapIds } from "../hooks/usePointerReorder";
import { readBoardCardNodes, type DomBoardCardNode } from "./shortcutActions";

/**
 * Keyboard card grab-and-swap (Ctrl+Shift+Alt+Arrow):
 * Uses zero-reflow 1D node stepping within the same project and commits on modifier release.
 */
export function stepKeyboardCardGrab(dir: NavDirection): boolean {
  const ui = useUiStore.getState();
  if (ui.viewMode !== "radar") return false;

  const allCards = readBoardCardNodes();
  if (allCards.length === 0) return false;

  const step = dir === "down" || dir === "right" ? 1 : -1;
  const pickNeighbor = (
    projectCards: DomBoardCardNode[],
    currentKey: string
  ): DomBoardCardNode | null => {
    const idx = projectCards.findIndex((c) => c.key === currentKey);
    if (idx === -1) return projectCards[0] ?? null;
    const nextIdx = idx + step;
    if (nextIdx < 0 || nextIdx >= projectCards.length) return null;
    return projectCards[nextIdx] ?? null;
  };

  const existing = ui.cardGrabState;

  if (!existing) {
    const source =
      allCards.find((c) => c.key === ui.selectedCardKey) ?? allCards[0] ?? null;
    if (!source || !source.projectId || !source.worktreePath || source.unreorderable) {
      return false;
    }

    const projectCards = allCards.filter(
      (c) =>
        c.projectId === source.projectId &&
        Boolean(c.worktreePath) &&
        !c.unreorderable
    );
    if (projectCards.length <= 1) return false;

    const target = pickNeighbor(projectCards, source.key) ?? source;

    ui.setCardGrabState({
      projectId: source.projectId,
      sourceKey: source.key,
      sourceNormPath: normalizePath(source.worktreePath),
      targetKey: target.key,
      targetNormPath: normalizePath(target.worktreePath!),
    });
    target.el.scrollIntoView({ block: "nearest", behavior: "auto" });
    return true;
  }

  const projectCards = allCards.filter(
    (c) =>
      c.projectId === existing.projectId &&
      Boolean(c.worktreePath) &&
      !c.unreorderable
  );
  if (projectCards.length <= 1) return false;

  const target = pickNeighbor(projectCards, existing.targetKey);
  if (!target || !target.worktreePath) return true;

  ui.setCardGrabState({
    ...existing,
    targetKey: target.key,
    targetNormPath: normalizePath(target.worktreePath),
  });
  target.el.scrollIntoView({ block: "nearest", behavior: "auto" });
  return true;
}

/**
 * Commit the 1:1 card swap when the user releases Ctrl/Shift/Alt after keyboard grabbing.
 */
export function commitKeyboardCardGrab(): boolean {
  const ui = useUiStore.getState();
  const grab = ui.cardGrabState;
  if (!grab) return false;

  ui.setCardGrabState(null);

  if (grab.sourceNormPath === grab.targetNormPath) {
    return false;
  }

  const app = useAppStore.getState();
  const lane = app.computed.matrixLanes.find(
    (l) => l.project.id === grab.projectId
  );
  if (!lane) return false;

  const currentNormPaths = lane.cells.map((c) =>
    normalizePath(c.worktree.path)
  );
  const swapped = swapIds(
    currentNormPaths,
    grab.sourceNormPath,
    grab.targetNormPath
  );
  app.setProjectWorktreeOrder(grab.projectId, swapped);
  ui.setSelectedCardKey(grab.sourceKey);
  ui.showToast("카드 위치 1:1 교환됨", "success", 1300);
  return true;
}

export function cancelKeyboardCardGrab() {
  if (useUiStore.getState().cardGrabState) {
    useUiStore.getState().setCardGrabState(null);
  }
}
