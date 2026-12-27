import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Check,
  ExternalLink,
  FileText,
  Search,
  SkipForward,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import {
  flowListArchives,
  flowReadArchiveDoc,
} from "../../services/tauriFlowBridge";
import { openExternalUrl } from "../../services/tauriBridge";
import { renderMarkdownDocumentAsync } from "../../utils/markdownWorkerClient";
import { FLOW_STAGE_META } from "../../utils/flowMachine";
import { getEffectiveFlowPipeline } from "../../utils/flowRegistry";
import type { FlowArchiveSummary } from "../../types/flow";
import "../../styles/githubMarkdown.css";

const ARCHIVE_DATE_FMT = new Intl.DateTimeFormat("ko-KR", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatArchiveDate(ms: number): string {
  try {
    return ARCHIVE_DATE_FMT.format(new Date(ms));
  } catch {
    return "";
  }
}

/**
 * Lazy-loaded permanent Flow Archive browser (`%APPDATA%/jjdr/flow-archive/`).
 * Zero-Blur, 0-cost when closed.
 */
export const FlowArchiveModal = React.memo(function FlowArchiveModal() {
  const open = useFlowStore((s) => s.flowArchiveModalOpen);
  const setOpen = useFlowStore((s) => s.setFlowArchiveModalOpen);
  const projects = useAppStore((s) => s.projects);

  const [items, setItems] = useState<FlowArchiveSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [projectFilter, setProjectFilter] = useState<string>("");
  const [query, setQuery] = useState("");
  const [selectedArchive, setSelectedArchive] =
    useState<FlowArchiveSummary | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<string | null>(null);
  const [renderedHtml, setRenderedHtml] = useState<string>("");
  const [docLoading, setDocLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    void flowListArchives(projectFilter || null)
      .then((list) => {
        if (cancelled) return;
        setItems(list);
        setSelectedArchive((prev) =>
          prev && list.some((it) => it.archive_id === prev.archive_id)
            ? prev
            : list[0] ?? null
        );
      })
      .catch((err) => {
        if (!cancelled) {
          useUiStore.getState().showToast(String(err), "error");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectFilter]);

  useEffect(() => {
    if (!selectedArchive) {
      setSelectedDoc(null);
      setRenderedHtml("");
      return;
    }
    const first = selectedArchive.doc_files[0] ?? null;
    setSelectedDoc(first);
  }, [selectedArchive]);

  useEffect(() => {
    if (!open || !selectedArchive || !selectedDoc) {
      setRenderedHtml("");
      setDocLoading(false);
      return;
    }
    let cancelled = false;
    const ctrl = new AbortController();
    setDocLoading(true);
    void flowReadArchiveDoc(selectedArchive.archive_dir, selectedDoc)
      .then((md) => renderMarkdownDocumentAsync(md, ctrl.signal))
      .then((res) => {
        if (!cancelled) setRenderedHtml(res.html);
      })
      .catch(() => {
        if (!cancelled) setRenderedHtml("<p>문서를 불러오지 못했습니다.</p>");
      })
      .finally(() => {
        if (!cancelled) setDocLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [open, selectedArchive, selectedDoc]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.goal.toLowerCase().includes(q) ||
        it.branch.toLowerCase().includes(q) ||
        it.project_name.toLowerCase().includes(q) ||
        (it.pr_number !== null &&
          it.pr_number !== undefined &&
          `#${it.pr_number}`.includes(q))
    );
  }, [items, query]);

  useEffect(() => {
    setSelectedArchive((prev) => {
      if (prev && filtered.some((it) => it.archive_id === prev.archive_id)) {
        return prev;
      }
      return filtered[0] ?? null;
    });
  }, [filtered]);

  const handleMdLinkOrCopy = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      // Only handle primary click or middle-button wheel click (never right-click contextmenu)
      if (e.type === "auxclick" && e.button !== 1) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest<HTMLElement>("[data-copy-code]");
      if (copyBtn && e.type === "click") {
        e.preventDefault();
        e.stopPropagation();
        const codeEl = copyBtn.closest("pre")?.querySelector("code");
        const raw = codeEl?.textContent ?? copyBtn.getAttribute("data-copy-code") ?? "";
        if (raw && typeof navigator !== "undefined" && navigator.clipboard) {
          void navigator.clipboard
            .writeText(raw)
            .then(() => {
              useUiStore.getState().showToast("코드를 복사했습니다.", "info", 1800);
            })
            .catch(() => {});
        }
        return;
      }

      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      e.preventDefault();
      e.stopPropagation();
      const href = (anchor.getAttribute("href") ?? "").trim();
      if (!href) return;
      if (href.startsWith("#")) {
        try {
          const id = decodeURIComponent(href.slice(1));
          const el = id ? document.getElementById(id) : null;
          el?.scrollIntoView({ behavior: "smooth", block: "start" });
        } catch {
          // Ignore malformed hash
        }
        return;
      }
      if (/^(?:https?:|mailto:)/i.test(href)) {
        void openExternalUrl(href);
      }
    },
    []
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
      onClick={() => setOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="jjdr-modal w-full max-w-5xl h-[82vh] rounded-[22px] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 flex items-center justify-between gap-3 flex-wrap shrink-0"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Archive className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
            <h3
              className="text-sm font-extrabold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              Flow 영구 아카이브
            </h3>
            <span
              className="text-[11px] font-mono-code px-2 py-0.5 rounded-full shrink-0"
              style={{
                background: "var(--pill-bg)",
                color: "var(--text-muted)",
              }}
            >
              {filtered.length}건
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="jjdr-input px-3 py-1.5 rounded-full text-xs max-w-[180px]"
            >
              <option value="">전체 프로젝트</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <div className="relative min-w-0">
              <Search
                className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--text-faint)" }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="목표·브랜치·#PR 검색…"
                className="jjdr-input pl-8 pr-3 py-1.5 rounded-full text-xs w-48 max-w-full"
              />
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Archive List + Right Document Preview */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div
            className="w-80 shrink-0 overflow-y-auto p-3 flex flex-col gap-1.5"
            style={{ borderRight: "1px solid var(--divider)" }}
          >
            {loading ? (
              <div
                className="p-6 text-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                아카이브 불러오는 중…
              </div>
            ) : filtered.length === 0 ? (
              <div
                className="p-6 text-center text-xs leading-relaxed"
                style={{ color: "var(--text-muted)" }}
              >
                {items.length > 0 ? (
                  <>
                    검색 조건에 일치하는 아카이브가 없습니다.
                    <br />
                    검색어를 지우거나 프로젝트 필터를 변경해 보세요.
                  </>
                ) : (
                  <>
                    보관된 Flow 문서가 없습니다.
                    <br />
                    Flow Worktree를 머지·정리하면 이곳에 자동 보관됩니다.
                  </>
                )}
              </div>
            ) : (
              filtered.map((item) => {
                const active = selectedArchive?.archive_id === item.archive_id;
                return (
                  <button
                    key={item.archive_id}
                    type="button"
                    onClick={() => setSelectedArchive(item)}
                    className="w-full text-left p-3 rounded-2xl flex flex-col gap-1.5 cursor-pointer transition-colors"
                    style={
                      active
                        ? {
                            background: "var(--accent-soft)",
                            border: "1px solid var(--accent-border)",
                          }
                        : {
                            background: "var(--card-bg)",
                            border: "1px solid var(--card-border)",
                          }
                    }
                  >
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span
                        className="font-bold truncate"
                        style={{ color: "var(--accent)" }}
                      >
                        {item.project_name}
                      </span>
                      <span
                        className="font-mono-code shrink-0"
                        style={{ color: "var(--text-faint)" }}
                      >
                        {formatArchiveDate(item.archived_ms)}
                      </span>
                    </div>
                    <div
                      className="text-xs font-bold line-clamp-2"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.goal || item.branch}
                    </div>
                    <div className="flex items-center justify-between gap-1 text-[10.5px] font-mono-code">
                      <span
                        className="truncate"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {item.branch}
                      </span>
                      {item.pr_number && (
                        <span
                          className="shrink-0 font-bold"
                          style={{ color: "var(--ready-fg)" }}
                        >
                          #{item.pr_number}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {!selectedArchive ? (
              <div
                className="flex-1 flex items-center justify-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                왼쪽에서 아카이브 아이템을 선택하세요.
              </div>
            ) : (
              <>
                <div
                  className="px-4 py-3 flex flex-col gap-2 shrink-0"
                  style={{
                    background: "var(--card-bg)",
                    borderBottom: "1px solid var(--divider)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div
                        className="text-sm font-extrabold truncate"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {selectedArchive.goal || selectedArchive.branch}
                      </div>
                      <div
                        className="text-[11px] font-mono-code truncate"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {selectedArchive.project_name} · {selectedArchive.branch}
                      </div>
                    </div>
                    {selectedArchive.pr_url && (
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(selectedArchive.pr_url!)}
                        className="jjdr-pill inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>
                          PR #{selectedArchive.pr_number ?? "열기"}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Stage summary + Doc tabs */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 flex-wrap">
                      {getEffectiveFlowPipeline(selectedArchive).map((s) => {
                        const status = selectedArchive.stages?.[s]?.status;
                        return (
                          <span
                            key={s}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold"
                            style={
                              status === "done"
                                ? {
                                    background: "var(--ready-soft)",
                                    color: "var(--ready-fg)",
                                  }
                                : status === "skipped"
                                ? {
                                    background: "var(--pill-bg)",
                                    color: "var(--text-faint)",
                                  }
                                : {
                                    background: "var(--pill-bg)",
                                    color: "var(--text-muted)",
                                  }
                            }
                          >
                            {status === "done" ? (
                              <Check className="w-2.5 h-2.5" />
                            ) : status === "skipped" ? (
                              <SkipForward className="w-2.5 h-2.5" />
                            ) : null}
                            {FLOW_STAGE_META[s].shortLabel}
                          </span>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {selectedArchive.doc_files.map((fname) => (
                        <button
                          key={fname}
                          type="button"
                          onClick={() => setSelectedDoc(fname)}
                          className={`jjdr-pill inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono-code cursor-pointer ${
                            selectedDoc === fname ? "jjdr-pill-active font-bold" : ""
                          }`}
                          style={
                            selectedDoc === fname
                              ? undefined
                              : { color: "var(--text-secondary)" }
                          }
                        >
                          <FileText className="w-3 h-3" />
                          <span>{fname}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-6">
                  {docLoading ? (
                    <div
                      className="text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      문서 렌더링 중…
                    </div>
                  ) : selectedDoc && renderedHtml ? (
                    <div
                      className="jjdr-md-body"
                      onClick={handleMdLinkOrCopy}
                      onAuxClick={handleMdLinkOrCopy}
                      dangerouslySetInnerHTML={{ __html: renderedHtml }}
                    />
                  ) : (
                    <div
                      className="text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      보관된 마크다운 문서가 없습니다.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
