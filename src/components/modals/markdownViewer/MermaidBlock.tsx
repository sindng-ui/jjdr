import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { getThemePreset } from "../../../utils/themes";

let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;
let mermaidInitKey: string | null = null;
let mermaidRenderSeq = 0;

const MAX_SVG_CACHE = 32;
const MAX_SVG_CACHE_BYTES = 4 * 1024 * 1024;
const svgCache = new Map<string, string>();
let svgCacheBytes = 0;

function setCachedSvg(key: string, svg: string) {
  const existing = svgCache.get(key);
  if (existing !== undefined) {
    svgCacheBytes -= existing.length;
    svgCache.delete(key);
  }
  while (
    svgCache.size >= MAX_SVG_CACHE ||
    (svgCache.size > 0 && svgCacheBytes + svg.length > MAX_SVG_CACHE_BYTES)
  ) {
    const firstKey = svgCache.keys().next().value;
    if (firstKey === undefined) break;
    const evicted = svgCache.get(firstKey);
    if (evicted) svgCacheBytes -= evicted.length;
    svgCache.delete(firstKey);
  }
  svgCache.set(key, svg);
  svgCacheBytes += svg.length;
}

async function renderMermaidSvg(code: string, isLight: boolean): Promise<string> {
  const cacheKey = `${isLight ? "L" : "D"}::${code}`;
  const cached = svgCache.get(cacheKey);
  if (cached) return cached;

  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid");
  }
  const mod = await mermaidModulePromise;
  const mermaid = mod.default;

  const themeKey = isLight ? "light" : "dark";
  if (mermaidInitKey !== themeKey) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: isLight ? "default" : "dark",
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      flowchart: { useMaxWidth: true, htmlLabels: true },
      sequence: { useMaxWidth: true },
    });
    mermaidInitKey = themeKey;
  }

  const renderId = `jjdr_mmd_${++mermaidRenderSeq}`;
  try {
    const { svg } = await mermaid.render(renderId, code);
    setCachedSvg(cacheKey, svg);
    return svg;
  } catch (err) {
    // Clean up any detached error container Mermaid may append to document.body
    if (typeof document !== "undefined") {
      document.getElementById(`d${renderId}`)?.remove();
      document.getElementById(renderId)?.remove();
    }
    throw err;
  }
}

interface MermaidBlockProps {
  code: string;
}

export const MermaidBlock = React.memo(function MermaidBlock({
  code,
}: MermaidBlockProps) {
  const themeId = useAppStore((s) => s.settings.theme);
  const isLight = useMemo(() => getThemePreset(themeId).isLight, [themeId]);

  const [svgHtml, setSvgHtml] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [copied, setCopied] = useState(false);
  const [isNearViewport, setIsNearViewport] = useState(
    () => typeof IntersectionObserver === "undefined"
  );
  const cardHostRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fullscreen inspect lightbox inside modal
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lbZoom, setLbZoom] = useState(100);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const lightboxSvgRef = useRef<HTMLDivElement>(null);
  const panRafRef = useRef<number | null>(null);
  const latestPanRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current);
    };
  }, []);

  // Lazy-trigger Mermaid compilation only once block nears viewport
  useEffect(() => {
    if (isNearViewport) return;
    const el = cardHostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "250px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isNearViewport]);

  useEffect(() => {
    if (!isNearViewport) return;
    let cancelled = false;
    setErrorMsg(null);
    void renderMermaidSvg(code, isLight)
      .then((svg) => {
        if (!cancelled) {
          setSvgHtml(svg);
          setErrorMsg(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSvgHtml(null);
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, isLight, isNearViewport]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setLightboxOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [lightboxOpen]);

  const handleCopy = useCallback(() => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 1200);
    });
  }, [code]);

  const openLightbox = useCallback(() => {
    setLbZoom(115);
    latestPanRef.current = { x: 0, y: 0 };
    setPan({ x: 0, y: 0 });
    setLightboxOpen(true);
  }, []);

  return (
    <div ref={cardHostRef} className="md-mermaid-card">
      <div className="md-mermaid-toolbar">
        <span className="md-code-lang">mermaid</span>
        <div className="flex items-center gap-1">
          {!showSource && svgHtml && (
            <>
              <button
                type="button"
                onClick={() => setZoomPct((z) => Math.max(40, z - 20))}
                title="축소"
                className="md-mermaid-tool-btn"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <span className="text-[10.5px] font-mono-code tabular-nums px-1 opacity-80">
                {zoomPct}%
              </span>
              <button
                type="button"
                onClick={() => setZoomPct((z) => Math.min(240, z + 20))}
                title="확대"
                className="md-mermaid-tool-btn"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
              {zoomPct !== 100 && (
                <button
                  type="button"
                  onClick={() => setZoomPct(100)}
                  title="100% 초기화"
                  className="md-mermaid-tool-btn"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={openLightbox}
                title="전체 확대 보기"
                className="md-mermaid-tool-btn"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="md-mermaid-tool-btn inline-flex items-center gap-1"
            title={showSource ? "다이어그램 보기" : "원본 코드 보기"}
          >
            {showSource ? (
              <>
                <Eye className="w-3 h-3" />
                <span>Diagram</span>
              </>
            ) : (
              <>
                <Code2 className="w-3 h-3" />
                <span>Source</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="md-mermaid-tool-btn inline-flex items-center gap-1"
            title="Mermaid 코드 복사"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3" />
                <span>Copied!</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div className="p-3.5 space-y-2.5 md-mermaid-error-box">
          <div
            className="flex items-start gap-2 text-xs rounded-xl px-3 py-2"
            style={{
              background: "var(--action-soft)",
              border: "1px solid var(--action-border)",
              color: "var(--action-fg)",
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-bold">Mermaid 구문 렌더링 오류</div>
              <div className="font-mono-code text-[11px] opacity-90 break-words mt-0.5">
                {errorMsg}
              </div>
            </div>
          </div>
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      ) : showSource ? (
        <pre>
          <code>{code}</code>
        </pre>
      ) : !svgHtml ? (
        <div
          className="py-8 text-center text-xs font-mono-code"
          style={{ color: "var(--text-muted)" }}
        >
          Rendering Mermaid diagram...
        </div>
      ) : (
        <div className="md-mermaid-viewport">
          <div
            className="md-mermaid-svg-wrap"
            style={{
              transform: `scale(${zoomPct / 100})`,
              transformOrigin: "top center",
            }}
            dangerouslySetInnerHTML={{ __html: svgHtml }}
          />
        </div>
      )}

      {lightboxOpen && svgHtml && (
        <div
          data-md-mermaid-zoom="true"
          className="fixed inset-0 z-[70] flex items-center justify-center p-6"
          style={{ background: "rgba(0, 0, 0, 0.72)" }}
        >
          <div className="jjdr-modal w-[92vw] h-[88vh] rounded-[22px] overflow-hidden flex flex-col">
            <div
              className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0"
              style={{ borderBottom: "1px solid var(--divider)" }}
            >
              <span
                className="text-xs font-bold font-mono-code"
                style={{ color: "var(--text-primary)" }}
              >
                Mermaid Diagram Inspector (드래그 이동 · Ctrl+휠 확대)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setLbZoom((z) => Math.max(30, z - 20))}
                  className="jjdr-pill p-1.5 rounded-full cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span
                  className="text-xs font-mono-code tabular-nums min-w-[44px] text-center"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {lbZoom}%
                </span>
                <button
                  type="button"
                  onClick={() => setLbZoom((z) => Math.min(350, z + 20))}
                  className="jjdr-pill p-1.5 rounded-full cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLbZoom(100);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="jjdr-pill p-1.5 rounded-full cursor-pointer"
                  title="초기화"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  title="닫기 (Esc)"
                  className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              onWheel={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  setLbZoom((z) =>
                    Math.min(350, Math.max(30, z + (e.deltaY < 0 ? 15 : -15)))
                  );
                }
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                latestPanRef.current = { x: pan.x, y: pan.y };
                dragRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pan.x,
                  origY: pan.y,
                };
              }}
              onPointerMove={(e) => {
                if (!dragRef.current) return;
                latestPanRef.current = {
                  x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
                  y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
                };
                if (panRafRef.current === null) {
                  panRafRef.current = requestAnimationFrame(() => {
                    panRafRef.current = null;
                    const el = lightboxSvgRef.current;
                    if (el) {
                      const p = latestPanRef.current;
                      el.style.transform = `translate(${p.x}px, ${p.y}px) scale(${lbZoom / 100})`;
                    }
                  });
                }
              }}
              onPointerUp={() => {
                if (!dragRef.current) return;
                dragRef.current = null;
                if (panRafRef.current !== null) {
                  cancelAnimationFrame(panRafRef.current);
                  panRafRef.current = null;
                }
                setPan({ ...latestPanRef.current });
              }}
              onPointerCancel={() => {
                if (!dragRef.current) return;
                dragRef.current = null;
                if (panRafRef.current !== null) {
                  cancelAnimationFrame(panRafRef.current);
                  panRafRef.current = null;
                }
                setPan({ ...latestPanRef.current });
              }}
              className="flex-1 min-h-0 overflow-hidden flex items-center justify-center cursor-grab active:cursor-grabbing select-none p-6"
              style={{ background: "var(--input-bg)" }}
            >
              <div
                ref={lightboxSvgRef}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${lbZoom / 100})`,
                  transformOrigin: "center center",
                }}
                className="md-mermaid-svg-wrap"
                dangerouslySetInnerHTML={{ __html: svgHtml }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
