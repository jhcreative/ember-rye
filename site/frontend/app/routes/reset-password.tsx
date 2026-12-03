import { Link, useFetcher } from "react-router";

import type { Route } from "./+types/reset-password";
import type { components } from "../lib/api/types.gen";
import { forwardedForHeaders } from "../lib/api.server";
import { PAGE_FETCH_TIMEOUT_MS } from "../lib/fetch-bounds";
import { useForm, required, compose, minLength } from "../components/forms";
import {
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_LENGTH,
  PASSWORD_CLASSES,
  evaluatePasswordRules,
  passwordByteLength,
  passwordRejectionMessage,
} from "../lib/password-policy";
import { isSiteBusy } from "../lib/busy-refusal";
import { Stack, TextInput, Button } from "../components/primitives";
import { StatusNote } from "../components/status-note";

// Workbench/auth chrome stylesheet (BACKLOG-0113). `app.scss` is imported by
// `root.tsx` and loads everywhere; this sheet carries the editor-only rules and
// loads ONLY on the routes that are actually the editor, so a brochure visitor
// never downloads it.
import "../workbench.scss";

// PasswordResetAcceptRequest is the GENERATED contract type (ADR-0017).
type PasswordResetAcceptRequest =
  components["schemas"]["PasswordResetAcceptRequest"];

// Top-level route (routes.ts), a sibling of /login — NOT under /workbench. The
// person here is, by definition, logged out (that's why they're resetting);
// the backend's email link points at THIS path (routers/auth.py — fixed
// during this same round, it previously pointed at the gated /workbench/...).

export function loader({ request }: Route.LoaderArgs) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  return { token };
}

export async function action({ request, context }: Route.ActionArgs) {
  const body = (await request
    .json()
    .catch(() => ({}))) as Partial<PasswordResetAcceptRequest>;
  const token = String(body.token ?? "");
  const newPassword = String(body.new_password ?? "");

  const res = await fetch(`${context.apiUrl}/api/auth/password-reset/accept`, {
    method: "POST",
    signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
    // The accept path is rate-limited and audited on the caller's IP too
    // (routers/auth.py) — same forwarding, same reason as the request path.
    headers: { "content-type": "application/json", ...forwardedForHeaders(request) },
    body: JSON.stringify({ token, new_password: newPassword }),
  });

  if (!res.ok) {
    // The backend collapses every TOKEN failure reason (unknown/expired/consumed)
    // to the SAME RESET_TOKEN_INVALID envelope (T-I5-family), and this action
    // mirrors that uniformity rather than trying to be more specific.
    //
    // But not every failure is a token failure. A password refused for being
    // breached or over bcrypt's byte limit (BACKLOG-0001) arrives as its own 422,
    // and reporting THAT as "your link is invalid" is simply false — the link is
    // fine, the token is still unconsumed, and the person can try another password
    // with the same link. Telling them to go request a new email instead would
    // send them around a loop that fails identically every time (PQ-5, DOD-5).
    // A throttle is not an invalid link, and telling someone their link expired sends
    // them to request a new email — which is also rate-limited, so the loop widens
    // (John, 2026-08-13). Checked BEFORE the body is read: a 429 carries no rejection.
    // A busy site (the bcrypt pool's `Retry-After: 1`, Cesar's R2) is not the person's attempts
    // either. The token is unburned on any 429 (the session rolls back), so the link still works.
    if (res.status === 429) {
      return {
        error: isSiteBusy(res)
          ? "The site is busy right now. Try again in a few seconds. Your link still works."
          : "Too many attempts. Wait about a minute, then try again.",
        retryable: true as const,
      };
    }
    const rejection = passwordRejectionMessage(
      await res.json().catch(() => null),
    );
    if (rejection) return { error: rejection, retryable: true as const };
    return { error: "This password reset link is invalid or has expired." };
  }
  return { done: true as const };
}

export function meta() {
  return [{ title: "Reset password" }];
}

export default function ResetPassword({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<typeof action>();

  const form = useForm<{ new_password: string; confirm_password: string }>({
    initial: { new_password: "", confirm_password: "" },
    validators: {
      // Client-mirror of the backend's floor (core.auth.MIN_PASSWORD_LENGTH,
      // reached through app/lib/password-policy so the number is not written
      // out a second time — BACKLOG-0001; a scaffold test fails if the two
      // sides drift). The backend is still the real authority; this only
      // spares the user a doomed submit (C-3). Security review
      // docs/security/reviews/ADR-0027-rbac-user-surface-review.md (H-2):
      // this comment used to claim the floor existed here and it didn't —
      // it does now, on both sides.
      //
      // Length is all the client can check. Whether the password is one of the
      // several hundred million already published in a breach is knowable only
      // to the backend, so that rejection arrives as a 422 the action turns into
      // a message — the floor here is not, and cannot be, a strength promise.
      new_password: compose(
        required("New password is required"),
        minLength(
          MIN_PASSWORD_LENGTH,
          `Must be at least ${MIN_PASSWORD_LENGTH} characters`,
        ),
        // The byte ceiling, which is bcrypt's and not a preference. Mirrored here for the
        // same reason the floor is: the backend answers a too-long password with
        // PASSWORD_TOO_LONG, and a form that lets the submit go anyway spends a round trip
        // to say what it already knew. Checked in BYTES — `.length` would wave through 19
        // emoji, which read as short and weigh 76.
        (value: string) =>
          passwordByteLength(value) > MAX_PASSWORD_BYTES
            ? `Too long — ${passwordByteLength(value)} bytes of a ${MAX_PASSWORD_BYTES}-byte limit. Accented and non-Latin characters count as more than one.`
            : undefined,
        // Composition (ADR-0073). Mirrors core.auth.PASSWORD_CLASSES, so the form refuses
        // exactly what the API refuses and names the same missing class.
        (value: string) => {
          const missing = PASSWORD_CLASSES.filter((c) => !c.test.test(value));
          if (missing.length === 0) return undefined;
          return `Still needs: ${missing.map((c) => c.label.toLowerCase()).join(", ")}.`;
        },
      ),
      // The confirm field. A reset is recoverable — a wrong password can be reset again
      // with another link — so this is not the unrecoverable case the export passphrase
      // is. It is here because a password typed once and hidden behind dots is a password
      // nobody has read, and the cost of the typo is being locked out of the site you
      // just tried to get back into (John, 2026-08-08).
      confirm_password: (value: string, all: { new_password: string }) =>
        value === all.new_password ? undefined : "The two passwords do not match.",
    },
  });

  // The rules, and where the password stands against each, recomputed as it is typed.
  const rules = evaluatePasswordRules(form.values.new_password);

  const submitting = fetcher.state !== "idle";
  const done = fetcher.data && "done" in fetcher.data;
  const error =
    fetcher.data && "error" in fetcher.data ? fetcher.data.error : undefined;
  // A rejection the user can act on right here, with the link they already have.
  const retryable = Boolean(fetcher.data && "retryable" in fetcher.data);
  const noToken = !loaderData.token;

  const onSubmit = form.handleSubmit((json) => {
    fetcher.submit(
      { new_password: json.new_password, token: loaderData.token },
      { method: "post", encType: "application/json" },
    );
  });

  return (
    <div className="tlr-page-column">
      <h1 className="tlr-page-title-display">Reset password</h1>
      <div className="tlr-login-form-wrap">
        {done ? (
          <StatusNote status="empty">
            Password updated. <Link to="/login">Sign in</Link> with your new
            password.
          </StatusNote>
        ) : noToken ? (
          <StatusNote status="error">
            This link is missing its reset token. Request a new one from{" "}
            <Link to="/forgot-password">Forgot password</Link>.
          </StatusNote>
        ) : (
          <>
            {error ? (
              <p role="alert" className="tlr-admin-error tlr-login-error">
                {error}
                {/* "Request a new link" is the right next step ONLY when the link
                    is what failed. A password we refused leaves the token intact,
                    so offering a new link there would send the user to fetch a
                    fresh email they do not need — and would imply the password
                    they chose was fine. It was not; the message above says so. */}
                {retryable ? null : (
                  <>
                    {" "}
                    <Link to="/forgot-password">Request a new link</Link>
                  </>
                )}
              </p>
            ) : null}
            <form onSubmit={onSubmit} noValidate className="tlr-login-form">
              <Stack gap="wide">
                <div>
                  <TextInput
                    label="New password"
                    type="password"
                    autoComplete="new-password"
                    describedBy="password-rules"
                    {...form.field("new_password")}
                  />
                  {/* The rules, stated up front rather than discovered by being refused.
                      Two of the three are unguessable from outside: nobody assumes a
                      72-BYTE ceiling, and nobody assumes their password is disqualified
                      for having appeared in someone else's breach.

                      NOT `aria-live`. The list is tied to the input by `describedBy`, so a
                      screen reader reads it when the field takes focus; re-announcing it
                      on every keystroke would talk over the person typing. The marks are
                      for the eye, and each carries its state as text for anyone who goes
                      back to check.

                      In flow, and it never changes HEIGHT — only the marks change — so
                      nothing below it moves while the password is typed (PQ-12). */}
                  <ul id="password-rules" className="tlr-password-rules">
                    {rules.map((r) => (
                      <li key={r.id} data-state={r.state}>
                        <span className="tlr-password-rule-mark" aria-hidden="true">
                          {r.state === "met" ? "\u2713" : r.state === "pending" ? "\u2022" : "\u25cb"}
                        </span>
                        <span className="tlr-password-rule-state">
                          {r.state === "met"
                            ? "Met: "
                            : r.state === "pending"
                              ? "Checked on submit: "
                              : "Not yet met: "}
                        </span>
                        {r.label}
                      </li>
                    ))}
                  </ul>
                </div>
                {/* Typed once and hidden behind dots is typed by nobody — and the cost of
                    the typo is being locked out of the site you were trying to get back
                    into. `runValidators` re-runs every validator on every change, so
                    editing the password above re-checks this match rather than leaving a
                    stale "they match" from before the edit. */}
                <TextInput
                  label="Repeat the password"
                  type="password"
                  autoComplete="new-password"
                  {...form.field("confirm_password")}
                />
                <div>
                  <Button type="submit" disabled={!form.isValid || submitting}>
                    {submitting ? "Saving…" : "Set new password"}
                  </Button>
                </div>
              </Stack>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
