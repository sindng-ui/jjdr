import React, { useCallback } from "react";
import {
  ClipboardList,
  Command,
  DownloadCloud,
  FileSearch,
  GitPullRequest,
  HelpCircle,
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
  TextSearch,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  isPrereleaseVersion,
  shouldShowUpdatePopup,
} from "../../utils/updatePolicy";
import { BrandMascotIcon } from "../shared/StartupSplash";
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
  toggleCompanionWindowMode,
  windowSetAlwaysOnTop,
} from "../../services/tauriCompanionBridge";
import { TopBarStatusCapsule } from "./TopBarStatusCapsule";
import { AutoApproveTogglePill } from "./AutoApproveTogglePill";
import {
  SlidingPillTabs,
  type SlidingPillOption,
} from "../shared/SlidingPillTabs";
import type { ViewMode } from "../../store/uiStoreTypes";

const TOP_VIEW_OPTIONS: ReadonlyArray<SlidingPillOption<ViewMode>> = [
  {
    value: "radar",
    label: (
      <>
        <Radar className="w-3.5 h-3.5" />
        <span>Radar</span>
      </>
    ),
    title: "전체 프로젝트·Worktree 레이더 (Ctrl+1)",
  },
  {
    value: "queue",
    label: (
      <>
        <Inbox className="w-3.5 h-3.5" />
        <span>Queue</span>
      </>
    ),
    title: "할 일 우선순위 인박스 (Ctrl+2)",
  },
  {
    value: "zen",
    label: (
      <>
        <Sparkles className="w-3.5 h-3.5" />
        <span>Zen</span>
      </>
    ),
    title: "Zen 모드 · 최상단 1장만 집중 (Ctrl+3)",
  },
  {
    value: "reviews",
    label: (
      <>
        <GitPullRequest className="w-3.5 h-3.5" />
        <span>Reviews</span>
      </>
    ),
    title: "PR Reviews 대시보드 (Ctrl+4)",
  },
];

export const TopStatusBar = React.memo(function TopStatusBar() {
  const companionMode = useUiStore((s) => s.companionMode);
  const companionCounts = useAppStore((s) =>
    companionMode ? s.computed.globalCounts : null
  );
  const groups = useAppStore((s) => s.computed.groups);
  const health = useAppStore((s) => s.health);
  const skippedUpdateVersion = useAppStore(
    (s) => s.settings.skipped_update_version
  );

  const leftNavRailOpen = useUiStore((s) => s.leftNavRailOpen);
  const fallbackViewMode = useUiStore((s) =>
    s.leftNavRailOpen ? "radar" : s.docTerminalSplitMode ? null : s.viewMode
  );
  const setViewMode = useUiStore((s) => s.setViewMode);
  const openZenReviews = useUiStore((s) => s.openZenReviews);
  const toggleLeftNavRail = useUiStore((s) => s.toggleLeftNavRail);
  const openQuickDispatch = useUiStore((s) => s.openQuickDispatch);
  const setRecapModalOpen = useUiStore((s) => s.setRecapModalOpen);
  const alwaysOnTop = useUiStore((s) => s.alwaysOnTop);
  const setAlwaysOnTop = useUiStore((s) => s.setAlwaysOnTop);
  const activeGroup = useUiStore((s) => s.activeGroup);
  const setActiveGroup = useUiStore((s) => s.setActiveGroup);
  const searchQuery = useUiStore((s) => s.searchQuery);
  const setSearchQuery = useUiStore((s) => s.setSearchQuery);
  const setCommandPaletteOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const openQuickOpen = useUiStore((s) => s.openQuickOpen);
  const setWorkspaceSearchOpen = useUiStore((s) => s.setWorkspaceSearchOpen);
  const openShortcutGuide = useUiStore((s) => s.openShortcutGuide);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const appVersion = useUiStore((s) => s.appVersion);
  const updateInfo = useUiStore((s) => s.updateInfo);
  const openUpdateModal = useUiStore((s) => s.openUpdateModal);
  const isBetaBuild = isPrereleaseVersion(appVersion);
  const uiZoomFactor = useUiStore((s) => s.uiZoomFactor);
  const setUiZoomFactor = useUiStore((s) => s.setUiZoomFactor);
  const showToast = useUiStore((s) => s.showToast);

  const handleSelectViewMode = useCallback(
    (next: ViewMode) => {
      if (next === "reviews") {
        openZenReviews();
      } else {
        setViewMode(next);
      }
    },
    [openZenReviews, setViewMode]
  );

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
      await toggleCompanionWindowMode(targetCompanion);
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
      firstCard.scrollIntoView({ block: "nearest", behavior: "auto" });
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
        onDoubleClick={(e) => {
          if (e.button !== 0 || isInteractiveHeaderChild(e.target)) return;
          void handleToggleCompanion();
        }}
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
          {isBetaBuild && (
            <span
              className="text-[9px] font-mono-code font-bold uppercase px-1.5 py-0.2 rounded-full shrink-0"
              style={{
                background: "var(--action-soft)",
                color: "var(--action-fg)",
              }}
              title={`베타 테스트 빌드 실행 중 (v${appVersion ?? ""})`}
            >
              BETA
            </span>
          )}
          <div className="flex items-center gap-1.5 text-[11px] font-mono-code tabular-nums">
            {(companionCounts?.needsYou ?? 0) > 0 && (
              <span style={{ color: "var(--action-fg)" }}>
                ● {companionCounts?.needsYou}
              </span>
            )}
            {(companionCounts?.ready ?? 0) > 0 && (
              <span style={{ color: "var(--ready-fg)" }}>
                ● {companionCounts?.ready}
              </span>
            )}
            <span style={{ color: "var(--run-fg)" }}>
              ● {companionCounts?.running ?? 0}
            </span>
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
            title="원래 크기로 확장 (Ctrl+Shift+M)"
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
      className="h-12 pl-3.5 pr-2.5 flex items-center justify-between gap-3 shrink-0 select-none"
    >
      {/* Left: Expand Rail (when collapsed) + Refined Brand + Zero-Free Status Capsule + Ghost Auto-Approve */}
      <div className="flex items-center gap-2 min-w-0">
        {!leftNavRailOpen && (
          <button
            type="button"
            data-no-drag="true"
            onClick={toggleLeftNavRail}
            title="좌측 네비게이션 레일 펼치기"
            aria-label="Expand Navigation Rail"
            className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            <PanelLeftOpen className="w-3.5 h-3.5" />
          </button>
        )}

        <div
          className="flex items-center gap-2 pr-1"
          title={
            health.connected
              ? `Connected to herdr-core ${health.version ?? ""}`
              : "Disconnected from herdr-core"
          }
        >
          <div
            className="w-6 h-6 rounded-[8px] flex items-center justify-center shrink-0"
            style={{ background: "var(--brand-bg)" }}
          >
            <BrandMascotIcon size={17} />
          </div>
          <span
            className="font-semibold text-[13px] tracking-[-0.02em]"
            style={{ color: "var(--text-primary)" }}
          >
            jjdr
          </span>
          {isBetaBuild && (
            <span
              className="text-[9.5px] font-mono-code font-bold uppercase tracking-wide px-1.5 py-0.2 rounded-full shrink-0"
              style={{
                background: "var(--action-soft)",
                color: "var(--action-fg)",
              }}
              title={`베타 테스트 빌드 실행 중 (v${appVersion ?? ""})`}
            >
              BETA
            </span>
          )}
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              background: health.connected
                ? "var(--ready-fg)"
                : "var(--action-fg)",
              opacity: health.connected ? 0.85 : 1,
            }}
          />
          {!health.connected && (
            <span
              className="text-[10.5px] font-medium"
              style={{ color: "var(--action-fg)" }}
            >
              offline
            </span>
          )}
        </div>

        <div
          className="w-px h-3.5 shrink-0"
          style={{ background: "var(--divider)" }}
        />

        <TopBarStatusCapsule />
        <AutoApproveTogglePill />
      </div>

      {/* Center: Optional Group Filter + Single Unified Quiet Command Capsule */}
      <div className="flex items-center gap-2 flex-1 max-w-[460px] min-w-[180px]">
        {groups.length > 1 && (
          <div
            data-no-drag="true"
            className="flex items-center rounded-full p-0.5 text-[11.5px] h-8 shrink-0"
            style={{
              background: "var(--card-idle-bg)",
              border: "1px solid var(--divider)",
            }}
          >
            {groups.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setActiveGroup(g)}
                className={`px-2.5 py-0.5 rounded-full transition-colors cursor-pointer ${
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

        <div
          data-no-drag="true"
          className="jjdr-unified-bar h-8 rounded-full flex items-center pl-3 pr-1 gap-1.5 flex-1 min-w-0"
        >
          <Search
            className="w-3.5 h-3.5 shrink-0 pointer-events-none"
            style={{ color: "var(--text-faint)" }}
          />
          <input
            data-jjdr-search-input="true"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search projects, branches..."
            title="필터 검색 (Ctrl+F)"
            className="flex-1 min-w-0 bg-transparent text-[12px] focus:outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title="Clear search"
              aria-label="Clear search"
              className="jjdr-ghost-btn h-5 w-5 rounded-full inline-flex items-center justify-center cursor-pointer shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
          <div
            className="flex items-center gap-0.5 shrink-0 pl-1"
            style={{ borderLeft: "1px solid var(--divider)" }}
          >
            <button
              type="button"
              onClick={() => openQuickOpen("files")}
              title="Quick File & Symbol Open (Ctrl+P · 심볼 검색 Ctrl+T)"
              className="jjdr-ghost-btn h-6 px-1.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <FileSearch className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Files</span>
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceSearchOpen(true)}
              title="프로젝트 전체 텍스트/정규식 검색 (Ctrl+Shift+F)"
              className="jjdr-ghost-btn h-6 px-1.5 rounded-full inline-flex items-center gap-1 text-[10.5px] font-medium cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <TextSearch className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Grep</span>
            </button>
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              title="Command Palette (Ctrl+K)"
              className="jjdr-ghost-btn h-6 px-2 rounded-full inline-flex items-center gap-0.5 text-[10px] font-mono-code cursor-pointer"
              style={{ color: "var(--text-faint)" }}
            >
              <Command className="w-3 h-3" />
              <span>K</span>
            </button>
          </div>
        </div>
      </div>

      {/* Right: Fallback View Switch (when rail collapsed) + Borderless Ghost Utilities + Window Controls */}
      <div data-no-drag="true" className="flex items-center gap-0.5 shrink-0">
        {!leftNavRailOpen && (
          <div className="flex items-center gap-1 mr-1">
            <SlidingPillTabs
              options={TOP_VIEW_OPTIONS}
              value={fallbackViewMode}
              onChange={handleSelectViewMode}
              size="xs"
            />
            <button
              type="button"
              onClick={() => openQuickDispatch()}
              title="새 AI 작업 즉시 출동 (Quick Dispatch)"
              className="h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setRecapModalOpen(true)}
              title="Daily Recap · 오늘의 업무 일보"
              className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <ClipboardList className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {showUpdatePill && updateInfo && (
          <button
            type="button"
            onClick={() => openUpdateModal(updateInfo)}
            title={
              updateInfo.is_prerelease
                ? `새 베타 버전 v${updateInfo.latest_version} 업데이트 보기`
                : `새 버전 v${updateInfo.latest_version} 업데이트 보기`
            }
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[10.5px] font-mono-code font-semibold transition-opacity hover:opacity-90 cursor-pointer shrink-0 mr-1"
            style={{
              background: updateInfo.is_prerelease
                ? "var(--action-soft)"
                : "var(--accent-soft)",
              color: updateInfo.is_prerelease
                ? "var(--action-fg)"
                : "var(--accent)",
            }}
          >
            <DownloadCloud className="w-3.5 h-3.5" />
            <span>v{updateInfo.latest_version}</span>
            {updateInfo.is_prerelease && (
              <span className="text-[9px] font-bold uppercase">BETA</span>
            )}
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
            className="jjdr-ghost-btn inline-flex items-center h-7 px-2 rounded-full text-[10.5px] font-mono-code font-semibold tabular-nums cursor-pointer shrink-0 mr-0.5"
            style={{ color: "var(--accent)" }}
          >
            {formatUiZoomPercent(uiZoomFactor)}
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleRefreshGit()}
          title="Refresh Git worktrees & diff stats"
          className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleAlwaysOnTop()}
          title={alwaysOnTop ? "항상 위 해제" : "창 항상 위 고정"}
          className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{
            color: alwaysOnTop ? "var(--accent)" : "var(--text-muted)",
            background: alwaysOnTop ? "var(--accent-soft)" : undefined,
          }}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleCompanion()}
          title={
            companionMode
              ? "원래 크기로 확장 (Ctrl+Shift+M)"
              : "슬림 컴패니언 레일로 축소 (Ctrl+Shift+M)"
          }
          className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
          style={{ color: "var(--text-muted)" }}
        >
          {companionMode ? (
            <Maximize2 className="w-3.5 h-3.5" />
          ) : (
            <Minimize2 className="w-3.5 h-3.5" />
          )}
        </button>

        {!leftNavRailOpen && (
          <>
            <button
              type="button"
              onClick={() => openShortcutGuide("code")}
              title="단축키 & 코드 탐색 가이드 (Ctrl+/)"
              className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="Settings, Themes & Prompt Presets"
              className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </>
        )}

        {/* Subtle divider + Soft Circular Frameless Window Controls */}
        <div
          className="w-px h-3.5 mx-1"
          style={{ background: "var(--divider)" }}
        />

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void windowMinimize()}
            title="Minimize"
            className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void windowToggleMaximize()}
            title="Maximize / Restore"
            className="jjdr-ghost-btn h-7 w-7 inline-flex items-center justify-center rounded-full cursor-pointer"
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
