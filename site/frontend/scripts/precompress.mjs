#!/usr/bin/env node
// precompress.mjs — write .br and .gz siblings for every compressible build artifact.
//
// WHY THIS EXISTS. `server.js` runs express `compression()`, which compresses on the fly. That
// is right for SSR HTML, which is different on every request. It is the wrong tool for
// `/assets/*`, which are content-hashed, immutable, and built exactly once — and it was
// measurably COSTING us:
//
//     the render-blocking stylesheet, as served to a real browser
//       Content-Encoding: br    46,108 B      <- what `compression()` produced
//       gzip                    43,405 B      <- what plain gzip produces
//       identity               268,231 B
//
// Brotli LOSING to gzip is not a brotli fact; it is a quality-level fact. express
// `compression` defaults brotli to a low quality because it has to encode inside the request,
// and a high level there would burn CPU on every response. Doing it at BUILD time removes that
// constraint entirely: quality 11 costs seconds, once, on an artifact that never changes.
//
// Lighthouse's render-blocking row is the reason this is worth the file. That stylesheet is on
// the critical path for first paint, so bytes here are not "nice to have later" bytes.
//
// The serving half is in `server.js` (`serveStatic`). Both are needed: an artifact written and
// never served is dead weight in the image.

import { createReadStream, createWriteStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

const ROOT = "build/client";

// Only formats where compression WINS. woff2 is already brotli-compressed internally, and
// png/jpg/webp/avif are already entropy-coded — a .br of any of them is bytes we ship in the
// image, store forever, and never serve, because it would be LARGER than the original.
const COMPRESSIBLE = new Set([
  ".css",
  ".js",
  ".mjs",
  ".json",
  ".svg",
  ".txt",
  ".html",
  ".map",
  ".xml",
  ".webmanifest",
]);

// Below this, the encoding header costs more than the saving and small files often grow.
const MIN_BYTES = 1024;

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // an absent build/client is the caller's problem, not a crash here
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile()) yield full;
  }
}

async function compress(file, ext, transform) {
  await pipeline(
    createReadStream(file),
    transform,
    createWriteStream(file + ext),
  );
  return (await stat(file + ext)).size;
}

let count = 0;
let before = 0;
let afterBr = 0;

for await (const file of walk(ROOT)) {
  const ext = path.extname(file).toLowerCase();
  if (!COMPRESSIBLE.has(ext)) continue;
  if (file.endsWith(".br") || file.endsWith(".gz")) continue;
  const { size } = await stat(file);
  if (size < MIN_BYTES) continue;

  const br = await compress(
    file,
    ".br",
    zlib.createBrotliCompress({
      params: {
        // 11 = maximum. Affordable only because this runs at build time; `compression()`
        // cannot use it per-request, which is the entire reason this script exists.
        [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
        // Telling brotli the exact input size lets it pick a better window than it would
        // guess from a stream.
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size,
      },
    }),
  );
  // gzip too: it is the fallback for anything that does not advertise br, and at level 9 it
  // is still smaller than what `compression()` emits on the fly.
  await compress(file, ".gz", zlib.createGzip({ level: 9 }));

  count += 1;
  before += size;
  afterBr += br;
}

const pct = before ? ((1 - afterBr / before) * 100).toFixed(1) : "0.0";
console.log(
  `precompress: ${count} file(s)  ${before.toLocaleString()} -> ${afterBr.toLocaleString()} B brotli (${pct}% smaller)`,
);
