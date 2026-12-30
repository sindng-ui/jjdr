import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Code2,
  Compass,
  DownloadCloud,
  Eye,
  FolderPlus,
  GitBranchPlus,
  Hash,
  HelpCircle,
  Inbox,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Pin,
  Play,
  Search,
  Settings,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { resolveSmartActiveWorktreeScope } from "../../utils/docSplitWorkspace";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import { isAutoReviewWorktreePath } from "../../utils/radarAutoReview";
import { normalizePath } from "../../workers/dashboardLogic";
import { jumpToNextActionable } from "../../hooks/useGlobalShortcuts";
import { runManualUpdateCheck } from "../../hooks/useUpdateChecker";
import { buildMockUpdateResult } from "../../utils/updatePolicy";
import { openWorktreeInVscode } from "../../utils/openWorktreeVscode";
import {
  toggleCompanionWindowMode,
  windowSetAlwaysOnTop,
} from "../../services/tauriCompanionBridge";

interface PaletteItem {
  id: string;
  label: string;
  detail: string;
  icon: React.ReactNode;
  run: () => void;
}

export const CommandPalette = React.memo(function CommandPalette() {
  const open = useUiStore((s) => s.commandPaletteOpen);
  const setOpen = useUiStore((s) => s.setCommandPaletteOpen);
  const projects = useAppStore((s) => s.projects);
  const structureToken = useAppStore((s) => s.computedStructureToken);

  const [query, setQuery] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIdx(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const staticAndProjectItems = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const ui = useUiStore.getState();
    const expandIfCompanion = () => {
      if (useUiStore.getState().companionMode) {
        void toggleCompanionWindowMode(false).catch(() => {});
      }
    };
    const list: PaletteItem[] = [
      {
        id: "open-flow-archive",
        label: "Open Flow Archive (영구 보관된 개발 문서)",
        detail: "머지·정리된 Worktree의 Plan · Self-Review · PR 문서 열람",
        icon: <Archive className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          expandIfCompanion();
          useFlowStore.getState().setFlowArchiveModalOpen(true);
        },
      },
      {
        id: "open-or-promote-flow",
        label: "Current Worktree Flow 열기 / 전환",
        detail: "Flow 워크트리는 Alt+W 결재로 이동, 단발성 워크트리는 Flow 전환",
        icon: <Compass className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          expandIfCompanion();
          const scope = resolveSmartActiveWorktreeScope();
          if (!scope) return;
          const normWt = normalizePath(scope.worktreePath);
          const existing =
            useFlowStore.getState().flowsByWorktree[normWt] ?? null;
          const addr = useUiStore.getState().attachedAddress ?? null;
          if (existing) {
            openFlowWorkspace({
              projectId: scope.projectId,
              projectName: scope.projectName,
              worktreePath: scope.worktreePath,
              branch: scope.branch,
              address: addr,
              stage: existing.current_stage,
            });
          } else {
            const wts =
              useAppStore.getState().worktreesByProject[scope.projectId] ?? [];
            const matchedWt = wts.find((w) => normalizePath(w.path) === normWt);
            if (
              matchedWt?.is_main ||
              isAutoReviewWorktreePath(scope.worktreePath)
            ) {
              useUiStore
                .getState()
                .showToast(
                  "메인 워크트리나 자동 리뷰 전용 워크트리는 Flow 모드로 전환할 수 없습니다.",
                  "info",
                  3000
                );
              return;
            }
            useFlowStore.getState().setPromoteFlowTarget({
              projectId: scope.projectId,
              projectName: scope.projectName,
              worktreePath: scope.worktreePath,
              branch: scope.branch,
              address: addr,
            });
          }
        },
      },
      {
        id: "toggle-companion",
        label: ui.companionMode
          ? "Expand to Full App"
          : "Switch to Companion Rail (420px)",
        detail: "Ctrl+Shift+M · 창 위치·크기 자동 기억",
        icon: ui.companionMode ? (
          <Maximize2 className="w-4 h-4" style={{ color: "var(--accent)" }} />
        ) : (
          <Minimize2 className="w-4 h-4" style={{ color: "var(--accent)" }} />
        ),
        run: () => {
          void toggleCompanionWindowMode(
            !useUiStore.getState().companionMode
          ).catch(() => {});
        },
      },
      {
        id: "toggle-always-on-top",
        label: ui.alwaysOnTop
          ? "Unpin Window (항상 위 해제)"
          : "Pin Window Always on Top (항상 위 고정)",
        detail: "현재 모드(Companion/Full)별 독립 저장",
        icon: (
          <Pin
            className="w-4 h-4"
            style={{
              color: ui.alwaysOnTop ? "var(--accent)" : "var(--text-secondary)",
            }}
          />
        ),
        run: () => {
          const next = !useUiStore.getState().alwaysOnTop;
          void windowSetAlwaysOnTop(next)
            .then((applied) => useUiStore.getState().setAlwaysOnTop(applied))
            .catch(() => {});
        },
      },
      {
        id: "next-action",
        label: "Jump to Next Actionable Session",
        detail: "Ctrl+N · Needs You → Ready",
        icon: <Zap className="w-4 h-4" style={{ color: "var(--action-fg)" }} />,
        run: () => {
          if (useUiStore.getState().companionMode) {
            useUiStore.getState().setViewMode("radar");
          }
          jumpToNextActionable();
          expandIfCompanion();
        },
      },
      {
        id: "add-project",
        label: "Add Git Project",
        detail: "Register a local repository",
        icon: (
          <FolderPlus className="w-4 h-4" style={{ color: "var(--ready-fg)" }} />
        ),
        run: () => ui.setProjectModalProject("new"),
      },
      {
        id: "toggle-view",
        label: "Switch View (Radar ↔ Queue)",
        detail: "Ctrl+M / Ctrl+1,2",
        icon:
          ui.viewMode === "queue" ? (
            <LayoutGrid
              className="w-4 h-4"
              style={{ color: "var(--accent)" }}
            />
          ) : (
            <Inbox className="w-4 h-4" style={{ color: "var(--accent)" }} />
          ),
        run: () => {
          ui.toggleViewMode();
          expandIfCompanion();
        },
      },
      {
        id: "settings",
        label: "Open Settings, Themes & Presets",
        detail: "7종 테마 · HUD · AI · 저장소 · 성능 · 업데이트",
        icon: (
          <Settings
            className="w-4 h-4"
            style={{ color: "var(--text-secondary)" }}
          />
        ),
        run: () => {
          ui.setSettingsOpen(true);
          expandIfCompanion();
        },
      },
      {
        id: "shortcut-guide",
        label: "단축키 & 코드 탐색 가이드 (Shortcuts & Guide)",
        detail: "Ctrl+/ · ? · 코드/심볼/관제탑 단축키 요약",
        icon: <HelpCircle className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          ui.openShortcutGuide("code");
          expandIfCompanion();
        },
      },
      {
        id: "workspace-symbols",
        label: "Workspace Symbol Search (전체 심볼 검색)",
        detail: "Ctrl+T · C#/C++/TS/Rust/Python 클래스·함수 퍼지 검색",
        icon: <Hash className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          ui.openQuickOpen("symbols");
          expandIfCompanion();
        },
      },
      {
        id: "open-in-vscode",
        label: "VS Code에서 현재 프로젝트 열기",
        detail: "Ctrl+Shift+P · 현재 Worktree(또는 Root) 폴더를 VS Code로 열기",
        icon: <Code2 className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          void openWorktreeInVscode();
        },
      },
      {
        id: "workspace-search",
        label: "Workspace Text / Regex Search",
        detail: "Ctrl+Shift+F · 프로젝트 전체 단어/정규식 검색",
        icon: <Search className="w-4 h-4" style={{ color: "var(--accent)" }} />,
        run: () => {
          ui.setWorkspaceSearchOpen(true);
          expandIfCompanion();
        },
      },
      {
        id: "check-updates",
        label: "Check for Updates",
        detail: "GitHub Releases 최신 버전 확인",
        icon: (
          <DownloadCloud
            className="w-4 h-4"
            style={{ color: "var(--accent)" }}
          />
        ),
        run: () => {
          void runManualUpdateCheck();
        },
      },
    ];

    if (import.meta.env.DEV) {
      list.push({
        id: "preview-update-mock",
        label: "Preview Update Modal (DEV Mock)",
        detail: "가짜 v9.9.9 릴리즈로 업데이트 팝업 미리보기",
        icon: (
          <Eye className="w-4 h-4" style={{ color: "var(--text-muted)" }} />
        ),
        run: () => ui.openUpdateModal(buildMockUpdateResult()),
      });
    }

    for (const p of projects) {
      list.push({
        id: `run-${p.id}`,
        label: `Launch AI in ${p.name} (Main Repo)`,
        detail: `No worktree needed · ${p.default_agent || "agy"}`,
        icon: <Play className="w-4 h-4" style={{ color: "var(--ready-fg)" }} />,
        run: () =>
          ui.setLaunchTarget({
            projectId: p.id,
            cwd: p.repo_path,
            branch: p.default_branch,
            defaultAgent: p.default_agent,
          }),
      });
      list.push({
        id: `nw-${p.id}`,
        label: `New Worktree in ${p.name}`,
        detail: `From current branch + launch ${p.default_agent || "agy"}`,
        icon: (
          <GitBranchPlus
            className="w-4 h-4"
            style={{ color: "var(--accent)" }}
          />
        ),
        run: () => ui.setCreateWorktreeProjectId(p.id),
      });
    }
    return list;
  }, [open, projects]);

  const sessionItems = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const sessions = useAppStore.getState().computed.allSessions;
    const expandIfCompanion = () => {
      if (useUiStore.getState().companionMode) {
        void toggleCompanionWindowMode(false).catch(() => {});
      }
    };
    const list: PaletteItem[] = [];
    for (const s of sessions) {
      list.push({
        id: `attach-${s.address}`,
        label: `Attach: ${s.projectName} / ${s.branch}`,
        detail: `${s.agentLabel} · ${s.address} · ${s.bucket}`,
        icon: (
          <Terminal className="w-4 h-4" style={{ color: "var(--run-fg)" }} />
        ),
        run: () => {
          const curUi = useUiStore.getState();
          if (curUi.viewMode === "reviews" || curUi.companionMode) {
            if (curUi.viewMode !== "radar") curUi.setViewMode("radar");
          }
          curUi.setSelectedAddress(s.address);
          if (s.terminal.state === "live") {
            curUi.setAttachedAddress(s.address);
            curUi.setTerminalDrawerOpen(true);
            curUi.requestTerminalFocus();
          }
          expandIfCompanion();
        },
      });
    }
    return list;
  }, [open, structureToken]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const combined =
      sessionItems.length === 0
        ? staticAndProjectItems
        : [...staticAndProjectItems, ...sessionItems];
    const q = query.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter(
      (i) =>
        i.label.toLowerCase().includes(q) || i.detail.toLowerCase().includes(q)
    );
  }, [open, staticAndProjectItems, sessionItems, query]);

  if (!open) return null;

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    setOpen(false);
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <div
        className="jjdr-modal w-full max-w-xl rounded-[22px] overflow-hidden"
      >
        <div
          className="flex items-center gap-2.5 px-4 py-3.5"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <Search className="w-4 h-4" style={{ color: "var(--accent)" }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((v) => Math.min(items.length - 1, v + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((v) => Math.max(0, v - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                execute(items[idx]);
              }
            }}
            placeholder="명령어, 프로젝트, 브랜치 또는 세션 검색..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
            style={{ color: "var(--text-primary)" }}
          />
          <kbd
            className="text-[10px] px-2 py-0.5 rounded-full font-mono-code"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-muted)",
            }}
          >
            Esc
          </kbd>
          <button
            type="button"
            onClick={() => setOpen(false)}
            title="닫기 (Esc)"
            className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div
              className="p-6 text-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              일치하는 명령어가 없습니다
            </div>
          ) : (
            items.map((item, i) => (
              <button
                key={item.id}
                onMouseEnter={() => setIdx(i)}
                onClick={() => execute(item)}
                className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-left text-xs cursor-pointer transition-colors"
                style={{
                  background: i === idx ? "var(--accent-soft)" : "transparent",
                  color:
                    i === idx ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.icon}
                  <span className="font-semibold truncate">{item.label}</span>
                </div>
                <span
                  className="text-[11px] truncate shrink-0"
                  style={{ color: "var(--text-muted)" }}
                >
                  {item.detail}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
});
