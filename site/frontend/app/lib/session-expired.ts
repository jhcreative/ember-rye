// The ONE client-side answer to "the session is dead" (BACKLOG-0193).
//
// There used to be two answers. Route loaders and actions run on the server, and a 401
// there goes through `sessionExpiredRedirect` — cookies cleared, `/login?next=…`. Logged out
// means logged out. But every client-side fetch in the workbench — the module forms'
// autosaves, the feeds editor, the export button — saw the same 401 and answered with a
// toast: "Not saved — your session has expired. Sign in again." The editor stayed exactly
// where it was, fields live, autosave still firing and 401ing on every debounce, and the
// author kept typing into a surface that could not persist a character. John hit it
// mid-pitch on a live client instance: "if I'm logged out, I should be logged out."
//
// So: one seam, one act. `workbenchFetch` is `fetch` for anything the WORKBENCH calls from
// the browser; a 401 through it calls `onSessionExpired()`, which does exactly what
// `SessionTimeout`'s own expiry does — a bounded best-effort `POST /api/auth/logout`, then
// `window.location.assign("/login?next=<here>")`. Visitor-facing calls (checkout, payment
// tokens, the pageview beacon) do NOT go through here: a 401 on those is not a session.
//
// The in-progress edit survives the bounce. A form whose save comes back with the session
// expired (`sessionIsExpired()`) keeps its OWN value with `keepDraft` — in its own state
// shape, under a key it owns — and `takeDraft` on its next mount returns it once, so re-auth
// lands on the field with the words intact. The same floor `useForm`'s `persistKey` gives
// the core forms (AC-FORMS01.14), for the module forms that hold their own state. The
// ordering is safe by the event loop, not by luck: the seam's redirect waits on a network
// round trip, and the form's `keepDraft` runs in the microtask that resumes its `await`.
//
// After the first 401 the seam is LATCHED: every later `workbenchFetch` short-circuits to a
// synthetic 401 without touching the network. That is what stops the debounced autosave
// from racing a second toast against the (bounded, up to 2s) logout POST, and it is why
// nothing here needs a "stop autosaving" flag in every form.

import { bestEffortPost } from "./best-effort-post";

/** sessionStorage namespace for drafts kept across the login bounce. */
const DRAFT_PREFIX = "tlr:draft:";

/** Who the drafts in this tab belong to (BACKLOG-0462): the signed-in email, lowercased. */
const DRAFT_OWNER_KEY = "tlr:draft-owner";

/** How long the logout POST may take before we redirect anyway. Shorter than
 *  `bestEffortPost`'s default: the cookie the server holds is already dead, so the POST is
 *  a courtesy, and every second it takes is a second the author sees a live-looking editor. */
const LOGOUT_TIMEOUT_MS = 2_000;

let expired = false;

/** True once a 401 has been seen on this document. Tests reset it via `resetSessionExpiredForTest`. */
export function sessionIsExpired(): boolean {
  return expired;
}

export function loginHref(): string {
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  return `/login?next=${next}`;
}

/**
 * Keep a draft for the form to pick up after re-auth. sessionStorage is synchronous, so
 * the draft is on disk before the redirect can happen; a failed write (quota, private
 * mode) loses the draft but never the logout.
 */
export function keepDraft(key: string, value: unknown): void {
  try {
    window.sessionStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage unavailable — the redirect still happens; the words are lost, not the session.
  }
}

/** Return and REMOVE the draft kept under `key`, or null. Read once, on the form's mount. */
export function takeDraft<T>(key: string): T | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_PREFIX + key);
    if (raw == null) return null;
    window.sessionStorage.removeItem(DRAFT_PREFIX + key);
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Read the draft kept under `key` WITHOUT removing it, or null (BACKLOG-0456). `takeDraft`
 * hands a draft back once because the 401 path restores it unasked; a draft kept when the
 * page changed underneath the author is only OFFERED, and must survive another reload
 * until the author restores or discards it.
 */
export function peekDraft<T>(key: string): T | null {
  try {
    const raw = window.sessionStorage.getItem(DRAFT_PREFIX + key);
    return raw == null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

/** Remove the draft kept under `key`. A missing key or unavailable storage is a no-op. */
export function dropDraft(key: string): void {
  try {
    window.sessionStorage.removeItem(DRAFT_PREFIX + key);
  } catch {
    // Nothing to drop.
  }
}

/**
 * Forget every kept draft in this tab (BACKLOG-0462). A kept draft is a whole page body, and
 * sessionStorage outlives a sign-out: on a shared machine the next person signed in in the same
 * tab was offered the last person's unsaved change. The whole store goes, not a list of
 * prefixes: drafts live under `tlr:draft:` and under every form's own `persistKey` (`editor:`,
 * `ecom:sellable:`, `site-galleries`), and a list would miss the next form that adds one. The
 * only other thing kept here is which page-tree pillars are open, which is cheap to lose.
 */
export function clearKeptDrafts(): void {
  try {
    window.sessionStorage.clear();
  } catch {
    // Storage unavailable: nothing was kept either.
  }
}

/**
 * `email` is signing in, or is signed in, in this tab. Drafts kept by anyone else are cleared
 * before anything can offer or restore them; the same person's drafts stay, which is the 401
 * floor (AC-FORMS01.14: re-auth lands on the field with the words intact). Drafts with no
 * recorded owner are cleared too: we can't say whose they are.
 */
export function claimKeptDrafts(email: string): void {
  const owner = email.trim().toLowerCase();
  if (!owner) return;
  try {
    const store = window.sessionStorage;
    if (store.getItem(DRAFT_OWNER_KEY) !== owner) store.clear();
    store.setItem(DRAFT_OWNER_KEY, owner);
  } catch {
    // Storage unavailable: no draft can be kept or offered.
  }
}

/**
 * The session is dead: tell the server (bounded), then go to /login with a way back. Runs
 * at most once per document.
 */
export async function onSessionExpired(): Promise<void> {
  if (expired) return;
  expired = true;
  try {
    await bestEffortPost("/api/auth/logout", LOGOUT_TIMEOUT_MS);
  } finally {
    // In `finally` so no path above can skip the redirect.
    window.location.assign(loginHref());
  }
}

/** A Response the latched seam hands back without a network round trip. */
function syntheticUnauthorized(): Response {
  return new Response(null, { status: 401, statusText: "Unauthorized" });
}

/**
 * `fetch` for the workbench's browser-side calls. Same-origin credentials by default (the
 * session cookie is HttpOnly and same-site; nothing here sends it anywhere else). A 401
 * calls `onSessionExpired` and returns the 401 so the caller's own branch can return
 * honestly; that return value is never shown, because the page is gone.
 */
export async function workbenchFetch(input: string, init?: RequestInit): Promise<Response> {
  if (expired) return syntheticUnauthorized();
  const res = await fetch(input, { credentials: "same-origin", ...init });
  if (res.status === 401) void onSessionExpired();
  return res;
}

/**
 * Ask the server, not the cookie. `SessionTimeout` calls this on `visibilitychange →
 * visible` and on the first interaction after a long idle: a backend restart, a revoked
 * session or a rotated secret kills the session while the companion cookie still says
 * "27 minutes left", and only the server knows. A 401 is the same logout as above; a
 * timeout or network failure is NOT — a blip must never throw a working admin out.
 */
export async function verifySession(timeoutMs = 5_000): Promise<void> {
  if (expired) return;
  let res: Response;
  try {
    res = await fetch("/api/auth/me", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return;
  }
  if (res.status === 401) await onSessionExpired();
}

/** Test seam only — the latch is module state and vitest shares modules across cases. */
export function resetSessionExpiredForTest(): void {
  expired = false;
}
