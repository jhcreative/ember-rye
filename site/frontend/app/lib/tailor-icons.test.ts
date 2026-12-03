// ADR-0010 §4 / AC-5 — Tailor's own icon set (public/_tailor/, written by
// tools/brand/make-tailor-icons.py). The question every test here asks is the ADR's: do the
// gaps between the three stitches survive the screen, or do they close into a grey bar?
//
// The PNG reader below is ~40 lines over node:zlib — enough for the non-interlaced 8-bit
// RGB/RGBA files Pillow writes, and no image dependency for a test.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { TAILOR_STITCH, tailorStitchStrokes } from "../components/primitives/TailorMark";

const PUB = fileURLToPath(new URL("../../public/_tailor/", import.meta.url));
const file = (name: string) => readFileSync(PUB + name);

interface Raster {
  w: number;
  h: number;
  channels: number;
  px: Uint8Array;
}

function decodePng(buf: Buffer): Raster {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let off = 8;
  let w = 0;
  let h = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      expect(data[8]).toBe(8); // bit depth
      expect(data[12]).toBe(0); // not interlaced
      channels = { 2: 3, 6: 4 }[data[9]] ?? 0;
      expect(channels).toBeGreaterThan(0);
    } else if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const pr =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const pred = [0, a, b, (a + b) >> 1, pr][f];
      px[y * stride + x] = (v + pred) & 0xff;
    }
  }
  return { w, h, channels, px };
}

/** The PNG frames inside an .ico, by width. */
function icoFrames(buf: Buffer): Map<number, Raster> {
  const out = new Map<number, Raster>();
  const n = buf.readUInt16LE(4);
  for (let i = 0; i < n; i++) {
    const e = 6 + 16 * i;
    const size = buf.readUInt32LE(e + 8);
    const at = buf.readUInt32LE(e + 12);
    const r = decodePng(buf.subarray(at, at + size));
    out.set(r.w, r);
  }
  return out;
}

const NAVY_R = 0x1e;
const CREAM_R = 0xf7;
/** How much of a pixel is stitch: 0 = navy, 1 = cream (red channel; both inks are near-grey). */
const coverage = (r: Raster, x: number, y: number) =>
  (r.px[(y * r.w + x) * r.channels] - NAVY_R) / (CREAM_R - NAVY_R);

describe("AC-5 — the 16 px favicon is the pixel glyph", () => {
  const f16 = icoFrames(file("tailor-favicon.ico")).get(16)!;

  it("the .ico carries 16, 32 and 48", () => {
    expect([...icoFrames(file("tailor-favicon.ico")).keys()].sort((a, b) => a - b)).toStrictEqual([
      16, 32, 48,
    ]);
  });

  it("row 7 holds three separate cream runs with ≥ 2 px of navy between them", () => {
    const row = Array.from({ length: 16 }, (_, x) => coverage(f16, x, 7) > 0.5);
    const runs: [number, number][] = [];
    row.forEach((on, x) => {
      if (on && (x === 0 || !row[x - 1])) runs.push([x, x]);
      if (on) runs[runs.length - 1][1] = x;
    });
    expect(runs).toHaveLength(3);
    for (let i = 1; i < runs.length; i++) expect(runs[i][0] - runs[i - 1][1] - 1).toBeGreaterThanOrEqual(2);
  });

  it("every pixel is whole: cream or navy, no anti-aliased stitch edge", () => {
    for (let y = 4; y < 12; y++) {
      for (let x = 0; x < 16; x++) {
        const c = coverage(f16, x, y);
        expect(c < 0.02 || c > 0.98, `(${x},${y}) = ${c}`).toBe(true);
      }
    }
  });

  it("the cream cells are exactly ADR-0010's: rows 6–9, x offsets 1, 6, 11", () => {
    const cells = [[3, 0], [4, 0], [2, 1], [3, 1], [1, 2], [2, 2], [0, 3], [1, 3]];
    const want = new Set([1, 6, 11].flatMap((x0) => cells.map(([x, y]) => `${x0 + x},${6 + y}`)));
    const got = new Set<string>();
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (coverage(f16, x, y) > 0.5) got.add(`${x},${y}`);
    expect([...got].sort()).toStrictEqual([...want].sort());
  });
});

describe("AC-5 — at 32 and 48 the vector holds: gaps ≥ 1.9 px", () => {
  const frames = icoFrames(file("tailor-favicon.ico"));
  const SIN_LEAN = Math.sin((40 * Math.PI) / 180);

  it.each([32, 48])("%i px", (size) => {
    const r = frames.get(size)!;
    const y = Math.floor(size / 2); // the mark is centred on the tile
    const cov = Array.from({ length: size }, (_, x) => coverage(r, x, y));
    // Stitch centres: local maxima above half coverage. Between two, the navy that is NOT stitch
    // (1 - coverage, summed — subpixel-honest) is the horizontal gap; × sin 40° is the gap
    // measured square to the strokes, the ADR's definition.
    const peaks: number[] = [];
    cov.forEach((c, x) => {
      if (c > 0.5 && (x === 0 || c >= cov[x - 1]) && (x === size - 1 || c > cov[x + 1])) peaks.push(x);
    });
    expect(peaks).toHaveLength(3);
    for (let i = 1; i < peaks.length; i++) {
      let gap = 0;
      for (let x = peaks[i - 1]; x <= peaks[i]; x++) gap += 1 - cov[x];
      expect(gap * SIN_LEAN, `gap ${i} at ${size}px`).toBeGreaterThanOrEqual(1.9);
    }
  });
});

describe("the vector tiles are the TailorMark drawing", () => {
  const lineNums = (svg: string) =>
    [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)].map((m) =>
      m.slice(1, 5).map(Number),
    );

  it.each([
    ["tailor-tile.svg", 0.8],
    ["tailor-tile-large.svg", 0.62],
  ] as const)("%s: three stitches from the one table, mark at %f of the width", (name, fraction) => {
    const svg = file(name).toString("utf8");
    expect(lineNums(svg)).toStrictEqual(tailorStitchStrokes(3).map((s) => [s.x1, s.y1, s.x2, s.y2]));
    expect(svg).toContain(`stroke-width="${TAILOR_STITCH.stroke}"`);
    expect(svg).toContain('stroke="#F7F4ED"');
    expect(svg).toContain('fill="#1E2A38"');
    const side = Number(/viewBox="[\d.-]+ [\d.-]+ ([\d.]+)/.exec(svg)![1]);
    expect(18.484 / side).toBeCloseTo(fraction, 3);
  });
});

describe("the large tiles are opaque navy with three stitches", () => {
  it.each([
    ["tailor-apple-touch-180.png", 180],
    ["tailor-icon-512.png", 512],
  ] as const)("%s", (name, size) => {
    const r = decodePng(file(name));
    expect([r.w, r.h, r.channels]).toStrictEqual([size, size, 3]); // RGB: no alpha to composite over black
    expect(coverage(r, 0, 0)).toBeCloseTo(0, 2);
    const y = Math.floor(size / 2);
    let runs = 0;
    for (let x = 0; x < size; x++) if (coverage(r, x, y) > 0.5 && (x === 0 || coverage(r, x - 1, y) <= 0.5)) runs++;
    expect(runs).toBe(3);
  });
});
