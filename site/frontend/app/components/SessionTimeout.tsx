import { useEffect } from "react";

import { bestEffortPost } from "../lib/best-effort-post";
import { onSessionExpired, verifySession } from "../lib/session-expired";

// SessionTimeout — the client half of the sliding session (ADR-0018, FORMS-01).
// Renders nothing; it is a behavior mounted in root when authed. The HttpOnly
// session cookie is unreadable by design (C-7), so this reads the READABLE
// companion cookie `tailor_session_expires` (epoch-millis, no token) to know
// where it is in the cycle.
//
// The machine is EXPIRY-ANCHORED (not wall-clock-from-login), which is why nothing
// here changed when the token went 15 -> 25 minutes (2026-08-04) and why nothing here
// needs to know about the ABSOLUTE session ceiling either: every threshold below is
// relative to the expiry this component reads, so both numbers live server-side.
// When the ceiling is reached the server refuses the renew and `!res.ok` takes the
// honest-logout path below — the same path a revoked session takes.
// John's 0/15/19/20 intent reconciles with the token like this:
//   • While the user is active, an interaction inside the RENEW window (the last
//     few minutes before expiry) RENEWS — rotating the cookie, resetting the
//     cycle. An active admin therefore never expires.
//   • If the user goes idle, ~WARN_BEFORE_MS before expiry a single browser
//     confirm asks them to stay; OK renews, Cancel (or ignoring it to expiry)
//     logs out. The backend token expiry is the backstop either way.
// The thresholds are tunable constants — bump TOKEN side (JWT_EXPIRY_SECONDS) +
// these together if you want a wider idle envelope (e.g. the literal 4-min warn).
//
// The cookie is the cheap fast path, NOT the authority (BACKLOG-0193). A backend restart,
// a revoked session or a rotated secret kills the session server-side while the cookie
// still says "27 minutes left", and this ticker would only learn on the next renew. So on
// two moments where the gap is likeliest — the tab coming back into view, and the first
// interaction after a long idle — it asks `/api/auth/me`; a 401 is the same honest logout.
const EXPIRES_COOKIE = "tailor_session_expires";
const RENEW_WINDOW_MS = 3 * 60_000; // an interaction within this of expiry renews
const WARN_BEFORE_MS = 60_000; // idle confirm this long before expiry
const TICK_MS = 10_000; // how often the idle/expiry check runs
const ACTIVITY_THROTTLE_MS = 5_000; // coalesce activity events
const IDLE_VERIFY_MS = 5 * 60_000; // the first interaction after this long idle verifies with the server
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "pointermove", "scroll"] as const;

function readExpiry(): number | null {
  const m = document.cookie.match(/(?:^|;\s*)tailor_session_expires=(\d+)/);
  if (m) return Number.parseInt(m[1], 10);
  return null;
}

export function SessionTimeout() {
  useEffect(() => {
    let lastActivity = Date.now();
    let renewing = false;
    let warnedFor: number | null = null; // expiry value we've already prompted for
    let lastActivityHandled = 0;
    let disposed = false;

    async function renew(): Promise<void> {
      if (renewing || disposed) return;
      renewing = true;
      try {
        // bestEffortPost, not bare fetch: `renewing` is cleared only in the finally
        // below, so a request that never settles would latch it true forever and
        // every later interaction would become a no-op — silently logging out an
        // ACTIVE admin at expiry. See app/lib/best-effort-post.ts.
        const res = await bestEffortPost("/api/auth/renew");
        if (res === null) {
          // Timed out or offline. Leave the cycle as-is — the tick re-evaluates, and
          // the expiry backstop still applies. NOT a logout: a network blip must not
          // throw a working admin out.
          return;
        }
        if (!res.ok) {
          // Session already gone server-side — honest logout, no silent retry.
          await logout();
          return;
        }
        // Success rotates both cookies; the next read sees the fresh expiry.
        warnedFor = null;
      } finally {
        renewing = false;
      }
    }

    async function logout(): Promise<void> {
      if (disposed) return;
      disposed = true;
      // The seam's act — bounded logout POST, then /login?next — is the same one every
      // workbench fetch takes on a 401, so the two cannot drift (BACKLOG-0193).
      await onSessionExpired();
    }

    function onActivity(): void {
      const now = Date.now();
      if (now - lastActivityHandled < ACTIVITY_THROTTLE_MS) return;
      lastActivityHandled = now;
      const idleFor = now - lastActivity;
      lastActivity = now;
      const expiry = readExpiry();
      if (expiry == null) return;
      // Back from a long idle: the cookie may be lying — ask the server before trusting it.
      if (idleFor >= IDLE_VERIFY_MS) void verifySession();
      // An interaction in the renewal window keeps the session alive.
      if (expiry - now <= RENEW_WINDOW_MS) void renew();
    }

    function onVisibility(): void {
      if (document.visibilityState === "visible" && readExpiry() != null) void verifySession();
    }

    function tick(): void {
      const expiry = readExpiry();
      if (expiry == null) return; // no companion cookie → not our concern this tick
      const ttl = expiry - Date.now();
      if (ttl <= 0) {
        void logout();
        return;
      }
      if (ttl <= WARN_BEFORE_MS && warnedFor !== expiry) {
        warnedFor = expiry;
        // Simple browser prompt (John's call). OK → stay (renew); Cancel → out.
        const stay = window.confirm(
          "Your session is about to expire. Stay signed in?",
        );
        if (stay) void renew();
        else void logout();
      }
    }

    for (const ev of ACTIVITY_EVENTS) {
      window.addEventListener(ev, onActivity, { passive: true });
    }
    document.addEventListener("visibilitychange", onVisibility);
    const interval = window.setInterval(tick, TICK_MS);

    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      for (const ev of ACTIVITY_EVENTS) {
        window.removeEventListener(ev, onActivity);
      }
    };
  }, []);

  return null;
}
