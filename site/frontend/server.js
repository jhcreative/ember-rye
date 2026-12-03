// Custom Node/Express server — the TailorReact deploy target (ADR-0007:
// self-hosted Node only, no Vercel/edge/ISR). It is also the per-request
// context seam: the SvelteKit variant does this work in hooks.server.ts +
// `event.locals`; here it lives in `getLoadContext` (the documented stable
// React Router equivalent). One server, two modes: Vite middleware in dev,
// the built SSR bundle in prod.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import compression from "compression";
import express from "express";
import { createRequestHandler } from "@react-router/express";

const isProd = process.env.NODE_ENV === "production";
const PORT = process.env.PORT ?? 3000;

// Dev convenience: auto-load a local .env so `npm run dev` works without
// re-exporting PUBLIC_* in every shell — set it once (cp .env.example .env),
// develop with HMR forever. Best-effort: an absent file is fine (the env then
// comes from the shell). Skipped in production, where the container's env_file
// (Compose) already injects these and no .env exists in the image.
if (!isProd) {
  try {
    process.loadEnvFile(".env");
  } catch {
    // no local .env — fall back to the ambient environment
  }
}

// CSP builder — a deliberate JS mirror of app/lib/csp.ts. The app-side module
// is the unit-tested canonical; this copy exists because server.js is plain JS
// and cannot import the TS module at runtime. The directive set is small and
// changes rarely (only when a new third-party origin is added). Keep in sync;
// app/lib/csp.test.ts pins the canonical. Defends T-T1 (XSS): script-src 'self'
// + per-response nonce blocks attacker-injected inline <script> (ADR-0005).
// A single https origin: scheme, host, optional port. Mirror of app/lib/csp.ts.
const ORIGIN_PATTERN =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;

// Origins contributed by INSTALLED MODULES (ADR-0049), written into the instance
// .env by the scaffold from each module's module.json. Read once at boot — the set
// of installed modules cannot change while the process runs.
//
// WHAT THE VALIDATION DEFENDS AGAINST: these strings land verbatim inside the CSP
// header. A value containing `;` would terminate the directive and let the rest be
// parsed as a NEW directive — appending `script-src 'unsafe-inline'` would silently
// disable the XSS control this header exists to provide (T-T1). `*` or `https:`
// would widen the directive to the whole web. So only concrete https origins pass;
// anything else is dropped. A dropped origin breaks one module's iframe — visible
// and recoverable. A widened policy is invisible, and is not.
function parseModuleOrigins(raw) {
  if (typeof raw !== "string" || raw.length === 0) return [];
  const seen = new Set();
  for (const token of raw.split(/\s+/)) {
    if (token.length > 0 && ORIGIN_PATTERN.test(token)) seen.add(token);
  }
  return [...seen];
}

const MODULE_FRAME_SRC = parseModuleOrigins(process.env.CSP_MODULE_FRAME_SRC);
const MODULE_FORM_ACTION = parseModuleOrigins(
  process.env.CSP_MODULE_FORM_ACTION,
);
// ADR-0060 §5.4 — set only by a module that mounts a processor's fields in our page.
// Absent on a base install and on any instance whose payment module uses the hosted
// (redirect/iframe) shape, so those instances emit the same header they always did.
const MODULE_SCRIPT_SRC = parseModuleOrigins(process.env.CSP_MODULE_SCRIPT_SRC);
const MODULE_CONNECT_SRC = parseModuleOrigins(
  process.env.CSP_MODULE_CONNECT_SRC,
);

// GA-03 / ADR-0087 — a THIRD CSP-widening pattern, distinct from the module-declared-at-
// install-time mechanism above (ADR-0060): these two origins widen conditionally on the
// RUNTIME core setting `site_settings.ga_measurement_id` (Commerce tab, editable any time),
// not on which module a scaffold installed. Hardcoded literals, not admin/env-supplied
// strings, so the `https://*.google-analytics.com` wildcard is safe here even though
// `ORIGIN_PATTERN` (built for untrusted module-declared input) rejects wildcards — nobody but
// this file's own source can influence these two constants. Mirror of app/lib/csp.ts.
const GA_SCRIPT_SRC_ORIGIN = "https://www.googletagmanager.com";
const GA_CONNECT_SRC_ORIGINS = [
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
  "https://*.google-analytics.com",
];

// `ga_measurement_id` lives in `site_settings` (the backend DB), not the instance .env, so it
// cannot be read once at boot the way MODULE_SCRIPT_SRC above is — it is editable at any time
// from the Commerce tab, and the CSP header has to reflect the CURRENT value (ADR-0087), not
// the value at process start. But the CSP header is set by the middleware below BEFORE React
// Router (and its root loader, which already fetches `/api/site-settings` for the page itself)
// ever runs — and @react-router/express's `sendRemixResponse` uses `res.append`, not
// `res.setHeader`, for the framework's own response headers, so a SECOND Content-Security-Policy
// header set later (e.g. from entry.server.tsx) would not REPLACE this one, it would ADD a
// second CSP header — and a browser enforces the INTERSECTION of multiple CSP headers, which
// would leave GA blocked regardless. So this has to be resolved here, before that header is
// sent, which means a real fetch to the backend.
//
// A short in-memory cache bridges "recomputed per request" (ADR-0087's own words) against
// paying a backend round trip on literally every request this middleware sees — including
// every hashed, immutable asset request, which would otherwise cost a network hop for a value
// that only ever changes when an admin edits one field. FAILS CLOSED: an unreachable backend,
// or the very first request before any fetch has completed, keeps the CSP UNWIDENED (or the
// last known-good value) rather than guessing wider — the same "degrade to null" posture
// `loadContact` in root.tsx already takes for this same endpoint.
const GA_CACHE_TTL_MS = 30_000;
// This middleware runs on EVERY request — including static assets — before the SSR handler,
// so an unbounded fetch here does not just fail the GA feature, it hangs the whole frontend
// process behind a backend that accepted the connection and never responded (Orly, GA-02/03
// review). GA_FETCH_TIMEOUT_MS bounds that: no established convention for a plain-GET backend
// call exists elsewhere in this file (root.tsx's own loadContact is itself unbounded), so this
// mirrors bestEffortPost's timeout mechanism (app/lib/best-effort-post.ts) with a value sized
// for a hot path that runs ahead of every response rather than one user-triggered action.
const GA_FETCH_TIMEOUT_MS = 1_500;
let gaCache = { measurementId: null, fetchedAt: 0 };
let gaFetchInFlight = null;

async function currentGaMeasurementId() {
  const now = Date.now();
  if (now - gaCache.fetchedAt < GA_CACHE_TTL_MS) return gaCache.measurementId;
  // Coalesce concurrent callers during the same stale window into one fetch rather than a
  // stampede of identical requests the instant the cache expires under real traffic.
  if (!gaFetchInFlight) {
    gaFetchInFlight = (async () => {
      const apiUrl = process.env.PUBLIC_API_URL ?? "http://localhost:8000";
      try {
        const res = await fetch(`${apiUrl}/api/site-settings`, {
          signal: AbortSignal.timeout(GA_FETCH_TIMEOUT_MS),
        });
        const data = res.ok ? await res.json() : null;
        gaCache = { measurementId: data?.ga_measurement_id ?? null, fetchedAt: now };
      } catch {
        // Any failure mode — rejection, connection reset, or the timeout above firing —
        // nulls the value rather than keeping a stale one, matching the non-2xx branch
        // above and `loadContact`'s actual behavior (it nulls on every failure, not just
        // a bad status). Bounds staleness under a sustained outage to this cache's own
        // TTL instead of however long the outage lasts.
        gaCache = { measurementId: null, fetchedAt: now };
      } finally {
        gaFetchInFlight = null;
      }
    })();
  }
  await gaFetchInFlight;
  return gaCache.measurementId;
}

function buildCsp(nonce, gaMeasurementId) {
  const withExtra = (base, extra) =>
    extra.length > 0 ? `${base} ${extra.join(" ")}` : base;
  const gaConfigured =
    typeof gaMeasurementId === "string" && gaMeasurementId.length > 0;
  const scriptSrcExtra = gaConfigured
    ? [...MODULE_SCRIPT_SRC, GA_SCRIPT_SRC_ORIGIN]
    : MODULE_SCRIPT_SRC;
  const connectSrcExtra = gaConfigured
    ? [...MODULE_CONNECT_SRC, ...GA_CONNECT_SRC_ORIGINS]
    : MODULE_CONNECT_SRC;
  return [
    "default-src 'self'",
    // Module origins sit ALONGSIDE the nonce, not instead of it: with no 'strict-dynamic'
    // here, a script is admitted by the nonce OR a listed origin, so core's inline
    // bootstrap keeps its protection while an installed processor's SDK loads from its own
    // host (ADR-0060 §5.4). Empty on a base install → byte-identical header. Allowing that
    // host is a real widening and SRI is not available (no processor publishes a stable
    // hashed SDK URL — ADR-0060 §5.6); what the allow-list buys is that ONLY the installed
    // processor can execute here. Mirror of app/lib/csp.ts.
    withExtra(`script-src 'self' 'nonce-${nonce}'`, scriptSrcExtra),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    // Media (feed video, D-14): third-party inline <video> from any https origin — same
    // posture as img-src for feed images. Click-to-load facade (feed-video-enhance); a plain
    // media element, no script/frame exposure. Mirror of app/lib/csp.ts. (Orly BP-6.)
    "media-src 'self' https:",
    // Fonts are self-hosted (same-origin /fonts) — no Google domains in the allowlist.
    "font-src 'self'",
    // Vite's HMR channel is a websocket to a dev-only port, which `'self'` does not cover —
    // so in development the browser blocked it and hot reload silently did nothing. The
    // "quick refresh" tier was quietly a manual-refresh tier (John's console, 2026-07-27).
    // Added ONLY when NODE_ENV !== production: a built instance emits `connect-src 'self'`
    // byte-for-byte as before, and nothing here reaches a client site (Orly).
    // The tokeniser the mounted fields post the card to (ADR-0060 §5.4) — contributed by
    // the same module as script-src, because fields that cannot reach their own API are a
    // card form that fails silently at the last step. Applied in BOTH tiers: dev keeps its
    // ws:/wss: HMR channel and gains the same module origins, so a developer does not see a
    // CSP failure the built instance would not have. Mirror of app/lib/csp.ts.
    withExtra(
      isProd ? "connect-src 'self'" : "connect-src 'self' ws: wss:",
      connectSrcExtra,
    ),
    // Frame sources: 'self' keeps the editor's same-origin srcdoc feed-preview iframes
    // working (before BLOCKS-12 added this directive, frames fell back to default-src
    // 'self'); the ONE external origin CORE grants is the YouTube facade's
    // youtube-nocookie player (loaded only on click; BLOCKS-12 / ADR-0035, Orly BP-6).
    // A plain youtube.com (cookie) embed, and every other external origin, is BLOCKED
    // unless an INSTALLED MODULE contributes it (ADR-0049) — a payment module adds the
    // two Authorize.net Accept Hosted origins so the EMBEDDED payment overlay can render
    // the processor's card form in an iframe on their origin (ECOM-E7 / ADR-0045 §1;
    // SAQ-A unchanged). A base install has no payments and grants no payment origins.
    // Mirror of app/lib/csp.ts.
    withExtra(
      "frame-src 'self' https://www.youtube-nocookie.com",
      MODULE_FRAME_SRC,
    ),
    "base-uri 'self'",
    // Form posts: core allows 'self' only. A payment handoff is BY DESIGN a form POST
    // of an opaque token to the processor's page, where the card is entered (SAQ-A: the
    // PAN never touches our origin) — so a payment module contributes its processor's
    // origins when installed. A module may list both sandbox and production origins
    // because the header is static per build while the environment is per-instance
    // config; the token in the form only ever works against the environment that minted
    // it, so the extra origin admits nothing. Every OTHER cross-origin form post stays
    // blocked — an allow-list of two, declared by a module, not a wildcard (Orly, BP-6).
    withExtra("form-action 'self'", MODULE_FORM_ACTION),
    "frame-ancestors 'none'",
  ].join("; ");
}

// --- Precompressed static assets -------------------------------------------
// Serves `<file>.br` / `<file>.gz` written at build time by scripts/precompress.mjs, falling
// through to express.static when there is no sibling or the client will not take it.
//
// Content-Type comes from the ORIGINAL extension, not the `.br` one. This is the whole trap in
// hand-rolling this: `express.static`/`send` derive the type from the path, so serving
// `style-abc.css.br` through them labels a stylesheet `application/octet-stream` and the
// browser refuses to apply it. The file is streamed here precisely so nothing downstream can
// re-derive the type.
//
// PATH TRAVERSAL: `req.path` is attacker-controlled. It is resolved against the asset root and
// the result must still be INSIDE that root, so a `%2e%2e%2f`-style escape that survives
// Express's own normalisation cannot reach `/etc/passwd` or the server's own source. The
// allowlisted extension check is a second gate: even a traversal that landed somewhere real
// could only name a file whose extension we precompress, and only if a `.br` of it exists.
const PRECOMPRESS_ROOT = path.resolve("build/client");
const CONTENT_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".xml", "application/xml"],
  [".map", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json"],
]);

function servePrecompressed(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();

  const type = CONTENT_TYPES.get(path.extname(req.path).toLowerCase());
  if (!type) return next();

  // req.baseUrl is the mount ("/assets" or "/fonts"); req.path is the rest.
  const target = path.resolve(PRECOMPRESS_ROOT, "." + req.baseUrl + req.path);
  if (
    target !== PRECOMPRESS_ROOT &&
    !target.startsWith(PRECOMPRESS_ROOT + path.sep)
  ) {
    return next();
  }

  const accepted = String(req.headers["accept-encoding"] ?? "");
  const encoding = accepted.includes("br")
    ? "br"
    : accepted.includes("gzip")
      ? "gzip"
      : null;
  if (!encoding) return next();

  const file = target + (encoding === "br" ? ".br" : ".gz");
  let size;
  try {
    const info = fs.statSync(file);
    if (!info.isFile()) return next();
    size = info.size;
  } catch {
    return next(); // no sibling — express.static serves the original
  }

  res.setHeader("Content-Type", type);
  res.setHeader("Content-Encoding", encoding);
  // Without this a shared cache can hand a br body to a client that never asked for one.
  res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("Content-Length", size);
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

const app = express();
app.use(compression());
app.disable("x-powered-by");

// THE SCHEME COMES FROM THE EDGE (BACKLOG-0402; rockstarblends.com and johnhiemstra.com, 2026-10-08:
// every sign-in and Workbench save answered 400). TLS ends at Caddy, so this server's own connection is
// plain http. React Router 7.18.4 (the v1.0.6 audit's CSRF backport) compares the browser's Origin
// (`https://rockstarblends.com`) with the request URL's whole ORIGIN, scheme included; 7.18.1 compared
// the host only. Built from the socket, the URL said `http://`, every action looked cross-site, and React
// Router refused it before our action ran.
//
// `trust proxy` lets req.protocol read Caddy's X-Forwarded-Proto. It trusts only a loopback or private
// peer (Caddy on the compose network, or the dev server), so a client on the internet cannot name its own
// scheme. Caddy passes Cloudflare's forwarded headers through when the box trusts Cloudflare, so the HOST
// stays the Host header: X-Forwarded-Host is dropped here, because with `trust proxy` on, Express would
// otherwise read the host from it too. The CSRF check itself is untouched: a foreign Origin still gets 400.
// The trust boundary is the compose network (Caddy, and any sibling container), never the internet: the frontend
// publishes no port. A box whose Docker address pool is outside the private ranges fails CLOSED (the 400 again, and
// step 8 says so). tools/caddy-hops/prove-action-origin.sh holds both directions; deploy-box step 8 runs it live.
app.set("trust proxy", "loopback, uniquelocal");
app.use((req, _res, next) => {
  delete req.headers["x-forwarded-host"];
  next();
});

// BACKLOG-0450 AC-3 — a browser never sits on a React Router `.data` URL. `<path>.data` is the
// router's DATA request for `<path>` (single fetch), and React Router answers it as data
// whatever asked: a browser that opens one (typed, reloaded, restored) gets turbo-stream text,
// or, signed in on rockstarblends.com (2026-10-22), a broken "Page not found". A top-level
// navigation to one is sent to the page with a 302. React Router's own fetch (Sec-Fetch-Mode
// cors, Accept */*) passes through untouched.
//
// A plain-JS MIRROR of app/lib/data-url-navigation.ts (the image copies server.js alone, so it
// cannot import the TS module). data-url-navigation.test.ts evaluates the code between the
// markers and runs the canonical's truth table against it, so the two cannot drift. Read the
// canonical for WHAT THE NORMALIZATION DEFENDS AGAINST: the answer is a same-origin path, never
// a URL, so the rewrite cannot be made into an open redirect (`//evil.example.data`).
// BACKLOG-0450 AC-3 mirror: begin
function dataUrlPagePath(pathname, search) {
  if (!pathname.endsWith(".data")) return null;
  // C0 controls, space and DEL: browsers strip tab/newline from a Location, which would turn
  // `/\t/evil.example` into `//evil.example` after the slash check below had passed.
  if ([...pathname].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  const page = pathname === "/_root.data" ? "/" : pathname.slice(0, -".data".length);
  const path = `/${page.replace(/^[/\\]+/, "")}`;
  const params = new URLSearchParams(search);
  params.delete("_routes");
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
function isTopLevelNavigation(headers) {
  const mode = headers["sec-fetch-mode"];
  if (mode) return mode === "navigate";
  return (headers.accept ?? "").includes("text/html");
}
// BACKLOG-0450 AC-3 mirror: end
function dataUrlNavigationGuard(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const q = req.originalUrl.indexOf("?");
  const pathname = q === -1 ? req.originalUrl : req.originalUrl.slice(0, q);
  const page = dataUrlPagePath(pathname, q === -1 ? "" : req.originalUrl.slice(q));
  if (page === null) return next();
  // The same URL answers a navigation and a fetch differently, so no cache may keep either
  // answer for the other.
  res.setHeader("Vary", "Sec-Fetch-Mode, Accept");
  if (!isTopLevelNavigation(req.headers)) return next();
  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, page);
}
app.use(dataUrlNavigationGuard);

// One CSP nonce per response. The same value is handed to loaders via
// getLoadContext so the per-page injected <script nonce> matches the header.
//
// Async (GA-03): the header now depends on the CURRENT `ga_measurement_id`, resolved via
// `currentGaMeasurementId()` above (cached; see its comment for why this can't be a one-time
// boot read the way MODULE_SCRIPT_SRC is). Errors are swallowed inside that function itself
// (fail-closed to "unwidened"), so this middleware has nothing to catch — a promise rejection
// escaping here would 500 every request behind an optional capability.
app.use(async (req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString("base64");
  const gaMeasurementId = await currentGaMeasurementId();
  res.setHeader(
    "Content-Security-Policy",
    buildCsp(res.locals.cspNonce, gaMeasurementId),
  );
  next();
});

const viteDevServer = isProd
  ? undefined
  : await import("vite").then((vite) =>
      vite.createServer({ server: { middlewareMode: true } }),
    );

if (viteDevServer) {
  // Dev-only: proxy /api/* to the backend so client-side asset URLs (e.g.
  // <img src="/api/media/...">) resolve in the dev browser. In production
  // Caddy serves /api (this branch never runs), so there is no proxy to ship.
  const apiBase = process.env.PUBLIC_API_URL || "http://localhost:8000";
  app.use("/api", async (req, res) => {
    try {
      /*
       * DELIBERATELY UNBOUNDED, and the only server fetch in this codebase that is
       * (BACKLOG-0137). Two independent reasons:
       *
       *   1. DEV ONLY. This whole branch sits inside `if (viteDevServer)` — never production,
       *      where Caddy serves /api, exactly as the comment above says.
       *   2. A BOUND HERE WOULD BREAK A REAL WORKFLOW. Unlike every other server fetch, this
       *      one relays EVERYTHING, including a 10 MB media upload (the app's
       *      MAX_UPLOAD_BYTES default) that Caddy deliberately allows 120s for (`read_body`,
       *      ADR-0067). Any bound short enough to be useful against a hung backend is short
       *      enough to cut off an upload that is working.
       *
       * The existing try/catch already answers 502 on a refused or reset connection, which
       * is the failure a developer actually hits. Reviewed and accepted — Cesar, 2026-09-10.
       */
      // eslint-disable-next-line local/require-fetch-timeout -- dev-only /api relay; a bound would cut off a working upload (see above)
      const upstream = await fetch(apiBase + req.originalUrl, {
        method: req.method,
        headers: req.headers.cookie
          ? { cookie: req.headers.cookie }
          : undefined,
        redirect: "manual",
      });
      res.status(upstream.status);
      upstream.headers.forEach((value, name) => {
        if (
          !["content-encoding", "content-length", "transfer-encoding"].includes(
            name,
          )
        ) {
          res.setHeader(name, value);
        }
      });
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      res.status(502).send("dev proxy: backend unreachable");
    }
  });
  app.use(viteDevServer.middlewares);
} else {
  // PRECOMPRESSED SIBLINGS FIRST (scripts/precompress.mjs). `compression()` above still
  // handles SSR HTML, which differs per request; these artifacts are content-hashed and
  // built once, so they are compressed once at brotli quality 11 instead of at the low
  // quality `compression()` must use inside a request. Measured on the render-blocking
  // stylesheet: 46,108 B on the fly vs 43,405 B for plain gzip — brotli was LOSING, purely
  // on level. This serves the build-time file instead.
  //
  // Registered BEFORE express.static so the .br/.gz wins; `compression()` skips any response
  // that already carries a Content-Encoding, so the two never stack.
  app.use(["/assets", "/fonts"], servePrecompressed);
  // `redirect: false` ON EVERY STATIC MOUNT (BACKLOG-0383 regression). serve-static's default
  // answers a path that names a DIRECTORY with 301 → the slashed form, and Caddy's one-URL-per-
  // page rule (BACKLOG-0222) answers the slashed form with 301 → the bare one: a loop, and the
  // page with that slug never renders (`/tailor` on jh-demo, v1.0.6 lane). Off, a directory
  // path falls through to the SSR handler, so a page always wins over a public folder's name.
  // Files inside the directory are served exactly as before. public-namespace.test.ts holds it.
  // Hashed asset files are immutable; everything else in build/client gets a
  // short cache. The SSR handler serves HTML below.
  app.use(
    "/assets",
    express.static("build/client/assets", { immutable: true, maxAge: "1y", redirect: false }),
  );
  // Self-hosted fonts carry content-hashed (stable) filenames, so they're immutable
  // too — a 1-year cache (vs. the 1h default below) for repeat visits.
  app.use(
    "/fonts",
    express.static("build/client/fonts", { immutable: true, maxAge: "1y", redirect: false }),
  );
  app.use(express.static("build/client", { maxAge: "1h", redirect: false }));
}

// getLoadContext — the request → loader bridge (the `event.locals` analog).
// apiUrl + site identity come from the environment (one image, many instances);
// `authed` is cookie-PRESENCE only — the backend's require_admin is the real
// authority (behavior-contract C-7); cspNonce flows to the page loaders.
function getLoadContext(req, res) {
  const cookie = req.headers.cookie ?? "";
  const authed = cookie
    .split(";")
    .some((c) => c.trim().startsWith("tailor_session="));
  return {
    apiUrl: process.env.PUBLIC_API_URL ?? "http://localhost:8000",
    cspNonce: res.locals.cspNonce,
    authed,
    publicEnhanceUrl,
    // BACKLOG-0205 — a client navigation fetches `<path>.data` (React Router single fetch);
    // everything else rendered here is a document, whose loader data can leave out the strings
    // the document already carries (app/lib/in-document.ts).
    documentRequest: !req.path.endsWith(".data"),
  };
}

const build = viteDevServer
  ? () => viteDevServer.ssrLoadModule("virtual:react-router/server-build")
  : await import("./build/server/index.js");

// The public bootstrap's URL (ADR-0093 — the script a brochure document loads in place of
// React; docs/architecture/public-enhancer-bootstrap-contract.md clause 1). Read ONCE at boot
// from the manifest the second Vite build writes, and FAIL LOUD when it is missing: a missing
// manifest in production means `npm run build`'s second step did not run, and the honest
// response is to refuse to start rather than serve every brochure page with no script and no
// error (Cesar's review, finding 1). In dev the Vite middleware serves the source path.
function resolvePublicEnhanceUrl() {
  if (viteDevServer) return "/app/lib/public-enhance.entry.ts";
  const manifestPath = path.resolve("build/client/.vite/public-enhance.json");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new Error(
      `public bootstrap manifest missing or unreadable at ${manifestPath} — ` +
        `was \`vite build -c vite.public-enhance.config.ts\` run? (${err.message})`,
    );
  }
  const entry = manifest["app/lib/public-enhance.entry.ts"];
  if (!entry?.file) {
    throw new Error(`public bootstrap manifest at ${manifestPath} has no entry for public-enhance.entry.ts`);
  }
  return `/${entry.file}`;
}
const publicEnhanceUrl = resolvePublicEnhanceUrl();

app.all("*", createRequestHandler({ build, getLoadContext }));

app.listen(PORT, () => {
  console.log(`Tailor frontend (react) listening on http://localhost:${PORT}`);
});
