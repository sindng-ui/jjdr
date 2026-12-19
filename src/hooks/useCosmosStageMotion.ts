import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useUiStore } from "../store/useUiStore";
import {
  COSMOS_ACTIVE_CENTER,
  type CosmosLayoutNode,
} from "../utils/zenDispatchCosmos";

export interface CosmosSignalSpec {
  id: string;
  phase: number;
  speed: number;
}

interface UseCosmosStageMotionParams {
  motionEnabled: boolean;
  activeProjectId: string;
  positions: Record<string, CosmosLayoutNode>;
  hoveredCardKey: string | null;
  signalSpecs: readonly CosmosSignalSpec[];
  stageRef: React.RefObject<HTMLDivElement | null>;
  trailSvgRef: React.RefObject<SVGSVGElement | null>;
  rippleLayerRef: React.RefObject<HTMLDivElement | null>;
  bodyElsRef: React.RefObject<Map<string, HTMLDivElement>>;
  signalPathRefs: React.RefObject<Map<string, SVGPathElement>>;
  signalDotRefs: React.RefObject<Map<string, SVGCircleElement>>;
}

export interface CosmosSvgArcOptions {
  x1Pct: number;
  y1Pct: number;
  x2Pct: number;
  y2Pct: number;
  color: string;
  strokeWidth: number;
  maxAlpha: number;
  bendX: number;
  bendY: number;
  durationMs: number;
}

/**
 * Encapsulates calm 60fps floating motion, project-switch bloom, click ripples,
 * and imperative 230ms/340ms SVG light trails for Zen Dispatch Cosmos.
 * Automatically pauses to 0-CPU when minimized, hidden, low-power, or reduced-motion.
 */
export function useCosmosStageMotion({
  motionEnabled,
  activeProjectId,
  positions,
  hoveredCardKey,
  signalSpecs,
  stageRef,
  trailSvgRef,
  rippleLayerRef,
  bodyElsRef,
  signalPathRefs,
  signalDotRefs,
}: UseCosmosStageMotionParams) {
  const lowPower = useAppStore((s) => s.settings.low_power_animations ?? false);
  const mainInBackground = useUiStore((s) => s.mainInBackground);

  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false
  );
  const [pageHidden, setPageHidden] = useState(() =>
    typeof document !== "undefined" ? document.hidden : false
  );

  const motionActive =
    motionEnabled && !lowPower && !mainInBackground && !reducedMotion && !pageHidden;

  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const hoveredRef = useRef(hoveredCardKey);
  hoveredRef.current = hoveredCardKey;
  const signalSpecsRef = useRef(signalSpecs);
  signalSpecsRef.current = signalSpecs;

  const bloomRef = useRef<{
    projectId: string;
    startMs: number;
    order: Map<string, number>;
  } | null>(null);
  const stageSizeRef = useRef<{ w: number; h: number }>({ w: 800, h: 560 });
  const pathLengthCacheRef = useRef<WeakMap<SVGPathElement, { d: string; len: number }>>(
    new WeakMap()
  );
  const animIdsRef = useRef<Set<number>>(new Set());
  const timerIdsRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  // Cache stage dimensions via ResizeObserver so 60fps rAF never triggers layout reflow
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        stageSizeRef.current = { w: r.width, h: r.height };
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageRef]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMq = () => setReducedMotion(mq.matches);
    mq.addEventListener?.("change", onMq);
    const onVis = () => setPageHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      mq.removeEventListener?.("change", onMq);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    const animIds = animIdsRef.current;
    const timerIds = timerIdsRef.current;
    return () => {
      for (const id of animIds) cancelAnimationFrame(id);
      animIds.clear();
      for (const id of timerIds) clearTimeout(id);
      timerIds.clear();
    };
  }, []);

  const startBloom = useCallback((projectId: string, orderedCardKeys: string[]) => {
    const order = new Map<string, number>();
    orderedCardKeys.forEach((k, idx) => order.set(k, idx));
    bloomRef.current = { projectId, startMs: performance.now(), order };
  }, []);

  const spawnRipple = useCallback(
    (xPct: number, yPct: number, color: string) => {
      if (!motionActive || !rippleLayerRef.current) return;
      const el = document.createElement("span");
      el.className = "zen-dispatch-ripple";
      el.style.left = `${xPct}%`;
      el.style.top = `${yPct}%`;
      el.style.border = `2px solid ${color}`;
      rippleLayerRef.current.appendChild(el);
      const tid = setTimeout(() => {
        timerIdsRef.current.delete(tid);
        el.remove();
      }, 560);
      timerIdsRef.current.add(tid);
    },
    [motionActive, rippleLayerRef]
  );

  const animateSvgArc = useCallback(
    (opts: CosmosSvgArcOptions) => {
      if (!motionActive || !trailSvgRef.current) return;
      const svg = trailSvgRef.current;
      const x1 = (opts.x1Pct / 100) * 1000;
      const y1 = (opts.y1Pct / 100) * 610;
      const x2 = (opts.x2Pct / 100) * 1000;
      const y2 = (opts.y2Pct / 100) * 610;
      const mx = (x1 + x2) / 2 + opts.bendX;
      const my = (y1 + y2) / 2 + opts.bendY;
      const d = `M ${x1} ${y1} Q ${mx} ${my}, ${x2} ${y2}`;

      const ns = "http://www.w3.org/2000/svg";
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", opts.color);
      path.setAttribute("stroke-width", String(opts.strokeWidth));
      path.setAttribute("stroke-linecap", "round");
      svg.appendChild(path);

      const dot = document.createElementNS(ns, "circle");
      dot.setAttribute("r", String(opts.strokeWidth + 1.2));
      dot.setAttribute("fill", opts.color);
      svg.appendChild(dot);

      const len = path.getTotalLength();
      const start = performance.now();
      let curId = 0;

      const step = (now: number) => {
        animIdsRef.current.delete(curId);
        const p = Math.min(1, (now - start) / opts.durationMs);
        const eased = 1 - Math.pow(1 - p, 3);
        const pt = path.getPointAtLength(eased * len);
        dot.setAttribute("cx", pt.x.toFixed(1));
        dot.setAttribute("cy", pt.y.toFixed(1));
        const tailLen = Math.min(len * 0.38, eased * len);
        path.setAttribute(
          "stroke-dasharray",
          `${tailLen.toFixed(1)} ${len.toFixed(1)}`
        );
        path.setAttribute(
          "stroke-dashoffset",
          `${(-(eased * len - tailLen)).toFixed(1)}`
        );
        const alpha = (p < 0.72 ? 1 : 1 - (p - 0.72) / 0.28) * opts.maxAlpha;
        path.setAttribute("opacity", alpha.toFixed(2));
        dot.setAttribute("opacity", alpha.toFixed(2));
        if (p < 1) {
          curId = requestAnimationFrame(step);
          animIdsRef.current.add(curId);
        } else {
          path.remove();
          dot.remove();
        }
      };
      curId = requestAnimationFrame(step);
      animIdsRef.current.add(curId);
    },
    [motionActive, trailSvgRef]
  );

  // Calm 60fps floating + bloom + signal-dot loop (0-CPU when !motionActive)
  useEffect(() => {
    if (!motionActive) {
      for (const el of bodyElsRef.current.values()) {
        el.style.transform = "";
      }
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      const t = now * 0.001;
      const { w: stageW, h: stageH } = stageSizeRef.current;
      const posMap = positionsRef.current;
      const hovered = hoveredRef.current;
      const bloom = bloomRef.current;
      let bloomStillRunning = false;

      for (const [cardKey, el] of bodyElsRef.current.entries()) {
        const b = posMap[cardKey];
        if (!b) continue;

        let bx = 0;
        let by = 0;
        let scale = 1;

        if (bloom && bloom.projectId === activeProjectId) {
          const idx = bloom.order.get(cardKey) ?? 0;
          const elapsed = now - (bloom.startMs + idx * 16);
          if (elapsed < 300) {
            bloomStillRunning = true;
            const p = Math.max(0, Math.min(1, elapsed / 300));
            const eased = 1 - Math.pow(1 - p, 3);
            const fromDx = ((COSMOS_ACTIVE_CENTER.x - b.x) / 100) * stageW;
            const fromDy = ((COSMOS_ACTIVE_CENTER.y - b.y) / 100) * stageH;
            bx = fromDx * (1 - eased);
            by = fromDy * (1 - eased);
            scale = 0.72 + 0.28 * eased;
          }
        }

        if (hovered === cardKey) {
          el.style.transform = `translate3d(${bx.toFixed(1)}px, ${by.toFixed(
            1
          )}px, 0) scale(${(scale * 1.05).toFixed(3)})`;
        } else {
          const ampX = b.ring === 0 ? 2.2 : 2.6;
          const ampY = b.ring === 0 ? 2.4 : 2.8;
          const fx = Math.sin(t * b.speed + b.phase) * ampX;
          const fy = Math.cos(t * b.speed * 0.85 + b.phase * 1.2) * ampY;
          el.style.transform = `translate3d(${(bx + fx).toFixed(2)}px, ${(
            by + fy
          ).toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
        }
      }

      if (bloom && !bloomStillRunning) bloomRef.current = null;

      for (const spec of signalSpecsRef.current) {
        const pathEl = signalPathRefs.current.get(spec.id);
        const dotEl = signalDotRefs.current.get(spec.id);
        if (!pathEl || !dotEl) continue;
        const dAttr = pathEl.getAttribute("d") || "";
        const cached = pathLengthCacheRef.current.get(pathEl);
        let totalLen: number;
        if (cached && cached.d === dAttr) {
          totalLen = cached.len;
        } else {
          totalLen = pathEl.getTotalLength();
          pathLengthCacheRef.current.set(pathEl, { d: dAttr, len: totalLen });
        }
        if (totalLen <= 0) continue;
        const prog = (t * spec.speed + spec.phase) % 1;
        const pt = pathEl.getPointAtLength(prog * totalLen);
        dotEl.setAttribute("cx", pt.x.toFixed(1));
        dotEl.setAttribute("cy", pt.y.toFixed(1));
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    motionActive,
    activeProjectId,
    stageRef,
    bodyElsRef,
    signalPathRefs,
    signalDotRefs,
  ]);

  return { motionActive, startBloom, spawnRipple, animateSvgArc };
}
