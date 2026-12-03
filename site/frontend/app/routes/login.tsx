import { Link, redirect, useFetcher } from "react-router";

import type { Route } from "./+types/login";
import type { components } from "../lib/api/types.gen";
import { backendHeaders, forwardedForHeaders } from "../lib/api.server";
import { boundedBy, PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { shouldBounceFromLogin } from "../lib/auth";
import { useForm, required, email as emailRule, compose } from "../components/forms";
import { claimKeptDrafts } from "../lib/session-expired";
import { isSiteBusy } from "../lib/busy-refusal";
import { Stack, TextInput, Button } from "../components/primitives";

// Workbench/auth chrome stylesheet (BACKLOG-0113). `app.scss` is imported by
// `root.tsx` and loads everywhere; this sheet carries the editor-only rules and
// loads ONLY on the routes that are actually the editor, so a brochure visitor
// never downloads it.
import "../workbench.scss";

// LoginRequest is the GENERATED contract type — the form's value shape IS the API
// body (ADR-0017): a field that doesn't match the contract is a type error.
type LoginRequest = components["schemas"]["LoginRequest"];

// Only same-site absolute paths are honored as the post-login destination —
// open-redirect defense (a `//evil.com` or `https://…` next is rejected). The second
// character may be neither `/` NOR `\`: browsers parse `/\evil.com` as scheme-relative
// (WHATWG treats a backslash like a slash in special schemes), so `startsWith("//")` alone
// left one spelling open (Orly's cold read of the v0.9.89 lane, 2026-09-21). Exported so the
// rule is pinned by a unit test rather than by memory.
export function safeNext(next: string | null): string {
  if (next && next.startsWith("/") && !/^\/[\/\\]/.test(next)) return next;
  return "/workbench";
}

// THE INFINITE-LOOP BUG (found live, 2026-08-20/21). `context.authed` is cookie-PRESENCE
// only (server.js reads for a `tailor_session=` prefix — it never asks the backend whether
// that token still validates). Every OTHER gated route already knows this and does its own
// real check before trusting a session (the `/api/auth/me` precheck in workbench.site.tsx,
// workbench.$slug.tsx, workbench.users.tsx, workbench.content.tags.tsx, workbench.commerce.tsx,
// workbench.content.feeds.tsx, workbench.content.galleries.tsx all forward the cookie and inspect
// the REAL response) — this loader was the one place still taking the cheap signal at face
// value, and that mismatch is exactly what a stale-but-present cookie turns into a loop:
//
//   1. The session's `jti` goes stale while the cookie itself is still within its Max-Age —
//      this happens on an ordinary session RENEWAL race (SessionTimeout.tsx rotates the jti
//      on the sliding-session renew; a navigation's own auth check that was already in
//      flight with the OLD cookie value loses that race) or a second login for the same
//      account elsewhere (single-active-session; login rotates the DB's "current jti" and
//      strands every other open tab holding the prior token).
//   2. The user clicks a gated tab. Its loader forwards the (now-stale) cookie, the backend's
//      `require_user` correctly 401s (jti mismatch), and the loader redirects to
//      `/login?next=<tab>` — correct so far.
//   3. THIS loader saw the cookie was still PRESENT and, without asking the backend, bounced
//      straight back to `next` — landing on the exact tab that will 401 again. Repeat.
//      Reproduced live: 400-1000+ `GET <tab>.data` / `GET /login.data` request pairs per
//      navigation attempt, `window.location.href` never advancing, until the tab was
//      manually navigated away. Confirmed NOT specific to any one tab — Site, Users, Tags,
//      Commerce, and both new BIND-01 tabs (Feeds/Galleries) all reproduce it identically
//      given the same stale-session state; the BIND-01 tabs only surfaced it first because
//      they are new enough to be the last ones anyone actually re-visits in a long session.
//
// The fix mirrors what every other gated route already does: don't bounce away from the
// sign-in page on cookie presence alone — verify with the backend first. An anonymous visit
// (no cookie) skips the extra round trip entirely and renders the form exactly as before.
export async function loader({ request, context }: Route.LoaderArgs) {
  const next = new URL(request.url).searchParams.get("next");
  let stillValid = false;
  if (context.authed) {
    try {
      const res = await fetch(`${context.apiUrl}/api/auth/me`, {
        headers: backendHeaders(request),
        signal: boundedBy(request.signal, PAGE_FETCH_TIMEOUT_MS),
      });
      stillValid = res.ok;
    } catch {
      // Network hiccup or an aborted (superseded) request — never treat this as "go ahead
      // and bounce"; worst case the visitor sees the sign-in form and can retry.
      stillValid = false;
    }
  }
  if (shouldBounceFromLogin(context.authed, stillValid)) throw redirect(safeNext(next));
  return { next: safeNext(next) };
}

// The form now submits a JSON BODY (ADR-0017 §4: client-JSON submit) to THIS
// same-origin action — the browser still never calls the backend directly, so
// the HttpOnly session cookie stays a same-origin, server-proxied secret (C-7).
// The action reads request.json() instead of formData(); the cookie-forwarding
// and open-redirect handling are unchanged.
export async function action({ request, context }: Route.ActionArgs) {
  const body = (await request.json().catch(() => ({}))) as Partial<
    LoginRequest & { next: string }
  >;
  const email = String(body.email ?? "");
  const password = String(body.password ?? "");
  const next = safeNext(typeof body.next === "string" ? body.next : "");

  // Same-origin → server-to-server. The backend owns auth; on success it returns
  // a Set-Cookie with the HttpOnly session JWT, which we forward verbatim to the
  // browser (C-7; the frontend never reads or signs the token).
  const res = await fetch(`${context.apiUrl}/api/auth/login`, {
    method: "POST",
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    // `forwardedForHeaders` carries the ORIGINATING IP through this server-to-server
    // hop. Without it the backend keys `login_limiter` and the `auth.login_failed`
    // audit row on the frontend container — see the helper for the full argument.
    headers: { "content-type": "application/json", ...forwardedForHeaders(request) },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    // A THROTTLE IS NOT A WRONG PASSWORD, and saying it is creates a loop (John,
    // 2026-08-13). `login_limiter` is 5 per 60s per IP; past that the backend answers 429
    // RATE_LIMITED. Collapsing that into the credential message told a user with the
    // CORRECT password that it was wrong, so they retried, which re-tripped the limiter,
    // which said it again. Measured on the live box: attempts 1-3 were 401, 4-7 were 429,
    // and the screen said "Invalid email or password" for all seven.
    //
    // The backend already refuses to make this mistake and says why in its own comment:
    // "a 429 here is deliberately NOT folded into the uniform 401 — the T-I5 uniformity is
    // about NOT revealing whether an email exists, and 'you're being throttled' reveals
    // nothing about any specific account." Folding it back in here undid that one layer up.
    //
    // And not every 429 is the person's (Cesar's R2, 2026-12-01): the bcrypt pool refuses with
    // `Retry-After: 1` when the site is busy, even a first attempt with the right password.
    if (res.status === 429) {
      if (isSiteBusy(res)) {
        return { error: "The site is busy signing people in. Try again in a few seconds." };
      }
      return { error: "Too many attempts. Wait about a minute, then try again." };
    }
    // Uniform message on BOTH failure modes — never reveal which of email/password
    // was wrong (T-I5 enumeration defense; the backend is uniform too).
    return { error: "Invalid email or password." };
  }

  const headers = new Headers();
  // Forward EVERY Set-Cookie — the HttpOnly session AND the readable expiry
  // companion (ADR-0018). `.get("set-cookie")` returns only the first (or a
  // comma-joined string that corrupts cookie values); `.getSetCookie()` is the
  // standard accessor that returns them as a list. Dropping the companion here
  // is what an e2e caught: login worked but the client clock never started.
  for (const cookie of res.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  return redirect(next, { headers });
}

export function meta() {
  return [{ title: "Sign in" }];
}

export default function Login({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<typeof action>();

  const form = useForm<LoginRequest>({
    initial: { email: "", password: "" },
    validators: {
      // Client-mirror only (instant UX). The backend is the authority; a wrong
      // credential still falls through to the uniform 401 above (ADR-0017 §5).
      email: compose(required("Email is required"), emailRule()),
      password: required("Password is required"),
    },
  });

  const submitting = fetcher.state !== "idle";
  // The action's 401 path returns `{ error }`; success returns a redirect (no
  // data). Surface the server message honestly (C-3) — not a generic failure.
  const serverError =
    fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;

  const onSubmit = form.handleSubmit((json) => {
    // BACKLOG-0462: drafts kept in this tab by anyone else go before this person lands. On the
    // attempt, not the success: the success is a redirect we never see, and a wrong password
    // costs the last person's draft at worst, never shows it to someone else.
    claimKeptDrafts(json.email);
    fetcher.submit(
      { ...json, next: loaderData.next },
      { method: "post", encType: "application/json" },
    );
  });

  return (
    <div className="tlr-page-column">
      {/* Login follows the main page template (John, 2026-06-26): the established
          content column (.tlr-page-column) and the centred page-title display font —
          the same conventions a public page uses. The form keeps its fixed 300px size
          and stays centred in the column (margin-inline:auto on .tlr-login-form-wrap). */}
      <h1 className="tlr-page-title-display">Sign in</h1>
      {/* The form-level auth error sits OUT OF FLOW above the field stack: the
          wrapper reserves a fixed band for it, the message drops into that band,
          and the form below never moves when it appears/clears. Extends PQ-12
          (field errors never reflow) up to the form level (John, 2026-06-26). */}
      <div className="tlr-login-form-wrap">
        {serverError ? (
          <p role="alert" className="tlr-admin-error tlr-login-error">
            {serverError}
          </p>
        ) : null}
        <form onSubmit={onSubmit} noValidate className="tlr-login-form">
        {/* wide (1.5rem) not medium (1rem): form fields breathe more than prose
            blocks — 1.5× the between-field gap (John, 2026-06-09). */}
        <Stack gap="wide">
          <TextInput
            label="Email"
            type="email"
            autoComplete="username"
            {...form.field("email")}
          />
          <TextInput
            label="Password"
            type="password"
            autoComplete="current-password"
            {...form.field("password")}
          />
          <div>
            {/* Disabled while the form is invalid (empty/!email) as well as while
                submitting — a submit button never offers to send an invalid form
                (matches the Site contact form). The backend stays the authority on
                credentials; this only gates the client-mirror validity. */}
            <Button type="submit" disabled={!form.isValid || submitting}>
              {submitting ? "Signing in…" : "Sign in"}
            </Button>
          </div>
          {/* ADR-0026/0027 self-serve reset — the only path into an
              admin/agency-provisioned 'inactive' account (no separate
              invite email exists). */}
          <p className="tlr-login-forgot">
            <Link to="/forgot-password">Forgot password?</Link>
          </p>
        </Stack>
      </form>
      </div>
    </div>
  );
}
