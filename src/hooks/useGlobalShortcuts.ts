import { useEffect } from "react";
import { useAppStore } from "../store/useAppStore";
import { useReviewOnlyUiStore } from "../store/reviewOnlyUiStore";
import { useUiStore } from "../store/useUiStore";
import {
  listAuthoredTeamReviews,
  listAutoReviewJobs,
  pollGithubReviewsNow,
  setUiZoom,
  windowToggleMaximize,
} from "../services/tauriBridge";
import { resolveTeamReviewRole } from "../utils/teamSettings";
import { hasBlockingModalOpen } from "../utils/modalGuard";
import { usePrBadgePopoverStore } from "../store/prBadgePopoverStore";
import { handleCodeIntelligenceGlobalShortcut } from "../utils/codeShortcutHelpers";
import { handleGlobalEscapeKey } from "../utils/escapeCascade";
import { openWorktreeInVscode } from "../utils/openWorktreeVscode";
import { toggleCompanionWindowMode } from "../services/tauriCompanionBridge";
import {
  DEFAULT_UI_ZOOM,
  formatUiZoomPercent,
  stepUiZoom,
} from "../utils/uiZoom";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  stepTerminalFontSize,
} from "../utils/terminalFont";
import type { NavDirection } from "../utils/spatialNav";
import {
  cancelKeyboardCardGrab,
  commitKeyboardCardGrab,
  cycleCurrentWorktreeTab,
  jumpToNextActionable,
  moveQueueSelection,
  moveRadarSpatial,
  openAiLauncherForAttachedWorktree,
  openContextMenuForSelectedCard,
  openOrLaunchCard,
  readBoardCardNodes,
  selectRadarProjectByIndex,
  spawnShellTabInAttachedWorktree,
  stepKeyboardCardGrab,
  switchSplitTerminalFocus,
  toggleActiveTabSplit,
  toggleSelectedTerminal,
} from "../utils/shortcutActions";

export { jumpToNextActionable };

export function useGlobalShortcuts() {
  useEffect(() => {
    const initialZoom = useUiStore.getState().uiZoomFactor;
    if (initialZoom !== DEFAULT_UI_ZOOM) {
      void setUiZoom(initialZoom).catch(() => {});
    }
  }, []);

  useEffect(() => {
    let roSyncInFlight = false;
    const applyZoom = (nextFactor: number, resetLabel?: boolean) => {
      const ui = useUiStore.getState();
      if (nextFactor === ui.uiZoomFactor && !resetLabel) return;
      ui.setUiZoomFactor(nextFactor);
      void setUiZoom(nextFactor).catch(() => {});
      ui.showToast(
        resetLabel
          ? "UI 배율 100% 초기화"
          : `UI 배율 ${formatUiZoomPercent(nextFactor)}`,
        "info",
        1100
      );
    };

    const applyTerminalFontSize = (nextSize: number, resetLabel?: boolean) => {
      const ui = useUiStore.getState();
      if (nextSize === ui.terminalFontSize && !resetLabel) return;
      ui.setTerminalFontSize(nextSize);
      ui.showToast(
        resetLabel
          ? `터미널 폰트 ${DEFAULT_TERMINAL_FONT_SIZE}px 초기화`
          : `터미널 폰트 ${nextSize}px`,
        "info",
        1100
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Never intercept active IME composition events (e.g. Hangul jamo on Windows WebView2)
      if (e.isComposing || e.keyCode === 229) return;
      // 0a. Global UI zoom (Ctrl+=/- /0 WITHOUT Shift) vs Terminal font size (Ctrl+Shift+ / - / 0)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.shiftKey) {
          const ui = useUiStore.getState();
          const hasTermOpen =
            ui.terminalDrawerOpen ||
            Boolean(ui.attachedAddress) ||
            Boolean(useReviewOnlyUiStore.getState().reviewTerminalTarget);
          if (hasTermOpen) {
            if (
              e.key === "+" ||
              e.key === "=" ||
              e.code === "Equal" ||
              e.code === "NumpadAdd"
            ) {
              e.preventDefault();
              e.stopPropagation();
              applyTerminalFontSize(stepTerminalFontSize(ui.terminalFontSize, 1));
              return;
            }
            if (
              e.key === "-" ||
              e.key === "_" ||
              e.code === "Minus" ||
              e.code === "NumpadSubtract"
            ) {
              e.preventDefault();
              e.stopPropagation();
              applyTerminalFontSize(stepTerminalFontSize(ui.terminalFontSize, -1));
              return;
            }
            if (
              e.key === "0" ||
              e.key === ")" ||
              e.code === "Digit0" ||
              e.code === "Numpad0"
            ) {
              e.preventDefault();
              e.stopPropagation();
              applyTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE, true);
              return;
            }
          }
        } else {
          if (
            e.key === "+" ||
            e.key === "=" ||
            e.code === "Equal" ||
            e.code === "NumpadAdd"
          ) {
            e.preventDefault();
            e.stopPropagation();
            applyZoom(stepUiZoom(useUiStore.getState().uiZoomFactor, 1));
            return;
          }
          if (
            e.key === "-" ||
            e.key === "_" ||
            e.code === "Minus" ||
            e.code === "NumpadSubtract"
          ) {
            e.preventDefault();
            e.stopPropagation();
            applyZoom(stepUiZoom(useUiStore.getState().uiZoomFactor, -1));
            return;
          }
          if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") {
            e.preventDefault();
            e.stopPropagation();
            applyZoom(DEFAULT_UI_ZOOM, true);
            return;
          }
        }
      }
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (
        inInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key !== "Escape" &&
        e.key !== "F11"
      ) {
        return;
      }
      const inXterm = target?.closest(".xterm") !== null;
      const ui = useUiStore.getState();

      // Dev / Performance HUD toggle: Ctrl+Shift+Alt+P
      if (
        e.ctrlKey &&
        e.shiftKey &&
        e.altKey &&
        !e.metaKey &&
        e.key.toLowerCase() === "p"
      ) {
        e.preventDefault();
        ui.togglePerfHud();
        return;
      }

      // 0. While the top-most UpdateModal is open, block all app shortcuts (including Escape)
      // so the update prompt can never be dismissed or disrupted accidentally.
      if (ui.updateModalOpen) {
        return;
      }

      // 0a. Review-Only Mode shortcut isolation: block Full-mode nav/dispatch shortcuts and
      // handle compact Review-Only actions cleanly (Ctrl+N, Ctrl+R, Ctrl+,, Esc).
      if (useAppStore.getState().settings.app_mode === "review_only") {
        if (hasBlockingModalOpen(ui)) {
          return;
        }
        const ro = useReviewOnlyUiStore.getState();
        if (e.key === "Escape" && !inXterm) {
          if (ro.reviewTerminalTarget) {
            e.preventDefault();
            e.stopPropagation();
            ro.closeReviewTerminal();
            return;
          }
          if (ro.reviewOnlySettingsOpen) {
            e.preventDefault();
            e.stopPropagation();
            ro.setReviewOnlySettingsOpen(false);
            return;
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !inXterm) {
          const k = e.key.toLowerCase();
          if (!e.shiftKey && k === "n") {
            e.preventDefault();
            e.stopPropagation();
            if (useAppStore.getState().settings.team?.track_outgoing_prs === false) {
              ui.showToast(
                "수신 전용 모드에서는 PR 리뷰 요청이 꺼져 있습니다 (상단 역할에서 변경)",
                "info",
                2200
              );
              return;
            }
            ui.setManualReviewModalOpen(true);
            return;
          }
          if (!e.shiftKey && k === ",") {
            e.preventDefault();
            e.stopPropagation();
            ro.setReviewOnlySettingsOpen(!ro.reviewOnlySettingsOpen);
            return;
          }
          if (k === "r") {
            e.preventDefault();
            e.stopPropagation();
            const forceBypass = e.shiftKey;
            if (!e.repeat && !roSyncInFlight) {
              roSyncInFlight = true;
              void pollGithubReviewsNow(forceBypass)
                .then(async (snap) => {
                  const app = useAppStore.getState();
                  app.setTeamSnapshot(snap);
                  const roleNow = resolveTeamReviewRole(app.settings.team);
                  const [authored, jobs] = await Promise.all([
                    roleNow === "receiving_only"
                      ? Promise.resolve(null)
                      : listAuthoredTeamReviews().catch(() => null),
                    listAutoReviewJobs().catch(() => null),
                  ]);
                  if (authored) app.setAuthoredReviews(authored);
                  if (jobs) app.setAutoReviewJobs(jobs);
                  ui.showToast(
                    forceBypass
                      ? `강제 동기화 완료 (ETag 우회) · 감시 레포 ${snap.watched_repos.length}개`
                      : `GitHub 리뷰 동기화 완료 · 감시 레포 ${snap.watched_repos.length}개`,
                    "info",
                    forceBypass ? 1800 : 1400
                  );
                })
                .catch(() => {})
                .finally(() => {
                  roSyncInFlight = false;
                });
            }
            return;
          }
        }
        return;
      }

      // 0b. Intercept F11 so Windows never locks WebView2 into exclusive fullscreen across monitors
      if (e.key === "F11" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void windowToggleMaximize();
        return;
      }

      // 1. Ctrl+` (Backquote): toggle right terminal pane anywhere
      const isTerminalToggle =
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.code === "Backquote" || e.key === "`");
      if (isTerminalToggle) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void toggleSelectedTerminal(inXterm);
        return;
      }

      // 1b. Ctrl + Shift + Alt + Arrow keys: grab selected worktree card and move target slot (commits 1:1 swap on modifier release)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.altKey) {
        const grabDirMap: Record<string, NavDirection> = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
        };
        const grabDir = grabDirMap[e.key];
        if (grabDir) {
          e.preventDefault();
          e.stopPropagation();
          stepKeyboardCardGrab(grabDir);
          return;
        }
      }

      // 2. Ctrl + Arrow keys (without Shift/Alt): switch card focus, sync right terminal pane, and focus prompt
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const ctrlDirMap: Record<string, NavDirection> = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
        };
        const ctrlDir = ctrlDirMap[e.key];
        if (ctrlDir) {
          e.preventDefault();
          e.stopPropagation();
          if (ui.viewMode === "radar") {
            moveRadarSpatial(ctrlDir, true, true);
          } else if (ui.viewMode === "queue") {
            moveQueueSelection(
              ctrlDir === "down" || ctrlDir === "right" ? 1 : -1,
              true,
              true
            );
          } else if (ui.viewMode === "zen") {
            const isDispatchAssign =
              ui.zenModeTab === "dispatch" &&
              ui.zenDispatchStep === "browse_worker" &&
              !ui.zenHiredSolo &&
              !ui.zenHiringState;
            if (isDispatchAssign && ctrlDir === "up") {
              const dispatchSearchEl = document.querySelector<HTMLInputElement>(
                "[data-jjdr-dispatch-search]"
              );
              if (dispatchSearchEl) {
                dispatchSearchEl.focus();
                dispatchSearchEl.select();
                return;
              }
            }
            if (isDispatchAssign && ctrlDir === "down") {
              const dispatchSearchEl = document.querySelector<HTMLInputElement>(
                "[data-jjdr-dispatch-search]"
              );
              if (dispatchSearchEl) {
                dispatchSearchEl.dispatchEvent(
                  new CustomEvent("jjdr:dispatch-search-close", {
                    detail: { clear: false },
                  })
                );
                dispatchSearchEl.blur();
              }
              requestAnimationFrame(() => {
                useUiStore.getState().requestTerminalFocus();
              });
              return;
            }
            if (ctrlDir === "right" || ctrlDir === "down") {
              ui.requestZenSkip();
            } else if (ctrlDir === "left" || ctrlDir === "up") {
              ui.requestZenPrev();
            }
          }
          return;
        }
      }

      // 3. Secondary Detach shortcuts inside xterm: Ctrl+\ or Alt+Escape
      const isDetachCombo =
        (e.ctrlKey && !e.altKey && (e.key === "\\" || e.code === "Backslash")) ||
        (e.altKey && e.key === "Escape");
      if (isDetachCombo && (ui.terminalDrawerOpen || ui.attachedAddress)) {
        e.preventDefault();
        e.stopPropagation();
        ui.closeTerminalDrawer({
          pinRadarGlance: ui.viewMode === "radar" && !ui.docTerminalSplitMode,
        });
        (document.activeElement as HTMLElement | null)?.blur();
        return;
      }

      // 3a. Alt+Enter: open keyboard-navigable context menu (works inside xterm terminal pane too!)
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        e.key === "Enter" &&
        (!inInput || inXterm) &&
        !ui.commandPaletteOpen &&
        !ui.quickFileOpen &&
        !ui.workspaceSearchOpen &&
        !ui.manualReviewModalOpen &&
        !ui.markdownViewerTarget &&
        !ui.codeViewerTarget &&
        !ui.projectModalProject &&
        !ui.createWorktreeProjectId &&
        !ui.editWorktreeTarget &&
        !ui.launchTarget &&
        !ui.teardownTarget &&
        !(ui.batchTeardownTargets && ui.batchTeardownTargets.length > 0) &&
        !ui.diffTarget &&
        !ui.settingsOpen &&
        !ui.updateModalOpen
      ) {
        if (e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (openContextMenuForSelectedCard()) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      // 3a-2. Alt+Arrow: switch focus between Primary AI and companion split Shell
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight")
      ) {
        const dir =
          e.key === "ArrowUp"
            ? "up"
            : e.key === "ArrowDown"
            ? "down"
            : e.key === "ArrowLeft"
            ? "left"
            : "right";
        if (switchSplitTerminalFocus(dir)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      // 3a-3. Alt+0..9: instant Project Pulse Dock switch in Radar mode
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        /^Digit[0-9]$/.test(e.code) &&
        ui.viewMode === "radar"
      ) {
        const digit = Number(e.code.slice(5));
        if (e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (selectRadarProjectByIndex(digit)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      // 3b. Ctrl+Tab / Ctrl+Shift+Tab: Cycle between AI & Shell tabs inside current worktree
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.key === "Tab" || e.code === "Tab")
      ) {
        if (ui.attachedAddress) {
          e.preventDefault();
          e.stopPropagation();
          cycleCurrentWorktreeTab(e.shiftKey ? -1 : 1);
          return;
        }
      }

      // 3c. Ctrl+Shift+S (Split Shell toggle) / Ctrl+Shift+T (+Shell tab) / Ctrl+Shift+A (+Session modal)
      if (
        !ui.companionMode &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        !e.altKey &&
        (ui.terminalDrawerOpen || ui.attachedAddress)
      ) {
        const k = e.key.toLowerCase();
        if (k === "s" || e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void toggleActiveTabSplit("vertical");
          return;
        }
        if (k === "h" || e.code === "KeyH") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void toggleActiveTabSplit("horizontal");
          return;
        }
        if (k === "t" || e.code === "KeyT") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void spawnShellTabInAttachedWorktree();
          return;
        }
        if (k === "a" || e.code === "KeyA") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) openAiLauncherForAttachedWorktree();
          return;
        }
      }

      const expandIfCompanion = () => {
        if (!ui.companionMode) return;
        void toggleCompanionWindowMode(false).catch(() => {});
      };

      // 3d. Ctrl+Shift+M (Companion <-> Full), Ctrl+Shift+D (Zen Inbox <-> Dispatch) & Ctrl+Shift+F (Top-level Workspace Text/Regex Search)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "m" || e.code === "KeyM") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          void toggleCompanionWindowMode(!ui.companionMode).catch(() => {});
          return;
        }
        if (k === "f" || e.code === "KeyF") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (ui.workspaceSearchOpen) {
            const wsInput = document.querySelector<HTMLInputElement>(
              "[data-jjdr-ws-search-input]"
            );
            if (wsInput && document.activeElement !== wsInput) {
              wsInput.focus();
              wsInput.select();
              return;
            }
          }
          const opening = !ui.workspaceSearchOpen;
          ui.setWorkspaceSearchOpen(opening);
          if (opening) expandIfCompanion();
          return;
        }
        if (k === "r" || e.code === "KeyR") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (!ui.docTerminalSplitMode && ui.viewMode === "reviews") {
            ui.returnToZenInbox();
          } else {
            ui.openZenReviews();
          }
          expandIfCompanion();
          return;
        }
        if (k === "d" || e.code === "KeyD") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (
            ui.docTerminalSplitMode ||
            ui.viewMode !== "zen" ||
            ui.zenModeTab === "dispatch"
          ) {
            ui.returnToZenInbox();
          } else {
            ui.openZenDispatch();
          }
          expandIfCompanion();
          return;
        }
        if (k === "p" || e.code === "KeyP") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void openWorktreeInVscode();
          return;
        }
      }

      // 4. Global Ctrl shortcuts (IME-independent via e.code)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === "n" || e.code === "KeyN") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (ui.companionMode) {
            if (ui.viewMode !== "radar") ui.setViewMode("radar");
            jumpToNextActionable();
            expandIfCompanion();
            return;
          }
          if (ui.docTerminalSplitMode && ui.viewMode === "zen") {
            ui.returnToZenInbox();
          } else if (ui.viewMode === "zen") {
            ui.requestZenSkip();
          } else {
            jumpToNextActionable();
          }
          return;
        }
        if (
          e.key === "Enter" &&
          ui.viewMode === "zen" &&
          !ui.docTerminalSplitMode &&
          !hasBlockingModalOpen(ui) &&
          !inInput
        ) {
          e.preventDefault();
          e.stopPropagation();
          ui.requestZenApprove();
          return;
        }
        if (k === "f" || e.code === "KeyF") {
          // Let MarkdownViewerModal / CodeViewerModal handle Ctrl+F for in-document search
          if (
            (ui.markdownViewerTarget || ui.codeViewerTarget) &&
            !(ui.docTerminalSplitMode && inXterm) &&
            !ui.workspaceSearchOpen &&
            !ui.quickFileOpen
          ) {
            return;
          }
          if (ui.docTerminalSplitMode && inXterm) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          const isDispatchAssign =
            ui.viewMode === "zen" &&
            ui.zenModeTab === "dispatch" &&
            ui.zenDispatchStep === "browse_worker" &&
            !ui.zenHiredSolo &&
            !ui.zenHiringState;
          const dispatchSearchEl = isDispatchAssign
            ? document.querySelector<HTMLInputElement>(
                "[data-jjdr-dispatch-search]"
              )
            : null;
          const searchEl =
            dispatchSearchEl ??
            document.querySelector<HTMLInputElement>("[data-jjdr-search-input]");
          if (searchEl) {
            searchEl.focus();
            searchEl.select();
          }
          return;
        }
        if (k === "k" || e.code === "KeyK") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) ui.setCommandPaletteOpen(!ui.commandPaletteOpen);
          return;
        }
        if (k === "p" || e.code === "KeyP") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          if (ui.quickFileOpen) {
            ui.setQuickFileOpen(false);
          } else {
            ui.openQuickOpen("files");
            expandIfCompanion();
          }
          return;
        }
        if (k === "m" || e.code === "KeyM") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            ui.toggleViewMode();
            expandIfCompanion();
          }
          return;
        }
        if (k === "1" || e.code === "Digit1") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            ui.setViewMode("radar");
            expandIfCompanion();
          }
          return;
        }
        if (k === "2" || e.code === "Digit2") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            ui.setViewMode("queue");
            expandIfCompanion();
          }
          return;
        }
        if (k === "3" || e.code === "Digit3") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            ui.setViewMode("zen");
            expandIfCompanion();
          }
          return;
        }
        if (k === "4" || e.code === "Digit4") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            ui.openZenReviews();
            expandIfCompanion();
          }
          return;
        }
      }

      // 4b. Code intelligence & shortcut guide shortcuts (Ctrl+T, Ctrl+/, ?, F4/Shift+F4)
      if (handleCodeIntelligenceGlobalShortcut(e, Boolean(inInput), Boolean(inXterm), expandIfCompanion)) {
        return;
      }

      // 5. Escape: 19-tier prioritized cascade
      if (e.key === "Escape") {
        if (handleGlobalEscapeKey(e, target, Boolean(inInput), Boolean(inXterm))) {
          return;
        }
      }

      if (
        inInput ||
        inXterm ||
        ui.contextMenu ||
        ui.docTerminalSplitMode ||
        usePrBadgePopoverStore.getState().target
      ) {
        return;
      }

      // 6. Plain navigation (when board/queue has focus)
      const drawerActive = ui.terminalDrawerOpen || Boolean(ui.attachedAddress);
      if (ui.viewMode === "radar") {
        const dirMap: Record<string, NavDirection> = {
          ArrowUp: "up",
          ArrowDown: "down",
          ArrowLeft: "left",
          ArrowRight: "right",
          k: "up",
          j: "down",
          h: "left",
          l: "right",
        };
        const dir = dirMap[e.key];
        if (dir) {
          e.preventDefault();
          moveRadarSpatial(dir, !ui.radarGlancePinned);
          return;
        }

        if (e.key === "Enter") {
          if (e.repeat) {
            e.preventDefault();
            return;
          }
          const cards = readBoardCardNodes();
          const current =
            cards.find((c) => c.key === ui.selectedCardKey) ?? cards[0] ?? null;
          if (!current) return;
          e.preventDefault();
          ui.setSelectedCardKey(current.key);
          void openOrLaunchCard(current, current.addr);
          return;
        }
        return;
      }

      if (ui.viewMode === "zen") {
        return;
      }

      // Queue view: linear vertical navigation
      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        moveQueueSelection(1, drawerActive);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        moveQueueSelection(-1, drawerActive);
      } else if (e.key === "Enter" && ui.selectedAddress) {
        e.preventDefault();
        if (!e.repeat) void openOrLaunchCard(null, ui.selectedAddress);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!useUiStore.getState().cardGrabState) return;
      if (
        e.key === "Control" ||
        e.key === "Shift" ||
        e.key === "Alt" ||
        e.key === "Meta"
      ) {
        commitKeyboardCardGrab();
      }
    };

    const onWindowBlur = () => {
      cancelKeyboardCardGrab();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);
}
