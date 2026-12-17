import { create } from "zustand";

export type ReviewOnlyFilter = "all" | "outgoing" | "incoming";

export interface ReviewTerminalTarget {
  requestId: string;
  address: string;
}

interface ReviewOnlyUiState {
  reviewTerminalTarget: ReviewTerminalTarget | null;
  reviewOnlySettingsOpen: boolean;
  dashboardFilter: ReviewOnlyFilter;
  partialWindowApplied: boolean;
  openReviewTerminal: (requestId: string, address: string) => void;
  closeReviewTerminal: () => void;
  setReviewOnlySettingsOpen: (open: boolean) => void;
  setDashboardFilter: (filter: ReviewOnlyFilter) => void;
  setPartialWindowApplied: (applied: boolean) => void;
  resetReviewOnlyUi: () => void;
}

/**
 * Isolated lightweight UI store for Review-Only Mode so `useUiStore` stays slim and
 * Full Mode never subscribes to Review-Only terminal/filter/settings state.
 */
export const useReviewOnlyUiStore = create<ReviewOnlyUiState>((set) => ({
  reviewTerminalTarget: null,
  reviewOnlySettingsOpen: false,
  dashboardFilter: "all",
  partialWindowApplied: false,
  openReviewTerminal: (requestId, address) =>
    set({
      reviewTerminalTarget: { requestId, address },
    }),
  closeReviewTerminal: () =>
    set((s) =>
      s.reviewTerminalTarget === null ? s : { reviewTerminalTarget: null }
    ),
  setReviewOnlySettingsOpen: (reviewOnlySettingsOpen) =>
    set((s) =>
      s.reviewOnlySettingsOpen === reviewOnlySettingsOpen
        ? s
        : { reviewOnlySettingsOpen }
    ),
  setDashboardFilter: (dashboardFilter) =>
    set((s) =>
      s.dashboardFilter === dashboardFilter ? s : { dashboardFilter }
    ),
  setPartialWindowApplied: (partialWindowApplied) =>
    set((s) =>
      s.partialWindowApplied === partialWindowApplied
        ? s
        : { partialWindowApplied }
    ),
  resetReviewOnlyUi: () =>
    set({
      reviewTerminalTarget: null,
      reviewOnlySettingsOpen: false,
      dashboardFilter: "all",
      partialWindowApplied: false,
    }),
}));
