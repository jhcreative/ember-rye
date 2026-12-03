"""Pydantic schemas for /api/auth/*.

These are the OpenAPI contract Nathan codes the frontend against. RTS-2:
schemas defined before route bodies. Every field carries an `examples`
entry so the generated OpenAPI doc renders something meaningful in the
Swagger UI (DOD-2, DOD-6).

AUTH-min scope was login + the 401 detail. ADR-0026 (multi-user auth,
self-serve password reset) adds the three schemas at the bottom of this
file. Refresh tokens and per-device sessions remain out of scope.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from core.auth import MIN_PASSWORD_LENGTH


class LoginRequest(BaseModel):
    """Body of POST /api/auth/login.

    Note on email validation: we use `str` (not pydantic's `EmailStr`) here
    deliberately. Verifying email *shape* would require pulling in
    `email-validator`, and the auth code does not care about shape — it only
    cares whether the submitted email matches a `users` row exactly (ADR-0026).
    Letting an invalid-shape email through costs nothing: it falls through to a
    constant-time INVALID_CREDENTIALS the same as any other wrong email. One
    fewer dep is the right call (ADR-0001 spirit: smallest surface that
    delivers the security guarantee).
    """

    email: str = Field(
        ...,
        min_length=1,
        max_length=254,  # RFC 5321 SMTP envelope max.
        description="Account email, looked up case-insensitively in the users table.",
        examples=["admin@example.com"],
    )
    password: str = Field(
        ...,
        min_length=1,
        max_length=128,
        description=(
            "Account password. Bcrypt's plaintext upper bound is 72 bytes; we cap at 128 "
            "characters here as a soft DoS limit. Passwords longer than 72 bytes will "
            "fail to verify by design."
        ),
        examples=["correct horse battery staple"],
    )


class LoginResponse(BaseModel):
    """Successful login response body.

    The JWT itself does NOT appear in the body — it is set as an HttpOnly
    cookie. Returning the JWT in the body is the classic "stash it in
    localStorage" anti-pattern that opens T-S1 to XSS exfil. Don't.

    `expires_at` IS safe to return: it is a timestamp, not the token. The client
    schedules its idle warning / sliding-session machine off it (ADR-0018) WITHOUT
    ever reading the HttpOnly cookie (C-7 preserved).
    """

    status: str = Field(
        default="ok",
        description="Always 'ok'. The Set-Cookie header carries the session.",
        examples=["ok"],
    )
    expires_at: datetime = Field(
        ...,
        description=(
            "UTC instant the issued session token expires (now + 15 min). A "
            "timestamp only — never the token. Drives the client's sliding-session "
            "warning/logout machine (ADR-0018)."
        ),
        examples=["2026-06-08T16:00:00Z"],
    )


class RenewResponse(BaseModel):
    """Successful session-renewal response body (POST /api/auth/renew, ADR-0018).

    Same shape as login's success: the rotated JWT rides a fresh Set-Cookie
    (HttpOnly); the body carries only the new `expires_at` so the client can
    reset its sliding-session clock. The token never appears here.
    """

    status: str = Field(
        default="ok",
        description="Always 'ok'. The Set-Cookie header carries the rotated session.",
        examples=["ok"],
    )
    expires_at: datetime = Field(
        ...,
        description="UTC instant the renewed session token expires (now + 15 min).",
        examples=["2026-06-08T16:15:00Z"],
    )


class _AuthErrorBody(BaseModel):
    """Inner `error` object — see `AuthErrorResponse`."""

    code: str = Field(
        ...,
        description="Either 'INVALID_CREDENTIALS' (login) or 'UNAUTHENTICATED' (protected route).",
        examples=["INVALID_CREDENTIALS"],
    )
    message: str = Field(
        ...,
        description=(
            "Canonical user-facing message — same string for every instance of a given code."
        ),
        examples=["Invalid email or password."],
    )


class AuthErrorResponse(BaseModel):
    """The 401 body returned by login failures and require_user failures.

    Wraps `{code, message}` under an `error` key — the canonical envelope used
    by every backend error response. Both `code` values are opaque from the
    client's perspective; the `message` is the same string for every instance
    of a given code (sourced from `core.errors._DEFAULT_MESSAGES`).

    Uniformity is load-bearing: an attacker cannot distinguish "no such user"
    from "wrong password" or "expired token" from "tampered signature" by
    reading the body, because both modes resolve to the same code AND the
    same message via the registry.
    """

    error: _AuthErrorBody = Field(
        ...,
        description="Structured error payload. Code is for branching; message is for display.",
    )


class PasswordResetRequest(BaseModel):
    """Body of POST /api/auth/password-reset — self-serve reset request (ADR-0026).

    Note there is no server-side signal in the RESPONSE distinguishing "that
    email exists" from "it doesn't" — see `PasswordResetResponse` and
    routers/auth.py. The request schema itself has nothing special: any string
    up to the SMTP envelope max is accepted and looked up; an unknown email is
    handled inside the route, not rejected here (rejecting here would itself
    be a shape-based enumeration signal for malformed-but-plausible emails).
    """

    email: str = Field(
        ...,
        min_length=1,
        max_length=254,
        description="The account email to send a reset link to, if an account exists for it.",
        examples=["client@example.com"],
    )


class PasswordResetResponse(BaseModel):
    """Response body for POST /api/auth/password-reset.

    ALWAYS this exact shape, regardless of whether the submitted email matched
    a real account (T-I5-family anti-enumeration — see routers/auth.py). The
    client UI shows the same "check your email" message in both cases; there
    is no code path in which the response body reveals account existence.
    """

    status: str = Field(
        default="ok",
        description="Always 'ok'. Does not imply an email was actually sent.",
        examples=["ok"],
    )
    message: str = Field(
        default="If that email is registered, a reset link is on its way.",
        description="Fixed, uniform message — never varies with account existence.",
        examples=["If that email is registered, a reset link is on its way."],
    )


class PasswordResetAcceptRequest(BaseModel):
    """Body of POST /api/auth/password-reset/accept — completes a reset (ADR-0026).

    `token` is the raw value from the emailed link — this schema does not
    validate its shape beyond non-empty; `core.password_reset.consume_password_
    reset` is where a bad/expired/consumed token is rejected (uniformly, see
    RESET_TOKEN_INVALID). `new_password` reuses login's 128-char soft DoS cap
    and bcrypt's 72-byte plaintext-limit caveat, but NOT login's `min_length=1`
    — login must accept whatever password was actually chosen, however weak;
    this endpoint is where the password IS chosen, so it's the one place a
    strength floor belongs (NIST SP 800-63B's 8-char minimum). This endpoint
    is the ONLY path by which any non-bootstrap account ever gets a password
    (`POST /api/users` creates `password_hash=NULL`) — a security-review
    finding (H-2, `docs/security/reviews/ADR-0027-rbac-user-surface-review.md`)
    that this was `min_length=1` here, same as the field it superficially
    resembles but is NOT the same security context as.
    """

    token: str = Field(
        ...,
        min_length=1,
        max_length=512,
        description="The raw reset token from the emailed link.",
        examples=["Uy3f...redacted...9kQ"],
    )
    new_password: str = Field(
        ...,
        min_length=MIN_PASSWORD_LENGTH,
        max_length=128,
        description=(
            "The account's new password. The floor is NIST SP 800-63B's 8 characters "
            "and the value is imported from core.auth.MIN_PASSWORD_LENGTH, not written "
            "here — the React reset form mirrors the same number and a scaffold test "
            "fails if they drift (BACKLOG-0001). Above the floor the password is screened "
            "against a known-breach corpus (core.password_screening); a hit is refused "
            "with PASSWORD_BREACHED, and a corpus outage lets the reset proceed. The "
            "128-char cap here is a soft DoS bound, NOT the real ceiling: bcrypt refuses "
            "anything over 72 BYTES, which is a smaller limit for non-ASCII text, and "
            "that refusal surfaces honestly as PASSWORD_TOO_LONG rather than a silent "
            "truncation."
        ),
        examples=["a new correct horse battery staple"],
    )


class PasswordResetAcceptResponse(BaseModel):
    """Successful response for POST /api/auth/password-reset/accept.

    No cookie is set here — accepting a reset changes the credential but does
    NOT log the caller in. This mirrors the standard "reset, then sign in with
    your new password" flow, and avoids conflating "I know the reset token"
    with "I now have an authenticated session" as a single step.
    """

    status: str = Field(
        default="ok",
        description="Always 'ok' on success.",
        examples=["ok"],
    )
    sessions_invalidated: bool = Field(
        default=True,
        description=(
            "Always true — a successful reset deletes the account's existing "
            "session row, forcing re-login everywhere. Standard practice after "
            "any credential change (a session established before the compromise "
            "that likely motivated the reset should not survive it)."
        ),
        examples=[True],
    )


class WhoAmI(BaseModel):
    """Response for GET /api/auth/me (ADR-0027).

    Exists because the frontend needs to know the VIEWER's own email + role
    to decide what UI to show — e.g. the Authors tab's Add/Delete controls
    and its role selector (agency-only may create 'admin') are gated on this,
    not just on whether a request succeeds or 403s. Deliberately the
    cheapest possible implementation: both fields already live in the
    verified JWT claims (`require_user`) — this route does NOT query the
    `users` table, so it costs nothing beyond what authentication already did.
    """

    email: str = Field(..., examples=["jamie@example.com"])
    role: Literal["agency", "admin", "editor", "author"] = Field(..., examples=["editor"])
