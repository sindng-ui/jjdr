import React, { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  FolderOpen,
  Home,
  Pencil,
  Plus,
  Star,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import type { ShellFavoritePath } from "../../types/domain";
import { launchSession, saveSettings } from "../../services/tauriBridge";
import {
  addShellFavorite,
  deriveDefaultFavoriteLabel,
  MAX_SHELL_FAVORITES,
  removeShellFavorite,
  updateShellFavorite,
} from "../../utils/shellFavorites";

const EMPTY_FAVS: ShellFavoritePath[] = [];

type SubView = "pick" | "add" | "edit";

export const StandaloneShellFavoriteModal = React.memo(
  function StandaloneShellFavoriteModal() {
    const mode = useUiStore((s) => s.standaloneShellModalMode);
    const closeModal = useUiStore((s) => s.closeStandaloneShellModal);
    const setSelectedCardKey = useUiStore((s) => s.setSelectedCardKey);
    const setSelectedAddress = useUiStore((s) => s.setSelectedAddress);
    const setAttachedAddress = useUiStore((s) => s.setAttachedAddress);
    const requestTerminalFocus = useUiStore((s) => s.requestTerminalFocus);
    const showToast = useUiStore((s) => s.showToast);

    const favorites = useAppStore(
      (s) => s.settings.shell_favorites ?? EMPTY_FAVS
    );

    const [subView, setSubView] = useState<SubView>(() =>
      favorites.length === 0 ? "add" : "pick"
    );
    const [editingId, setEditingId] = useState<string | null>(null);
    const [pathDraft, setPathDraft] = useState("");
    const [labelDraft, setLabelDraft] = useState("");
    const [selectedIdx, setSelectedIdx] = useState(0);
    const selectedIdxRef = useRef(0);
    selectedIdxRef.current = selectedIdx;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
      if (favorites.length === 0) {
        setSubView("add");
        setEditingId(null);
      } else if (selectedIdx >= favorites.length) {
        setSelectedIdx(Math.max(0, favorites.length - 1));
      }
    }, [favorites.length, selectedIdx]);

    const persistFavorites = useCallback(
      async (nextFavorites: ShellFavoritePath[]) => {
        const latestSettings = useAppStore.getState().settings;
        const nextSettings = {
          ...latestSettings,
          shell_favorites: nextFavorites,
        };
        useAppStore.getState().setSettings(nextSettings);
        await saveSettings(nextSettings);
      },
      []
    );

    const launchStandaloneAt = useCallback(
      async (cwd: string, label?: string) => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
          const addr = await launchSession({
            cwd: cwd.trim(),
            argv: [],
            name: label?.trim() || undefined,
            standalone: true,
          });
          closeModal();
          if (addr) {
            setSelectedCardKey(`ext::${addr}`);
            setSelectedAddress(addr);
            setAttachedAddress(addr);
            requestTerminalFocus();
          }
        } catch (err) {
          setError(`Shell 실행 실패: ${String(err)}`);
          showToast(`Shell 실행 실패: ${String(err)}`, "error");
        } finally {
          setBusy(false);
        }
      },
      [
        busy,
        closeModal,
        setSelectedCardKey,
        setSelectedAddress,
        setAttachedAddress,
        requestTerminalFocus,
        showToast,
      ]
    );

    const handleBrowseFolder = async () => {
      try {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: "독립 Shell 즐겨찾기 폴더 선택",
        });
        if (typeof picked === "string" && picked.trim()) {
          setPathDraft(picked);
          setError(null);
          if (!labelDraft.trim()) {
            setLabelDraft(deriveDefaultFavoriteLabel(picked));
          }
        }
      } catch (err) {
        setError(`폴더 선택 실패: ${String(err)}`);
      }
    };

    const startAdd = useCallback(() => {
      setEditingId(null);
      setPathDraft("");
      setLabelDraft("");
      setError(null);
      setSubView("add");
    }, []);

    const startEdit = useCallback((fav: ShellFavoritePath) => {
      setEditingId(fav.id);
      setPathDraft(fav.path);
      setLabelDraft(fav.label);
      setError(null);
      setSubView("edit");
    }, []);

    const handleDeleteFavorite = useCallback(
      async (fav: ShellFavoritePath) => {
        const prev = useAppStore.getState().settings.shell_favorites ?? EMPTY_FAVS;
        const next = removeShellFavorite(prev, fav.id);
        try {
          await persistFavorites(next);
          showToast(`"${fav.label}" 즐겨찾기에서 삭제됨`, "info", 1500);
        } catch (err) {
          useAppStore
            .getState()
            .setSettings({ ...useAppStore.getState().settings, shell_favorites: prev });
          showToast(`저장 실패: ${String(err)}`, "error");
        }
      },
      [persistFavorites, showToast]
    );

    const handleSaveForm = async (launchAfterSave: boolean) => {
      const trimmedPath = pathDraft.trim();
      if (!trimmedPath) {
        setError("폴더 경로를 입력하거나 선택해 주세요.");
        return;
      }

      const cur = useAppStore.getState().settings.shell_favorites ?? EMPTY_FAVS;
      if (subView === "edit" && editingId) {
        const res = updateShellFavorite(cur, editingId, {
          path: trimmedPath,
          label: labelDraft,
        });
        if (res.duplicate) {
          setError("이미 즐겨찾기에 등록된 경로입니다.");
          return;
        }
        try {
          await persistFavorites(res.next);
          showToast("즐겨찾기 경로가 수정되었습니다", "success", 1500);
          setSubView("pick");
          setEditingId(null);
        } catch (err) {
          setError(`저장 실패: ${String(err)}`);
        }
        return;
      }

      if (cur.length >= MAX_SHELL_FAVORITES) {
        setError(`즐겨찾기는 최대 ${MAX_SHELL_FAVORITES}개까지 등록할 수 있습니다.`);
        return;
      }
      const res = addShellFavorite(cur, {
        path: trimmedPath,
        label: labelDraft,
      });
      if (res.duplicate) {
        setError("이미 즐겨찾기에 등록된 경로입니다.");
        return;
      }
      if (!res.added) {
        setError("유효한 경로를 입력해 주세요.");
        return;
      }

      try {
        await persistFavorites(res.next);
        if (launchAfterSave) {
          await launchStandaloneAt(res.added.path, res.added.label);
        } else {
          showToast(`"${res.added.label}" 즐겨찾기 등록 완료`, "success", 1600);
          setPathDraft("");
          setLabelDraft("");
          setSubView("pick");
        }
      } catch (err) {
        setError(`저장 실패: ${String(err)}`);
      }
    };

    useEffect(() => {
      if (!mode) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (subView !== "pick" && favorites.length > 0) {
            setSubView("pick");
            setEditingId(null);
            setError(null);
          } else {
            closeModal();
          }
          return;
        }

        if (subView !== "pick" || favorites.length === 0) return;
        const activeTag = (document.activeElement as HTMLElement | null)?.tagName;
        if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;

        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSelectedIdx((idx) => (idx + 1) % favorites.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setSelectedIdx((idx) => (idx - 1 + favorites.length) % favorites.length);
        } else if (e.key === "Enter") {
          e.preventDefault();
          const target = favorites[selectedIdxRef.current];
          if (target) void launchStandaloneAt(target.path, target.label);
        } else if (/^[1-9]$/.test(e.key)) {
          const idx = Number(e.key) - 1;
          const target = favorites[idx];
          if (target) {
            e.preventDefault();
            void launchStandaloneAt(target.path, target.label);
          }
        }
      };

      window.addEventListener("keydown", onKeyDown, true);
      return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [
      mode,
      subView,
      favorites,
      closeModal,
      launchStandaloneAt,
    ]);

    if (!mode) return null;

    const isFormView = subView === "add" || subView === "edit";
    const isEmptyFirstTime = favorites.length === 0;

    return (
      <div
        onClick={closeModal}
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "rgba(0, 0, 0, 0.58)" }}
      >
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-lg rounded-[22px] shadow-2xl overflow-hidden flex flex-col"
          style={{
            background: "var(--modal-bg)",
            border: "1px solid var(--modal-border)",
            color: "var(--text-primary)",
          }}
        >
          {/* Header */}
          <div
            className="px-5 py-4 flex items-center justify-between gap-3"
            style={{ borderBottom: "1px solid var(--divider)" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-8 h-8 rounded-[10px] inline-flex items-center justify-center shrink-0"
                style={{
                  background: "var(--accent-soft)",
                  border: "1px solid var(--accent-border)",
                  color: "var(--accent)",
                }}
              >
                {isFormView ? (
                  <Star className="w-4 h-4" />
                ) : (
                  <Terminal className="w-4 h-4" />
                )}
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold tracking-tight truncate">
                  {subView === "edit"
                    ? "독립 Shell 즐겨찾기 수정"
                    : isEmptyFirstTime
                    ? "독립 Shell 즐겨찾기 등록"
                    : subView === "add"
                    ? "새 독립 Shell 즐겨찾기 추가"
                    : mode === "manage"
                    ? "독립 Shell 즐겨찾기 관리"
                    : "독립 Shell 경로 선택"}
                </h2>
                <p
                  className="text-[11px] truncate"
                  style={{ color: "var(--text-muted)" }}
                >
                  {isEmptyFirstTime
                    ? "등록된 즐겨찾기가 없습니다. 자주 여는 폴더를 먼저 등록해 주세요."
                    : isFormView
                    ? "경로와 별칭을 지정하면 다음부터 1클릭으로 열 수 있습니다."
                    : "클릭 또는 숫자(1~9) · ↑↓ + Enter로 독립 PowerShell 실행"}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={closeModal}
              title="닫기 (Esc)"
              className="p-1.5 rounded-full hover:bg-black/20 cursor-pointer shrink-0"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="p-5 space-y-4">
            {isFormView ? (
              <div className="space-y-3.5">
                <div className="space-y-1.5">
                  <label
                    className="block text-xs font-bold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    시작 폴더 경로
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      autoFocus
                      value={pathDraft}
                      onChange={(e) => {
                        setPathDraft(e.target.value);
                        setError(null);
                      }}
                      placeholder="예: C:\Workspace\my-scripts"
                      className="flex-1 h-9 px-3 rounded-xl text-xs font-mono-code focus:outline-none"
                      style={{
                        background: "var(--input-bg)",
                        border: "1px solid var(--input-border)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleBrowseFolder()}
                      className="jjdr-pill h-9 px-3 rounded-xl inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0"
                      style={{ color: "var(--text-primary)" }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>폴더 선택…</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    className="block text-xs font-bold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    별칭 (선택)
                  </label>
                  <input
                    type="text"
                    value={labelDraft}
                    onChange={(e) => setLabelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleSaveForm(subView === "add");
                      }
                    }}
                    placeholder="비워두면 폴더명으로 자동 설정됩니다"
                    className="w-full h-9 px-3 rounded-xl text-xs focus:outline-none"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>

                {error && (
                  <p
                    className="text-xs font-semibold"
                    style={{ color: "var(--action-fg)" }}
                  >
                    {error}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                  <div>
                    {!isEmptyFirstTime ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSubView("pick");
                          setEditingId(null);
                          setError(null);
                        }}
                        className="jjdr-pill px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        ← 목록으로
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void launchStandaloneAt("")}
                        className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                        style={{ color: "var(--text-secondary)" }}
                        title="즐겨찾기 없이 OS 기본 홈 폴더로 바로 엽니다"
                      >
                        <Home className="w-3.5 h-3.5" />
                        <span>기본 경로(Home)로 열기</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {subView === "add" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSaveForm(false)}
                        className="jjdr-pill px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                        style={{ color: "var(--text-primary)" }}
                      >
                        등록만
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSaveForm(subView === "add")}
                      className="jjdr-primary-btn px-4 py-2 rounded-full text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {subView === "edit" ? "수정 저장" : "등록하고 열기"}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-xs font-bold"
                    style={{ color: "var(--text-muted)" }}
                  >
                    등록된 즐겨찾기 ({favorites.length})
                  </span>
                  <button
                    type="button"
                    onClick={startAdd}
                    className="jjdr-pill inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                    style={{ color: "var(--accent)" }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>새 즐겨찾기 추가</span>
                  </button>
                </div>

                {error && (
                  <p
                    className="text-xs font-semibold"
                    style={{ color: "var(--action-fg)" }}
                  >
                    {error}
                  </p>
                )}

                <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                  {favorites.map((fav, idx) => {
                    const isFocused = idx === selectedIdx;
                    return (
                      <div
                        key={fav.id}
                        onClick={() => void launchStandaloneAt(fav.path, fav.label)}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        className="group rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer transition-colors"
                        style={{
                          background: isFocused
                            ? "var(--card-hover-bg)"
                            : "var(--input-bg)",
                          border: isFocused
                            ? "1.5px solid var(--accent-border)"
                            : "1px solid var(--input-border)",
                        }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <span
                            className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-[11px] font-mono-code font-bold shrink-0"
                            style={{
                              background: isFocused
                                ? "var(--accent-soft)"
                                : "var(--pill-bg)",
                              color: isFocused
                                ? "var(--accent)"
                                : "var(--text-muted)",
                            }}
                          >
                            {idx < 9 ? idx + 1 : "•"}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-xs font-bold truncate"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {fav.label}
                            </div>
                            <div
                              className="text-[11px] font-mono-code truncate"
                              style={{ color: "var(--text-muted)" }}
                              title={fav.path}
                            >
                              {fav.path}
                            </div>
                          </div>
                        </div>

                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-1 shrink-0"
                        >
                          <button
                            type="button"
                            onClick={() => startEdit(fav)}
                            title="경로 / 별칭 수정"
                            className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer opacity-70 hover:opacity-100"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteFavorite(fav)}
                            title="즐겨찾기 삭제"
                            className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer opacity-70 hover:opacity-100"
                            style={{ color: "var(--action-fg)" }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div
                  className="pt-2 flex items-center justify-between gap-2"
                  style={{ borderTop: "1px solid var(--divider)" }}
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void launchStandaloneAt("")}
                    className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Home className="w-3.5 h-3.5" />
                    <span>홈 디렉토리(기본)로 열기</span>
                  </button>

                  <button
                    type="button"
                    onClick={closeModal}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold hover:bg-white/10 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    닫기
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
