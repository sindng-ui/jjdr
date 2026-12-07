import React from "react";
import {
  ClipboardList,
  Command,
  DownloadCloud,
  FileSearch,
  GitPullRequest,
  Inbox,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeftOpen,
  Pin,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  X,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { shouldShowUpdatePopup } from "../../utils/updatePolicy";
import { BrandMascotIcon } from "../shared/StartupSplash";
import { jumpToNextActionable } from "../../hooks/useGlobalShortcuts";
import {
  listAllWorktrees,
  setUiZoom,
  windowClose,
  windowMinimize,
  windowStartDragging,
  windowToggleMaximize,
} from "../../services/tauriBridge";
import {
  DEFAULT_UI_ZOOM,
  formatUiZoomPercent,
} from "../../utils/uiZoom";
import {
  readSavedFullWindowSize,
  writeSavedFullWindowSize,
} from "../../utils/companionLayout";
import {
  windowSetAlwaysOnTop,
  windowToggleCompanionSize,
} from "../../services/tauriCompanionBridge";
import { TopBarStatusCapsule } from "./TopBarStatusCapsule";
import { AutoApproveTogglePill } from "./AutoApproveTogglePill";

export const TopStatusBar = React.memo(function TopStatusBar() {
  const counts = useAppStore((s) => s.computed.globalCounts);
  const groups = useAppStore((s) => s.computed.groups);
  const health = useAppStore((s) => s.health);
  const skippedUpdateVersion = useAppStore(
    (s) => s.settings.skipped_update_version
  );

  const viewMode = useUiStore((s) => s.viewMode);
  const setViewMode = useUiStore((s) => s.setViewMode);
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const leftNavRailOpen = useUiStore((s) => s.leftNavRailOpen);
  const toggleLeftNavRail = useUiStore((s) => s.toggleLeftNavRail);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const setRecapModalOpen = useUiStore((s) => s.setRecapModalOpen);
  const companionMode = useUiStore((s) => s.companionMode);
  const alwaysOnTop = useUiStore((s) => s.alwaysOnTop);
  const setAlwaysOnTop = useUiStore((s) => s.setAlwaysOnTop);
  const activeGroup = useUiStore((s) => s.activeGroup);
  const setActiveGroup = useUiStore((s) => s.setActiveGroup);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const setSearchQuery = useUiStore((s) => s.setSearchQuery);
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const setQuickFileOpen = useUiStore((s) => s.setQuickFileOpen);
  const setWorkspaceSearchOpen = useUiStore((s) => s.setWorkspaceSearchOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const updateInfo = useUiStore((s) => s.updateInfo);
  const openUpdateModal = useUiStore((s) => s.openUpdateModal);
  const uiZoomFactor = useUiStore((s) => s.uiZoomFactor);
  const setUiZoomFactor = useUiStore((s) => s.setUiZoomFactor);
  const showToast = useUiStore((s) => s.showToast);

  const handleToggleAlwaysOnTop = async () => {
    const next = !alwaysOnTop;
    try {
      const applied = await windowSetAlwaysOnTop(next);
      setAlwaysOnTop(applied);
      showToast(
        applied ? "항상 위 고정됨" : "항상 위 해제됨",
        "info",
        1100
      );
    } catch {
      showToast("항상 위 전환 실패", "error");
    }
  };

  const handleToggleCompanion = async () => {
    const targetCompanion = !companionMode;
    try {
      if (targetCompanion) {
        const prev = await windowToggleCompanionSize(true);
        if (prev.width >= 960 && prev.height >= 620) {
          writeSavedFullWindowSize(prev);
        }
      } else {
        const saved = readSavedFullWindowSize();
        await windowToggleCompanionSize(false, saved.width, saved.height);
      }
    } catch {
      showToast("창 크기 전환 실패", "error");
    }
  };

  const handleRefreshGit = async () => {
    try {
      const map = await listAllWorktrees();
      useAppStore.getState().setWorktreesByProject(map);
      showToast("Git worktrees & diff stats refreshed", "info");
    } catch {
      showToast("Failed to refresh Git worktrees", "error");
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.currentTarget.blur();

    const ui = useUiStore.getState();
    const app = useAppStore.getState();

    if (ui.viewMode === "radar") {
      const firstCard =
        document.querySelector<HTMLElement>("[data-jjdr-card]");
      if (!firstCard) return;
      const cardKey = firstCard.dataset.jjdrCard || "";
      const addr = firstCard.dataset.jjdrSessionAddr || null;
      if (cardKey) ui.setSelectedCardKey(cardKey);
      ui.setSelectedAddress(addr);
      firstCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (ui.attachedAddress && addr && app.terminals[addr]?.state === "live") {
        ui.setAttachedAddress(addr);
      }
      return;
    }

    const firstSession = app.computed.sessions[0] ?? null;
    if (firstSession) {
      ui.setSelectedAddress(firstSession.address);
      if (ui.attachedAddress && firstSession.terminal.state === "live") {
        ui.setAttachedAddress(firstSession.address);
      }
    }
  };

  const hasActionable = counts.needsYou > 0 || counts.ready > 0;
  const showUpdatePill = shouldShowUpdatePopup(
    updateInfo,
    skippedUpdateVersion,
    false
  );

  const isInteractiveHeaderChild = (el: EventTarget | null) =>
    (el as Element | null)?.closest(
      "button, input, a, select, textarea, [data-no-drag='true']"
    ) !== null;

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || isInteractiveHeaderChild(e.target)) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let settled = false;

    const cleanup = () => {
      settled = true;
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", cleanup, true);
      window.removeEventListener("pointercancel", cleanup, true);
    };

    const onMove = (ev: PointerEvent) => {
      if (settled) return;
      if ((ev.buttons & 1) === 0) {
        cleanup();
        return;
      }
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (dx * dx + dy * dy >= 16) {
        cleanup();
        void windowStartDragging();
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", cleanup, true);
    window.addEventListener("pointercancel", cleanup, true);
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || isInteractiveHeaderChild(e.target)) return;
    void windowToggleMaximize();
  };

  if (companionMode) {
    return (
      <header
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={() => void handleToggleCompanion()}
        className="h-11 px-3 flex items-center justify-between gap-2 shrink-0 select-none"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div
            className="w-6 h-6 rounded-[8px] flex items-center justify-center shrink-0"
            style={{ background: "var(--brand-bg)" }}
          >
            <BrandMascotIcon size={17} />
          </div>
          <span
            className="font-bold text-xs tracking-tight shrink-0"
            style={{ color: "var(--text-primary)" }}
          >
            jjdr
          </span>
          <div className="flex items-center gap-1.5 text-[11px] font-mono-code tabular-nums">
            {counts.needsYou > 0 && (
              <span style={{ color: "var(--action-fg)" }}>● {counts.needsYou}</span>
            )}
            {counts.ready > 0 && (
              <span style={{ color: "var(--ready-fg)" }}>● {counts.ready}</span>
            )}
            <span style={{ color: "var(--run-fg)" }}>● {counts.running}</span>
          </div>
        </div>

        <div data-no-drag="true" className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleToggleAlwaysOnTop()}
            title={alwaysOnTop ? "항상 위 해제" : "창 항상 위 고정"}
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: alwaysOnTop ? "var(--accent)" : "var(--text-muted)" }}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleToggleCompanion()}
            title="원래 크기로 확장"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void windowMinimize()}
            title="Minimize"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void windowClose()}
            title="Close"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-[#e11d48] hover:text-white cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>
    );
  }

  return (
    <header
      onPointerDown={handleHeaderPointerDown}
      onDoubleClick={handleHeaderDoubleClick}
      className="h-14 pl-3.5 pr-2.5 flex items-center justify-between gap-3 shrink-0 select-none"
    >
      {/* Left: Expand Rail (when collapsed) + Squircle Brand + Split Status Capsule */}
      <div className="flex items-center gap-2.5 min-w-0">
        {!leftNavRailOpen && (
          <button
            type="button"
            data-no-drag="true"
            onClick={toggleLeftNavRail}
            title="좌측 네비게이션 레일 펼치기"
            aria-label="Expand Navigation Rail"
            className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            <PanelLeftOpen className="w-3.5 h-3.5" />
          </button>
        )}

        <div className="flex items-center gap-2 pr-1.5">
          <div
            className="w-7 h-7 rounded-[10px] flex items-center justify-center shadow-sm shrink-0"
            style={{
              background: "var(--brand-bg)",
            }}
          >
            <BrandMascotIcon size={21} />
          </div>
          <div className="flex flex-col leading-none">
            <span
              className="font-bold text-[13px] tracking-tight"
              style={{ color: "var(--text-primary)" }}
            >
              jjdr
            </span>
            <span
              title={
                health.connected
                  ? `Connected to herdr-core ${health.version ?? ""}`
                  : "Disconnected"
              }
              className="text-[10px] mt-0.5 inline-flex items-center gap-1"
              style={{ color: "var(--text-muted)" }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  background: health.connected
                    ? "var(--ready-fg)"
                    : "var(--action-fg)",
                }}
              />
              <span>{health.connected ? "live" : "offline"}</span>
            </span>
          </div>
        </div>

        {/* Split Interactive Status Capsule (Action / Ready / Run Popover) + Auto-Approve Toggle */}
        <TopBarStatusCapsule />
        <AutoApproveTogglePill />

        {hasActionable && (
          <button
            onClick={() =>
              viewMode === "zen"
                ? useUiStore.getState().requestZenSkip()
                : jumpToNextActionable()
            }
            className="jjdr-primary-btn hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm transition-colors cursor-pointer"
            title="다음 확인 필요한 세션으로 점프 (Ctrl+N)"
          >
            <Zap className="w-3 h-3" />
            <span>Next</span>
            <kbd className="text-[10px] opacity-80 font-mono-code">Ctrl+N</kbd>
          </button>
        )}
      </div>

      {/* Center: Group Filter Pill + Organic Search Pill + Quick File Search Button */}
      <div className="flex items-center gap-2 flex-1 max-w-lg">
        {groups.length > 1 && (
          <div className="jjdr-pill flex items-center rounded-full p-0.5 text-xs">
            {groups.map((g) => (
              <button
                key={g}
                onClick={() => setActiveGroup(g)}
                className={`px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  activeGroup === g ? "jjdr-pill-active font-semibold" : ""
                }`}
                style={
                  activeGroup === g ? undefined : { color: "var(--text-muted)" }
                }
              >
                {g}
              </button>
            ))}
          </div>
        )}

        <div className="relative flex-1">
          <Search
            className="w-3.5 h-3.5 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            data-jjdr-search-input="true"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search projects, branches, agents..."
            className="jjdr-pill w-full h-9 pl-9 pr-14 text-xs rounded-full focus:outline-none transition-colors"
            style={{ color: "var(--text-primary)" }}
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd
              className="hidden sm:inline-block absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-mono-code pointer-events-none opacity-55"
              style={{ color: "var(--text-muted)" }}
            >
              Ctrl+F
            </kbd>
          )}
        </div>

        <button
          type="button"
          onClick={() => setQuickFileOpen(true)}
          title="Quick File Search (Ctrl+P)"
          className="jjdr-pill inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0"
          style={{ color: "var(--text-secondary)" }}
        >
          <FileSearch className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Files</span>
          <kbd className="text-[10px] font-mono-code opacity-75">Ctrl+P</kbd>
        </button>

        <button
          type="button"
          onClick={() => setWorkspaceSearchOpen(true)}
          title="프로젝트 전체 텍스트/정규식 검색 (Ctrl+Shift+F)"
          className="jjdr-pill inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0"
          style={{ color: "var(--text-secondary)" }}
        >
          <Search className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">Grep</span>
          <kbd className="text-[10px] font-mono-code opacity-75">Ctrl+Shift+F</kbd>
        </button>
      </div>

      {/* Right: Fallback View Switch (when rail collapsed) + Circular Controls + Soft Frameless Window Controls */}
      <div data-no-drag="true" className="flex items-center gap-1.5">
        {!leftNavRailOpen && (
          <>
            <div className="jjdr-pill flex items-center rounded-full p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode("radar")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  viewMode === "radar" ? "jjdr-pill-active font-semibold" : ""
                }`}
                style={
                  viewMode === "radar" ? undefined : { color: "var(--text-muted)" }
                }
                title="전체 프로젝트·Worktree 레이더 (Ctrl+1)"
              >
                <Radar className="w-3.5 h-3.5" />
                Radar
              </button>
              <button
                type="button"
                onClick={() => setViewMode("queue")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  viewMode === "queue" ? "jjdr-pill-active font-semibold" : ""
                }`}
                style={
                  viewMode === "queue" ? undefined : { color: "var(--text-muted)" }
                }
                title="할 일 우선순위 인박스 (Ctrl+2)"
              >
                <Inbox className="w-3.5 h-3.5" />
                Queue
              </button>
              <button
                type="button"
                onClick={() => setViewMode("zen")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  viewMode === "zen" ? "jjdr-pill-active font-semibold" : ""
                }`}
                style={
                  viewMode === "zen" ? undefined : { color: "var(--text-muted)" }
                }
                title="Zen 모드 · 최상단 1장만 집중 (Ctrl+3)"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Zen
              </button>
              <button
                type="button"
                onClick={() => openZenReviews()}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors cursor-pointer ${
                  viewMode === "reviews" ? "jjdr-pill-active font-semibold" : ""
                }`}
                style={
                  viewMode === "reviews" ? undefined : { color: "var(--text-muted)" }
                }
                title="PR Reviews 대시보드 (Ctrl+4)"
              >
                <GitPullRequest className="w-3.5 h-3.5" />
                Reviews
              </button>
            </div>

            <button
              type="button"
              onClick={() => openQuickDispatch()}
              title="새 AI 작업 즉시 출동 (Quick Dispatch)"
              className="jjdr-primary-btn h-8 w-8 inline-flex items-center justify-center rounded-full cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setRecapModalOpen(true)}
              title="Daily Recap · 오늘의 업무 일보"
              className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ClipboardList className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="jjdr-pill inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-medium transition-colors cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
          title="Command Palette (Ctrl+K)"
        >
          <Command className="w-3.5 h-3.5" />
          <kbd className="text-[10px] font-mono-code opacity-75">Ctrl+K</kbd>
        </button>

        <button
          type="button"
          onClick={() => void handleRefreshGit()}
          title="Refresh Git worktrees & diff stats"
          className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>

        {showUpdatePill && updateInfo && (
          <button
            type="button"
            onClick={() => openUpdateModal(updateInfo)}
            title={`새 버전 v${updateInfo.latest_version} 업데이트 보기`}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full text-[11px] font-mono-code font-bold transition-opacity hover:opacity-90 cursor-pointer shrink-0"
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--accent-border)",
              color: "var(--accent)",
            }}
          >
            <DownloadCloud className="w-3.5 h-3.5" />
            <span>v{updateInfo.latest_version}</span>
          </button>
        )}

        {uiZoomFactor !== DEFAULT_UI_ZOOM && (
          <button
            type="button"
            onClick={() => {
              setUiZoomFactor(DEFAULT_UI_ZOOM);
              void setUiZoom(DEFAULT_UI_ZOOM).catch(() => {});
              showToast("UI 배율 100% 초기화", "info", 1100);
            }}
            title="클릭하여 UI 배율 100% 초기화 (Ctrl+0 · 확대 Ctrl++ · 축소 Ctrl+-)"
            className="jjdr-pill inline-flex items-center h-8 px-2.5 rounded-full text-[11px] font-mono-code font-semibold tabular-nums transition-colors cursor-pointer shrink-0"
            style={{ color: "var(--accent)" }}
          >
            {formatUiZoomPercent(uiZoomFactor)}
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleToggleAlwaysOnTop()}
          title={alwaysOnTop ? "항상 위 해제" : "창 항상 위 고정"}
          className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer"
          style={{
            color: alwaysOnTop ? "var(--accent)" : "var(--text-secondary)",
            borderColor: alwaysOnTop ? "var(--accent-border)" : undefined,
          }}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleCompanion()}
          title={
            companionMode
              ? "원래 크기로 확장"
              : "슬림 컴패니언 레일로 축소 (420px)"
          }
          className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          {companionMode ? (
            <Maximize2 className="w-3.5 h-3.5" />
          ) : (
            <Minimize2 className="w-3.5 h-3.5" />
          )}
        </button>

        {!leftNavRailOpen && (
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="Settings, Themes & Prompt Presets"
            className="jjdr-pill h-8 w-8 inline-flex items-center justify-center rounded-full transition-colors cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <Settings className="w-3.5 h-3.5" />
          </button>
        )}

        {/* Subtle divider + Soft Circular Frameless Window Controls */}
        <div
          className="w-px h-4 mx-1"
          style={{ background: "var(--divider)" }}
        />

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void windowMinimize()}
            title="Minimize"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-black/15 transition-colors cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void windowToggleMaximize()}
            title="Maximize / Restore"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-black/15 transition-colors cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void windowClose()}
            title="Close"
            className="h-7 w-7 inline-flex items-center justify-center rounded-full hover:bg-[#e11d48] hover:text-white transition-colors cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
});
