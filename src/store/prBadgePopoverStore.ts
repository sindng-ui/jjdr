import { create } from "zustand";

export interface WorktreePrPopoverTarget {
  x: number;
  y: number;
  projectId: string;
  projectName: string;
  worktreePath: string;
  branch: string;
}

interface PrBadgePopoverState {
  target: WorktreePrPopoverTarget | null;
  open: (target: WorktreePrPopoverTarget) => void;
  close: () => void;
}

export const usePrBadgePopoverStore = create<PrBadgePopoverState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set((s) => (s.target ? { target: null } : s)),
}));
