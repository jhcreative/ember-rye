import type { Ref } from "react";

import {
  FRAMES,
  lastPoint,
  linePath,
  niceMax,
  peakOf,
  points as project,
  xOf,
  xTickIndexes,
  type TrendSize,
  type Value,
} from "../../lib/trend/geometry";
import styles from "./Trend.module.scss";

// The Trend's drawing, with no hooks and no motion (BACKLOG-0284). A static page (the statement
// sheet, which is read and printed) renders this directly and ships none of the interactive
// Trend's motion code. `Trend` wraps it with the wipe, the morph and the live dot's breath.
// The reasons for every number are in lib/trend/geometry.ts and ADR-0108.

export interface TrendSvgProps {
  values: readonly Value[];
  /** The period's full bucket count. `values` may be shorter (Today stops at the current hour). */
  n: number;
  size?: TrendSize;
  /** A shared scale's top. Default: this chart's own nice max. */
  max?: number;
  /** Bucket start times, for the time labels under a `block`. */
  times?: readonly string[];
  bucket?: "hour" | "day";
  formatTime?: (iso: string) => string;
  live?: boolean;
  liveKey?: string;
  subtle?: boolean;
  /** Set by `Trend`: the motion classes (TrendMotion.module.scss) and the nodes its morph writes
   *  to. A static render passes none of them. */
  introClass?: string;
  liveClass?: string;
  pathRef?: Ref<SVGPathElement>;
  dotRef?: Ref<SVGCircleElement>;
}

const COMPACT = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const count = (v: number) =>
  v >= 10_000 ? COMPACT.format(v) : v.toLocaleString("en");

export function TrendSvg({
  values,
  n,
  size = "block",
  max,
  times,
  bucket = "day",
  formatTime,
  live = false,
  liveKey = "",
  subtle = false,
  introClass,
  liveClass,
  pathRef,
  dotRef,
}: TrendSvgProps) {
  const frame = FRAMES[size];
  const top = max ?? niceMax(peakOf(values));
  const pts = project(frame, values, n, top);
  const d = linePath(pts);
  const last = lastPoint(pts, values);
  const block = size === "block";
  const ticks = block && times ? xTickIndexes(times.length, bucket) : [];
  const nearRight = last !== null && last.x > frame.right - 40;

  return (
    <span
      className={[styles.trend, styles[size], subtle ? styles.subtle : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <svg
        className={styles.svg}
        viewBox={`0 0 ${frame.w} ${frame.h}`}
        preserveAspectRatio="xMinYMid meet"
        aria-hidden="true"
        focusable="false"
      >
        {/* The range frame: a y line from 0 to the max, and the baseline. No gridlines. */}
        <line
          className={styles.axis}
          x1={frame.left - 4}
          x2={frame.left - 4}
          y1={frame.baseline}
          y2={frame.top}
        />
        <line
          className={styles.axis}
          x1={frame.left}
          x2={frame.right}
          y1={frame.baseline}
          y2={frame.baseline}
        />
        {block ? (
          <>
            <text
              className={styles.tick}
              x={frame.left - 8}
              y={frame.top}
              dominantBaseline="middle"
              textAnchor="end"
            >
              {count(top)}
            </text>
            <text
              className={styles.tick}
              x={frame.left - 8}
              y={frame.baseline}
              dominantBaseline="middle"
              textAnchor="end"
            >
              0
            </text>
          </>
        ) : null}
        {ticks.map((i, k) => (
          <text
            key={i}
            className={styles.tick}
            x={xOf(frame, i, times!.length)}
            y={frame.h - 4}
            textAnchor={
              k === 0 ? "start" : k === ticks.length - 1 ? "end" : "middle"
            }
          >
            {formatTime ? formatTime(times![i]) : times![i]}
          </text>
        ))}
        <g
          className={introClass ? `${styles.data} ${introClass}` : styles.data}
        >
          <path ref={pathRef} className={styles.line} d={d} />
          {last ? (
            <circle
              key={live ? liveKey : "dot"}
              ref={dotRef}
              className={
                live && liveClass ? `${styles.dot} ${liveClass}` : styles.dot
              }
              cx={last.x}
              cy={last.y}
              r={block ? 3.25 : 2.5}
            />
          ) : null}
          {block && last ? (
            <text
              className={styles.value}
              x={nearRight ? last.x - 6 : last.x + 6}
              y={Math.max(frame.top - 2, (last.y ?? frame.baseline) - 8)}
              textAnchor={nearRight ? "end" : "start"}
            >
              {count(last.value)}
            </text>
          ) : null}
        </g>
      </svg>
    </span>
  );
}

/** A time axis on its own, in the same frame as a `block` Trend: for a stack of charts that
 *  share one x axis under them (Audience's rows), so its labels sit exactly under the buckets. */
export function TrendAxis({
  times,
  bucket,
  formatTime,
}: {
  times: readonly string[];
  bucket: "hour" | "day";
  formatTime: (iso: string) => string;
}) {
  const frame = FRAMES.block;
  const ticks = xTickIndexes(times.length, bucket);
  return (
    <span className={`${styles.trend} ${styles.block}`}>
      <svg
        className={styles.svg}
        viewBox={`0 0 ${frame.w} 16`}
        preserveAspectRatio="xMinYMid meet"
        aria-hidden="true"
        focusable="false"
      >
        {ticks.map((i, k) => (
          <text
            key={i}
            className={styles.tick}
            x={xOf(frame, i, times.length)}
            y={12}
            textAnchor={
              k === 0 ? "start" : k === ticks.length - 1 ? "end" : "middle"
            }
          >
            {formatTime(times[i])}
          </text>
        ))}
      </svg>
    </span>
  );
}
