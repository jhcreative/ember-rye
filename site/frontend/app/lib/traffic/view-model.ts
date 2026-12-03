// API shape → row shape (Nathan's view-model layer: the API is Pete's, this is ours). Pure, so
// every number a row prints is derived here and pinned by a test, and the components only lay
// it out.

import { seriesByClass, type ClassRow } from "./classes";
import { periodDelta, type Delta } from "./delta";
import { describeRow, num, peakCaption, periodWords } from "./format";
import { drawnCount, type Value as Bucket } from "../trend/geometry";
import type { TrafficResponse } from "./types";

export interface RowView extends Omit<ClassRow, "series"> {
  /** False when the API sent no series for this class: labels and baseline only (§2.9). */
  hasSeries: boolean;
  /** One entry per DRAWN bucket (Today stops at the current hour). null = no record. */
  buckets: { t: string; count: Bucket }[];
  /** The drawn values, for the Trend (BACKLOG-0284; it projects them itself). */
  values: Bucket[];
  total: string;
  delta: Delta | null;
  peak: string;
  describe: (pressed: boolean) => string;
  /** Today's live dot: the current hour has a reading (§7.3). */
  live: boolean;
  /** Changes when this row's data changes, so the live dot breathes again. */
  liveKey: string;
}

export interface TrafficView {
  rows: RowView[];
  /** Buckets in the whole period (24 / 7 / 30): the x axis always spans all of them. */
  n: number;
  drawn: number;
  /** The period's bucket starts, for the axis and the table's columns. */
  times: string[];
}

export function buildTrafficView(resp: TrafficResponse, nowIso: string): TrafficView {
  const times = (resp.classes.find((c) => c.points.length > 0)?.points ?? []).map((p) => p.t);
  const n = times.length;
  const drawn = drawnCount(
    times.map((t) => ({ t })),
    resp.bucket,
    nowIso,
  );
  const words = periodWords(resp.period);
  const rows = seriesByClass(resp.classes).map(({ series, ...def }): RowView => {
    if (!series) {
      return {
        ...def,
        hasSeries: false,
        buckets: [],
        values: [],
        total: "—",
        delta: null,
        peak: "",
        describe: (pressed) =>
          pressed
            ? "No count yet. Press again to clear the filter."
            : "No count yet. Press to filter the views below.",
        live: false,
        liveKey: "",
      };
    }
    // number | null (C-21, Jony D-12): null = no server record covers the bucket, drawn as a break.
    const buckets = series.points.slice(0, drawn).map(({ t, count }) => ({ t, count }));
    const values = buckets.map((b) => b.count);
    const last = series.points[drawn - 1];
    return {
      ...def,
      hasSeries: true,
      buckets,
      values,
      total: num(series.total),
      delta: periodDelta(series.total, series.previous_total, {
        previousCovered: resp.previous_coverage_complete,
        words,
      }),
      peak: peakCaption(values, resp.bucket),
      describe: (pressed) => describeRow(buckets, resp.bucket, pressed),
      live: resp.period === "today" && !!last?.provisional && last.count !== null,
      liveKey: `${series.total}:${last?.count ?? ""}`,
    };
  });
  return { rows, n, drawn, times };
}
