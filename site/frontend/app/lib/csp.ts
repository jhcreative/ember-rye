// CSP header builder. Pure function: nonce in, header value out. No side
// effects, no I/O. This is the unit-tested CANONICAL copy (csp.test.ts); the
// runtime authority is the deliberate JS mirror in server.js (the Express server
// is plain JS and cannot import this TS module) — keep the two in lockstep.
//
// Why this lives in its own file:
//   1. Unit testability. The header string is a fixed format with one
//      variable substitution; a pure builder is the smallest correct
//      surface to test.
//   2. Single edit point for Sentry. When the Sentry browser SDK lands,
//      its CDN is appended to script-src and connect-src here — one diff,
//      one test update, one place to grep.
//   3. Producer/consumer separation. Per
//      `docs/architecture/csp-nonce-wiring.md` §1, the producer is the SSR
//      frontend server. This module is the value half of that producer; in
//      this React frontend the wiring half is `server.js` — its `buildCsp`
//      mirror plus the per-response nonce middleware that sets the header.
//
// Threat model alignment:
//   - T-T1 (XSS via reflected script): script-src 'self' + nonce blocks
//     attacker-injected inline `<script>` tags because the attacker
//     cannot guess the per-response nonce.
//   - T-T1 adjacent (XSS via injected `<style>`): style-src 'unsafe-inline'
//     is a deliberate concession (see §4 of the wiring doc) — the per-page
//     SCSS scoping injects an inline `<style>` per render, and the only
//     mitigation that survives Safari pre-15 is `'unsafe-inline'`. The
//     T-T4 surface (admin-controlled SCSS at template-write time) is not
//     attacker-influenceable at runtime, so the concession is local.
//   - default-src 'self': belt-and-suspenders for any directive we forget.
//   - frame-ancestors 'none': clickjacking defense alongside Caddy's
//     X-Frame-Options DENY (T-S4 adjacent).
//   - base-uri / form-action 'self': closes the `<base>` href hijack and
//     form-redirect classes that script-src alone doesn't cover.

const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

// A single https origin: scheme, host, optional port. NOTHING else — no path, no
// wildcard, no scheme-relative form.
const ORIGIN_PATTERN = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;

/**
 * Parse a module-contributed origin list (see ADR-0049) into directive tokens.
 *
 * These values arrive from the instance's `.env`, written by the scaffold from an
 * installed module's `module.json` — configuration, not user input, but it lands
 * verbatim inside a security header, so it is validated like input.
 *
 * WHAT THIS DEFENDS AGAINST: a value containing `;` would terminate the directive
 * and let everything after it be read as a NEW directive — an attacker (or a typo)
 * who can influence the env could append `script-src 'unsafe-inline'` and silently
 * disable the XSS control this whole header exists to provide (T-T1). A value of
 * `*` or `https:` would widen the directive to every origin on the web. So: split
 * on whitespace, and keep ONLY tokens that match a concrete https origin. Anything
 * else is dropped silently — a dropped origin breaks one module's iframe, which is
 * visible and recoverable; a widened policy is invisible and is not.
 */
export function parseModuleOrigins(raw: string | undefined | null): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  const seen = new Set<string>();
  for (const token of raw.split(/\s+/)) {
    if (token.length > 0 && ORIGIN_PATTERN.test(token)) seen.add(token);
  }
  return [...seen];
}

// GA-03 / ADR-0087 — a THIRD CSP-widening pattern, distinct from both the fixed core baseline
// below and the module-declared-at-install-time mechanism above (ADR-0060). These two origins
// are widened conditionally on a RUNTIME core setting (`site_settings.ga_measurement_id`,
// editable any time from the Commerce tab) rather than on which module a scaffold installed —
// there is no "GA module" to install, so this does not go through `parseModuleOrigins`/
// `ModuleOrigins` at all. See ADR-0087 for the full argument against reusing either prior
// pattern.
//
// Hardcoded literals, not admin/env-supplied strings, so `https://*.google-analytics.com`'s
// wildcard subdomain is safe here even though `ORIGIN_PATTERN` (built for untrusted
// module-declared input) deliberately rejects wildcards — nobody but this file's own source
// can influence these two constants. The wildcard covers GA4's regional measurement-collection
// subdomains (e.g. `region1.google-analytics.com`), which Google's own CSP guidance for
// gtag.js names explicitly.
const GA_SCRIPT_SRC_ORIGIN = "https://www.googletagmanager.com";
const GA_CONNECT_SRC_ORIGINS = [
  "https://www.googletagmanager.com",
  "https://www.google-analytics.com",
  "https://*.google-analytics.com",
];

/** Raw origin lists contributed by installed modules (ADR-0049, ADR-0060). Space-separated;
 *  read from CSP_MODULE_FRAME_SRC / CSP_MODULE_FORM_ACTION / CSP_MODULE_SCRIPT_SRC /
 *  CSP_MODULE_CONNECT_SRC in the instance .env. */
export type ModuleOrigins = {
  frameSrc?: string | null;
  formAction?: string | null;
  scriptSrc?: string | null;
  connectSrc?: string | null;
};

/**
 * Build the Content-Security-Policy header value for a single response.
 *
 * `nonce` must be a non-empty base64-ish string. We validate the shape so
 * a caller bug (forgetting to call the nonce primitive, or passing a raw
 * Buffer) surfaces here rather than in the browser as a confusing CSP
 * parse error.
 *
 * `moduleOrigins` is empty on a base install — the policy a no-module instance
 * gets grants nothing beyond core's own needs.
 *
 * `gaMeasurementId` (GA-03 / ADR-0087) is the instance's current `site_settings` value —
 * `null`/`undefined`/empty widens nothing, so a site with no GA configured gets a
 * byte-identical header to before this parameter existed (AC-GA-03.01). Any non-empty string
 * is treated as "configured" here; the `^G-[A-Z0-9]{10}$` shape is validated at the write
 * boundary (schemas/site_settings.py), not re-validated on every render — a malformed value
 * cannot reach this function because the backend never persists one.
 */
export function buildCsp(
  nonce: string,
  moduleOrigins: ModuleOrigins = {},
  gaMeasurementId?: string | null,
): string {
  if (typeof nonce !== 'string' || nonce.length === 0 || !NONCE_PATTERN.test(nonce)) {
    throw new Error(
      `buildCsp: invalid nonce. Expected non-empty base64-ish string; got ${JSON.stringify(nonce)}`,
    );
  }

  const gaConfigured = typeof gaMeasurementId === 'string' && gaMeasurementId.length > 0;
  const frameExtra = parseModuleOrigins(moduleOrigins.frameSrc);
  const formExtra = parseModuleOrigins(moduleOrigins.formAction);
  const scriptExtra = [
    ...parseModuleOrigins(moduleOrigins.scriptSrc),
    ...(gaConfigured ? [GA_SCRIPT_SRC_ORIGIN] : []),
  ];
  const connectExtra = [
    ...parseModuleOrigins(moduleOrigins.connectSrc),
    ...(gaConfigured ? GA_CONNECT_SRC_ORIGINS : []),
  ];
  const join = (base: string, extra: string[]) =>
    extra.length > 0 ? `${base} ${extra.join(' ')}` : base;

  // Single-line on the wire. Order chosen to match
  // `docs/architecture/csp-nonce-wiring.md` §4 for diff-readability.
  // Directives separated by `; ` per RFC.
  return [
    `default-src 'self'`,
    // The nonce stays, and the module origins sit ALONGSIDE it rather than replacing it:
    // with no `'strict-dynamic'` in this policy, a script is admitted if it matches the
    // nonce OR a listed origin, so core's inline bootstrap keeps its nonce protection while
    // an installed processor's SDK loads from its own host. A base install has no module
    // origins and emits this directive byte-for-byte as it always did.
    //
    // WHAT THIS DEFENDS AGAINST, and what it does not: allowing a processor's host is a
    // real widening — if that host were compromised, its script runs with full page rights,
    // and no CSP directive available to us prevents that (ADR-0060 §5.6: none of the three
    // processors publishes a stable hashed SDK URL, so SRI is not on the table and claiming
    // it would be the more dangerous lie). What the allow-list DOES buy is that only the
    // processor the operator installed can execute here, and AC-M5.07's runtime inventory
    // reports anything else that appears.
    join(`script-src 'self' 'nonce-${nonce}'`, scriptExtra),
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: https:`,
    // Media (feed video, D-14): third-party inline <video> from any https origin — the SAME
    // posture img-src already grants for third-party feed images. The feed video is a
    // click-to-load facade (feed-video-enhance): nothing third-party loads at rest, and it is
    // a plain media element — no script or frame exposure. (John, 2026-07-16; Orly BP-6.)
    `media-src 'self' https:`,
    // Fonts are self-hosted (same-origin /fonts) — no Google domains in the allowlist.
    `font-src 'self'`,
    // The tokeniser the mounted fields post the card to. Contributed by the same module
    // that contributed script-src, and for the same reason: hosted fields that cannot reach
    // their own API are a card form that silently fails at the last step.
    join(`connect-src 'self'`, connectExtra),
    // Frame sources: 'self' keeps the editor's same-origin `srcdoc` feed-preview iframes
    // working (FeedComposer/CustomFeedEditor) — before BLOCKS-12 added this directive,
    // frames fell back to default-src 'self', so 'self' must stay explicit now that
    // frame-src is present, or those previews break. The ONE external origin CORE grants
    // is the YouTube facade's youtube-nocookie player (loaded only on click; BLOCKS-12 /
    // ADR-0035, Orly BP-6) — cookies deferred until playback. A plain youtube.com (cookie)
    // embed, and every other external origin, is BLOCKED unless an INSTALLED MODULE
    // contributes it (ADR-0049). A base install grants no payment origins, because a base
    // install has no payments.
    join(`frame-src 'self' https://www.youtube-nocookie.com`, frameExtra),
    `base-uri 'self'`,
    // Cross-origin form posts are blocked outright in core. An installed module may
    // contribute origins here (ADR-0049) — e.g. a payment module whose processor renders
    // its card form off-origin — always a concrete allow-list declared by the module,
    // never a wildcard and never in the base template.
    join(`form-action 'self'`, formExtra),
    `frame-ancestors 'none'`,
  ].join('; ');
}
