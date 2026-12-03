// Pageview beacon (GA-06) — the client half of the cookieless, consent-free visitor counter.
//
// FULLY INDEPENDENT OF GA AND OF CONSENT, structurally, not just by convention: this file
// imports neither `lib/consent` nor anything GA-related, and never reads `ga_measurement_id`.
// It exists specifically to close Basic Consent Mode's "zero data for non-consenters" gap
// (GA-00 epic) — a visitor who declines or never answers the GA banner is still counted here.
//
// NO CLIENT STORAGE OF ANY KIND (AC-GA-06.01): the session id lives in a module-level `let`,
// never a cookie, `localStorage`, or `sessionStorage`. This is what makes the endpoint exempt
// from cookie-consent requirements under ePrivacy Art. 5(3), which governs device storage, not
// an in-memory JS variable that dies with the tab.
//
// SESSION MINTING (Pete's GA-00 review, `routers/analytics.py`): the server, not the client,
// mints the id. The first beacon of a browser session sends `session_id: null`; the response
// carries a fresh server-generated id, held here and echoed back on every later beacon in the
// same SPA session. A hard reload or new tab has no way to recover this module's in-memory
// state and mints a fresh id on its next first call — the accepted "ephemeral" tradeoff
// (GA-00 epic), not a bug.
//
// Split into a pure half (state read/write, request-body construction) and an impure half
// (`sendPageview` — the actual `fetch`), same shape as `lib/google-analytics.ts`'s split:
// `vitest.config.ts` runs `environment: "node"` for this template, so the pure half is proven
// here and the rendered/route-change behavior (AC-GA-06.06) is proven on a real instance (PP-14).

/** One pageview beacon's request body — matches `AnalyticsEventCreate` (schemas/analytics.py). */
export type PageviewBeaconBody = {
  event_type: "pageview";
  path: string;
  session_id: string | null;
};

let sessionId: string | null = null;

/** The session id currently held in memory, or `null` if no beacon has completed yet this
 *  visit (a page just loaded, or the previous request failed before a response arrived). */
export function getPageviewSessionId(): string | null {
  return sessionId;
}

/** Test seam / "new tab or hard reload" simulation: drop the in-memory id so the next beacon
 *  sends `session_id: null` again, exactly as a fresh visit would. */
export function resetPageviewSession(): void {
  sessionId = null;
}

/** The exact request body for one beacon to `path`, given whatever session id is currently
 *  held in memory. Pure — no fetch, no I/O. */
export function buildPageviewBody(path: string): PageviewBeaconBody {
  return { event_type: "pageview", path, session_id: sessionId };
}

/**
 * Fire one pageview beacon and, on success, hold the server-minted/echoed session id in
 * memory for the next call.
 *
 * Best-effort by design: this is a soft metric (GA-00 epic — even a would-be "distinct
 * sessions" figure is explicitly approximate), not a user-facing feature, so a rejected,
 * rate-limited, or oversized-payload response is swallowed rather than surfaced. A dropped
 * beacon must never block navigation or show an error a visitor did nothing to cause (PQ-5's
 * "no fake status" cuts the other way here — there is no honest status to show for a
 * fire-and-forget count). On any failure the in-memory session id is left exactly as it was,
 * so the next beacon simply retries with the same id (or `null`, if none was ever minted) —
 * never invented or corrupted client-side.
 */
export async function sendPageview(path: string): Promise<void> {
  try {
    const res = await fetch("/api/analytics/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildPageviewBody(path)),
    });
    if (!res.ok) return;
    const body = (await res.json()) as { session_id?: unknown };
    if (typeof body.session_id === "string") sessionId = body.session_id;
  } catch {
    // Offline, blocked, or the request never settled — see the doc comment above.
  }
}

// ── BACKLOG-0283b / ADR-0107: visible seconds, and module events ───────────────────────────
//
// TIME ON PAGE, SIMPLY (John, 2026-09-30). While a public page is open, count only the time
// the tab is VISIBLE (a backgrounded tab isn't being read). When the page ends (a route change
// in the app, or `pagehide` on a brochure document or a closing tab), send one `page_leave`
// carrying the whole seconds, capped at 30 minutes (MAX_VISIBLE_SECONDS, the server's cap too).
//
// Same rules as the pageview above: nothing is stored on the device, the session id is the
// in-memory one, and a failure is swallowed. `navigator.sendBeacon` is the one request a
// browser still sends while a page unloads; `fetch` with `keepalive` is its fallback.
//
// MODULE EVENTS: `sendEvent("ecom.cart_add", { slug })` sends a module-declared event. The server
// accepts only what a module registered (core/analytics_events.py), with exactly its keys.

export const MAX_VISIBLE_SECONDS = 1800;

export type EventBody = {
  event_type: string;
  path: string;
  session_id: string | null;
  meta?: Record<string, string | number>;
};

/** Whole visible seconds: what has accumulated, plus the current visible stretch if one is
 *  running. Capped, never negative. Pure. */
export function visibleSeconds(
  accumulatedMs: number,
  visibleSince: number | null,
  now: number,
): number {
  const running = visibleSince === null ? 0 : Math.max(0, now - visibleSince);
  return Math.min(
    MAX_VISIBLE_SECONDS,
    Math.floor((accumulatedMs + running) / 1000),
  );
}

export function buildLeaveBody(path: string, seconds: number): EventBody {
  return {
    event_type: "page_leave",
    path,
    session_id: sessionId,
    meta: { seconds },
  };
}

function beacon(body: EventBody): void {
  try {
    const json = JSON.stringify(body);
    const sent =
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function" &&
      navigator.sendBeacon(
        "/api/analytics/events",
        new Blob([json], { type: "application/json" }),
      );
    if (!sent)
      void fetch("/api/analytics/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: json,
        keepalive: true,
      }).catch(() => undefined);
  } catch {
    // Best-effort, like the pageview.
  }
}

/** A module-declared event on the current page (e.g. "ecom.cart_add"). Fire-and-forget. */
export function sendEvent(
  eventType: string,
  meta?: Record<string, string | number>,
): void {
  if (typeof location === "undefined") return;
  beacon({
    event_type: eventType,
    path: location.pathname,
    session_id: sessionId,
    ...(meta ? { meta } : {}),
  });
}

let current: {
  path: string;
  accumulatedMs: number;
  visibleSince: number | null;
} | null = null;
let listening = false;

function onVisibility(): void {
  if (!current) return;
  const now = performance.now();
  if (document.visibilityState === "visible") {
    current.visibleSince ??= now;
  } else if (current.visibleSince !== null) {
    current.accumulatedMs += now - current.visibleSince;
    current.visibleSince = null;
  }
}

/** The public page `path` has started: end the previous one (sending its `page_leave`) and
 *  start counting this one's visible time. */
export function startPage(path: string): void {
  if (typeof document === "undefined") return;
  endPage();
  const now = performance.now();
  current = {
    path,
    accumulatedMs: 0,
    visibleSince: document.visibilityState === "visible" ? now : null,
  };
  if (!listening) {
    listening = true;
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", () => endPage());
    // A page restored from the back/forward cache is a new visit to it: start counting again
    // (review C-5). Without this a return visit sent no page_leave.
    window.addEventListener("pageshow", (e) => {
      if (e.persisted && !current) startPage(location.pathname);
    });
  }
}

/** The current public page has ended: send its visible seconds, once. */
export function endPage(): void {
  if (!current) return;
  const { path, accumulatedMs, visibleSince } = current;
  current = null;
  beacon(
    buildLeaveBody(
      path,
      visibleSeconds(accumulatedMs, visibleSince, performance.now()),
    ),
  );
}
