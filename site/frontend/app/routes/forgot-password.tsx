import { Link, useFetcher } from "react-router";

import type { Route } from "./+types/forgot-password";
import type { components } from "../lib/api/types.gen";
import { forwardedForHeaders } from "../lib/api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { useForm, required, email as emailRule, compose } from "../components/forms";
import { Stack, TextInput, Button } from "../components/primitives";
import { StatusNote } from "../components/status-note";

// Workbench/auth chrome stylesheet (BACKLOG-0113). `app.scss` is imported by
// `root.tsx` and loads everywhere; this sheet carries the editor-only rules and
// loads ONLY on the routes that are actually the editor, so a brochure visitor
// never downloads it.
import "../workbench.scss";

// PasswordResetRequest is the GENERATED contract type (ADR-0017) — same
// discipline as login.tsx's LoginRequest.
type PasswordResetRequest = components["schemas"]["PasswordResetRequest"];

// Top-level route (routes.ts), a sibling of /login — NOT under /workbench, which
// is gated (app/lib/auth.ts GATED_PREFIXES). This page must be reachable by a
// logged-out visitor; that's the whole point of it.

export async function action({ request, context }: Route.ActionArgs) {
  const body = (await request.json().catch(() => ({}))) as Partial<PasswordResetRequest>;
  const email = String(body.email ?? "");

  // Same-origin → server-to-server, same C-7 reasoning as login.tsx.
  const res = await fetch(`${context.apiUrl}/api/auth/password-reset`, {
    method: "POST",
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    // Same reason as login.tsx: `password_reset_limiter` is 5-per-60s PER IP, and
    // without the forwarded address every visitor shares one bucket.
    headers: { "content-type": "application/json", ...forwardedForHeaders(request) },
    body: JSON.stringify({ email }),
  });

  // The backend's response is UNIFORM regardless of whether the email
  // matches an account (T-I5 — see routers/auth.py). This action must not
  // introduce a branch the backend doesn't have: always report "sent",
  // never distinguish a 4xx/5xx here into a different message that could
  // leak account existence. A genuine network/transport failure (res itself
  // never resolves) still reaches the catch in the fetcher — that's an honest
  // "something went wrong," not an enumeration signal.
  if (!res.ok) {
    // The throttle says so plainly. `password_reset_limiter` is 5-per-60s per IP, and
    // "Something went wrong. Please try again." invites exactly the retry that keeps the
    // bucket empty (John, 2026-08-13 — the login screen had the same defect).
    //
    // This does NOT weaken T-I5. The uniform response above exists so a stranger cannot
    // learn whether an email is registered; a throttle is a fact about the CALLER, not
    // about any account, and the backend keeps 429 out of its uniform envelope for that
    // exact reason.
    if (res.status === 429) {
      return { error: "Too many attempts. Wait about a minute, then try again." };
    }
    // BACKLOG-0271 — the site has no public origin to build a link on. Retrying cannot fix
    // that, so "try again" would be a lie; say who can. Same T-I5 reasoning as the throttle:
    // the backend refuses before the account lookup, so this is a fact about the SITE.
    if (res.status === 503) {
      const env = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      if (env?.error?.code === "RESET_UNAVAILABLE" && env.error.message) {
        return { error: env.error.message };
      }
    }
    return { error: "Something went wrong. Please try again." };
  }
  return { sent: true as const };
}

export function meta() {
  return [{ title: "Forgot password" }];
}

export default function ForgotPassword() {
  const fetcher = useFetcher<typeof action>();

  const form = useForm<PasswordResetRequest>({
    initial: { email: "" },
    validators: {
      email: compose(required("Email is required"), emailRule()),
    },
  });

  const submitting = fetcher.state !== "idle";
  const sent = fetcher.data && "sent" in fetcher.data;
  const error = fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;

  const onSubmit = form.handleSubmit((json) => {
    fetcher.submit(json, { method: "post", encType: "application/json" });
  });

  return (
    <div className="tlr-page-column">
      <h1 className="tlr-page-title-display">Forgot password</h1>
      <div className="tlr-login-form-wrap">
        {sent ? (
          <StatusNote status="empty">
            If that email is registered, a reset link is on its way. Check your
            inbox.
          </StatusNote>
        ) : (
          <>
            {error ? (
              <p role="alert" className="tlr-admin-error tlr-login-error">
                {error}
              </p>
            ) : null}
            <form onSubmit={onSubmit} noValidate className="tlr-login-form">
              <Stack gap="wide">
                <TextInput
                  label="Email"
                  type="email"
                  autoComplete="username"
                  {...form.field("email")}
                />
                <div>
                  <Button type="submit" disabled={!form.isValid || submitting}>
                    {submitting ? "Sending…" : "Send reset link"}
                  </Button>
                </div>
              </Stack>
            </form>
          </>
        )}
        {/* Both states — before and after sending — had no way back but the browser's
            (Jony, 0011 #13). Same util-link voice as login's "Forgot password?". */}
        <p className="tlr-login-forgot">
          <Link to="/login">Back to sign in</Link>
        </p>
      </div>
    </div>
  );
}
