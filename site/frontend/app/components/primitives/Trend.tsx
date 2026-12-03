import { useLayoutEffect, useRef, useState } from "react";

import {
  FRAMES,
  linePath,
  niceMax,
  peakOf,
  points as project,
  type Pt,
} from "../../lib/trend/geometry";
import {
  cssDurationMs,
  houseEase,
  interpolateYs,
  resampleOnto,
} from "../../lib/trend/morph";
import motion from "./TrendMotion.module.scss";
import { TrendSvg, type TrendSvgProps } from "./TrendSvg";

export { TrendAxis } from "./TrendSvg";

// Trend: the house chart (BACKLOG-0284, ADR-0108). Every analytics chart in core and in modules
// draws with it. The geometry and the reasons are in lib/trend/geometry.ts. In short:
//   - a fixed shape, so a slope reads the same on every screen;
//   - zero-based, with a nice max;
//   - equal buckets;
//   - minimal ticks, and a range-frame axis with no gridlines;
//   - heavy data ink on hairline axes, the latest point dotted and its value in bold, and link-blue
//     only on "now".
//
// THE SCALE CAN BE SHARED. `max` puts several charts on one y scale (Shop analytics' landing and
// product pages; a products table's column), so their heights compare. Without it, a chart
// scales to its own nice max, and a `block` prints that max on its axis, so an independent scale
// always says what it is.
//
// ACCESSIBILITY. The chart is a picture of numbers the view states elsewhere (a row's name and
// total, a table view), so the SVG is aria-hidden, as the sparkline was. Callers keep the table
// alternative (Audience's "Show as table", the products Table).
//
// MOTION, kept from the sparkline (PP-8):
//   - the first draw wipes in from the left (`drawIn`);
//   - a change of data morphs the line;
//   - Today's "now" dot breathes (`live`);
//   - under reduced motion, and in print, each is an instant state.

export interface TrendProps extends Omit<
  TrendSvgProps,
  "introClass" | "liveClass" | "pathRef" | "dotRef"
> {
  /** Wipe in on the first draw. */
  drawIn?: boolean;
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function sameShape(a: readonly Pt[], b: readonly Pt[]): boolean {
  return (
    a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y)
  );
}

export function Trend({
  values,
  n,
  size = "block",
  max,
  times,
  bucket = "day",
  formatTime,
  live = false,
  liveKey = "",
  drawIn = false,
  subtle = false,
}: TrendProps) {
  const frame = FRAMES[size];
  const top = max ?? niceMax(peakOf(values));
  const pts = project(frame, values, n, top);
  const d = linePath(pts);

  const [intro] = useState(drawIn);
  const pathRef = useRef<SVGPathElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);
  const shown = useRef<Pt[] | null>(null);
  const target = useRef(pts);
  target.current = pts;

  useLayoutEffect(() => {
    const next = target.current;
    const from = shown.current;
    if (!from || sameShape(from, next) || reducedMotion()) {
      shown.current = next;
      return;
    }
    const xs = next.map((p) => p.x);
    const fromYs = resampleOnto(from, xs);
    const toYs = next.map((p) => p.y);
    const duration = cssDurationMs(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--tlr-motion-base",
      ),
      200,
    );
    const paint = (k: number) => {
      const ys = interpolateYs(fromYs, toYs, houseEase(k));
      const frameNow = xs.map((x, i) => ({ x, y: ys[i] }));
      shown.current = frameNow;
      pathRef.current?.setAttribute("d", linePath(frameNow));
      for (let i = frameNow.length - 1; i >= 0; i--) {
        const y = frameNow[i].y;
        if (y !== null) {
          dotRef.current?.setAttribute("cx", String(frameNow[i].x));
          dotRef.current?.setAttribute("cy", String(y));
          break;
        }
      }
    };
    paint(0);
    const start = performance.now();
    let raf = requestAnimationFrame(function step(now) {
      const k = Math.min(1, (now - start) / duration);
      paint(k);
      if (k < 1) raf = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(raf);
  }, [d]);

  return (
    <TrendSvg
      values={values}
      n={n}
      size={size}
      max={max}
      times={times}
      bucket={bucket}
      formatTime={formatTime}
      live={live}
      liveKey={liveKey}
      subtle={subtle}
      introClass={intro ? motion.drawIn : undefined}
      liveClass={motion.live}
      pathRef={pathRef}
      dotRef={dotRef}
    />
  );
}
