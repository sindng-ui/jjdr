import React, { useEffect, useRef } from "react";
import { COSMOS_ACTIVE_CENTER, mulberry32 } from "../../utils/zenDispatchCosmos";

export interface CosmosWarpEvent {
  id: number;
  color: string;
}

interface ZenDispatchCosmosCanvasProps {
  activeColor: string;
  warpEvent: CosmosWarpEvent | null;
  motionActive: boolean;
}

const WARP_DURATION_MS = 300;

/**
 * Zero-Blur calm cosmic background canvas for Zen Dispatch.
 * Draws static low-contrast flow lines, center corona, and stars (0-CPU at rest).
 * On project switch (when `motionActive`), plays a single-shot 300ms radial
 * star-streak + subtle shockwave ring and immediately returns to static 0-CPU idle.
 */
export const ZenDispatchCosmosCanvas = React.memo(
  function ZenDispatchCosmosCanvas({
    activeColor,
    warpEvent,
    motionActive,
  }: ZenDispatchCosmosCanvasProps) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const warpRafRef = useRef<number | null>(null);
    const activeColorRef = useRef(activeColor);
    activeColorRef.current = activeColor;

    const drawFrame = useRef<
      (warpProgress: number, warpColor: string | null) => void
    >(() => {});

    drawFrame.current = (warpProgress: number, warpColor: string | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const cs = getComputedStyle(document.documentElement);
      const isLight = cs.colorScheme.includes("light");
      const fg = cs.getPropertyValue("--text-primary").trim() || "#e5e7eb";
      const accentFallback =
        cs.getPropertyValue("--accent").trim() || "#7c8cf8";
      const c2 = cs.getPropertyValue("--ready-fg").trim() || "#4dc49c";
      const c3 = cs.getPropertyValue("--warn-fg").trim() || "#e2b86c";
      const activeCol = activeColorRef.current || accentFallback;
      const shockCol = warpColor || activeCol;

      const W = rect.width;
      const H = rect.height;
      ctx.clearRect(0, 0, W, H);

      const isWarping = warpProgress > 0 && warpProgress < 1;
      const warpIntensity = isWarping ? Math.sin(warpProgress * Math.PI) : 0;

      const cx = (COSMOS_ACTIVE_CENTER.x / 100) * W;
      const cy = (COSMOS_ACTIVE_CENTER.y / 100) * H;

      // 1) Calm active project center corona (Zero-Blur radial gradient)
      const rad = Math.min(W, H) * (0.5 + warpIntensity * 0.06);
      const g1 = ctx.createRadialGradient(cx, cy, 8, cx, cy, rad);
      g1.addColorStop(0, activeCol);
      g1.addColorStop(1, "transparent");
      ctx.save();
      ctx.globalAlpha = (isLight ? 0.085 : 0.11) + warpIntensity * 0.055;
      ctx.fillStyle = g1;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 2) Subtle organic flow lines above the horizon (low contrast for calm work UX)
      const rng = mulberry32(88421);
      ctx.save();
      ctx.lineCap = "round";
      const flowBase = isLight ? 0.045 : 0.038;
      const flowRange = isLight ? 0.04 : 0.042;
      for (let i = 0; i < 18; i++) {
        const angle = (i / 18) * Math.PI * 2 + (rng() - 0.5) * 0.2;
        const startR = 28 + rng() * 22;
        const sx = cx + Math.cos(angle) * startR;
        const sy = cy + Math.sin(angle) * startR;
        const reach = Math.min(W, H) * (0.33 + rng() * 0.24);
        const swirl = (rng() - 0.45) * 0.65;
        const ex = cx + Math.cos(angle + swirl) * reach;
        const ey = Math.min(H * 0.71, cy + Math.sin(angle + swirl) * reach);
        const mx1 = cx + Math.cos(angle + swirl * 0.35) * reach * 0.42;
        const my1 = cy + Math.sin(angle + swirl * 0.35) * reach * 0.42;
        const mx2 = cx + Math.cos(angle + swirl * 0.72) * reach * 0.74;
        const my2 = Math.min(
          H * 0.7,
          cy + Math.sin(angle + swirl * 0.72) * reach * 0.74
        );

        ctx.strokeStyle = i % 3 === 0 ? activeCol : i % 3 === 1 ? c2 : c3;
        ctx.globalAlpha = flowBase + rng() * flowRange;
        ctx.lineWidth = 0.65 + rng() * 0.75;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.bezierCurveTo(mx1, my1, mx2, my2, ex, ey);
        ctx.stroke();
      }
      ctx.restore();

      // 3) Quiet starfield (foreground + deeper basin below horizon) + 300ms restrained warp streaks
      ctx.save();
      ctx.lineCap = "round";
      const drawStar = (
        x: number,
        y: number,
        r: number,
        color: string,
        baseAlpha: number,
        maxStreak: number
      ) => {
        if (isWarping) {
          const dx = x - cx;
          const dy = y - cy;
          const dist = Math.hypot(dx, dy) || 1;
          const distFactor = Math.min(1.15, dist / (Math.min(W, H) * 0.48));
          const len = maxStreak * warpIntensity * (0.4 + distFactor * 0.68);
          const ux = dx / dist;
          const uy = dy / dist;
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(0.75, r);
          ctx.globalAlpha = Math.min(0.62, baseAlpha + warpIntensity * 0.28);
          ctx.beginPath();
          ctx.moveTo(x - ux * len * 0.35, y - uy * len * 0.35);
          ctx.lineTo(x + ux * len * 0.65, y + uy * len * 0.65);
          ctx.stroke();
        } else {
          ctx.fillStyle = color;
          ctx.globalAlpha = baseAlpha;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      };

      const starScale = isLight ? 0.75 : 1.0;
      for (let i = 0; i < 38; i++) {
        const x = rng() * W;
        const y = rng() * (H * 0.71);
        const r = 0.7 + rng() * 1.1;
        const col = i % 7 === 0 ? activeCol : fg;
        const alpha = (0.08 + rng() * 0.12) * starScale;
        drawStar(x, y, r, col, alpha, 24);
      }
      for (let i = 0; i < 48; i++) {
        const x = rng() * W;
        const y = H * 0.73 + rng() * (H * 0.27);
        const r = 0.45 + rng() * 0.65;
        const alpha = (0.06 + rng() * 0.11) * starScale;
        drawStar(x, y, r, fg, alpha, 14);
      }

      // 4) Single restrained shockwave ring during warp transition
      if (isWarping) {
        const eased = 1 - Math.pow(1 - warpProgress, 2.3);
        const ringR = 20 + eased * 210;
        ctx.strokeStyle = shockCol;
        ctx.lineWidth = 1.4;
        ctx.globalAlpha = Math.max(0, 0.26 * (1 - warpProgress));
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    };

    // Redraw statically on activeColor change, container resize, or theme switch
    useEffect(() => {
      drawFrame.current(0, null);
    }, [activeColor]);

    useEffect(() => {
      const canvas = canvasRef.current;
      const parent = canvas?.parentElement;
      if (!parent) return;

      const ro = new ResizeObserver(() => {
        if (warpRafRef.current === null) {
          drawFrame.current(0, null);
        }
      });
      ro.observe(parent);

      const mo = new MutationObserver(() => {
        if (warpRafRef.current === null) {
          drawFrame.current(0, null);
        }
      });
      mo.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });

      return () => {
        ro.disconnect();
        mo.disconnect();
      };
    }, []);

    // Single-shot 300ms warp animation on project transition, then returns to 0-CPU idle
    useEffect(() => {
      if (warpRafRef.current !== null) {
        cancelAnimationFrame(warpRafRef.current);
        warpRafRef.current = null;
      }
      if (!warpEvent || !motionActive) {
        drawFrame.current(0, null);
        return;
      }

      const startMs = performance.now();
      const color = warpEvent.color;

      const step = (now: number) => {
        const progress = Math.min(1, (now - startMs) / WARP_DURATION_MS);
        if (progress < 1) {
          drawFrame.current(progress, color);
          warpRafRef.current = requestAnimationFrame(step);
        } else {
          warpRafRef.current = null;
          drawFrame.current(0, null);
        }
      };

      warpRafRef.current = requestAnimationFrame(step);

      return () => {
        if (warpRafRef.current !== null) {
          cancelAnimationFrame(warpRafRef.current);
          warpRafRef.current = null;
        }
      };
    }, [warpEvent, motionActive]);

    return (
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none"
        aria-hidden="true"
      />
    );
  }
);
