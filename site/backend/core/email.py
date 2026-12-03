"""Transactional email via Resend — a thin wrapper, not the SDK (ADR-0026).

Security-adjacent (the API key is a secret, same trust tier as JWT_SECRET).

WHY NO `resend` SDK DEPENDENCY: Resend's send-email call is one POST with a
JSON body and a bearer token — the SDK buys nothing here that ~25 lines of
`httpx` doesn't already give us, and every dependency is a supply-chain
surface we didn't need to open (ADR-0001's "hand-rolled over hacked"
precedent: PyJWT over python-jose, bcrypt direct over passlib). If a future
need genuinely requires SDK-only functionality (webhooks, batch sends,
templates), add it then — not pre-emptively.

WHY THIS IS THE ONLY EMAIL CALL SITE: every feature that needs to email a user
goes through `send_email` — never a second httpx call to Resend elsewhere in
the codebase. One call site means one place to redact the API key from logs,
one place to update if the provider ever changes, and one place Orly reviews
for the outbound-secret trust boundary.
"""

from __future__ import annotations

import httpx

from core.config import Settings

_RESEND_ENDPOINT = "https://api.resend.com/emails"
_SEND_TIMEOUT_SECONDS = 8.0


class EmailSendError(Exception):
    """Raised when Resend rejects or fails to accept a send request.

    Deliberately NOT an `AppError` — this module has no HTTP-layer opinion.
    The caller (routers/auth.py) decides how a send failure surfaces to the
    client; for password-reset-request specifically, it must NOT surface as a
    distinct error the caller can use to enumerate whether an email exists
    (see routers/auth.py's uniform-response handling).
    """


class EmailNotConfiguredError(EmailSendError):
    """No sending key or no sender address, so nothing was attempted (BACKLOG-0314).

    Its own type so a caller can record "not configured" as a state rather than as a
    transport failure: the remedy is a setting, not a retry.
    """


def email_transport_configured(settings: Settings) -> bool:
    """True when both Resend settings hold a value. Says nothing about whether they work;
    `core.email_verify` is the real-send proof."""
    return bool(settings.RESEND_API_KEY.strip() and settings.RESEND_FROM_EMAIL.strip())


def send_email(
    settings: Settings, *, to: str, subject: str, html: str, text: str
) -> None:
    """Send one transactional email via Resend's REST API. Raises on failure.

    What this does: a single synchronous POST to Resend with `from`/`to`/
    `subject`/`html`/`text`. Synchronous (not `httpx.AsyncClient`) is
    deliberate — the only caller today (password-reset request) already sits
    behind a rate limit and a DB round-trip, so the extra network hop's
    latency is not on a hot path; adding async here would be complexity with
    no measured benefit (Fowler's Rule of Three — don't generalize ahead of a
    second caller that actually needs it).

    Why both `html` and `text`: some mail clients render text-only by default,
    and a text fallback is also the more honest, less-marketing-feeling format
    for a security-sensitive message like a password reset (Round 5's
    empty-state ethos — terse, no illustrations — applies to transactional
    email too).

    What would break if the API key were logged or returned: `settings
    .RESEND_API_KEY` is read ONLY here and passed ONLY in the Authorization
    header — never interpolated into a log line, an error message, or a
    response body. A key leak here is equivalent to a leaked ability to send
    email as this instance's verified domain.

    Raises `EmailNotConfiguredError` (before any request) when the key or the
    sender is empty, and `EmailSendError` on any non-2xx response or transport
    failure. Does NOT retry — a caller that needs retry semantics (none does
    today) adds it explicitly rather than this function silently retrying and
    potentially double-sending.
    """
    if not email_transport_configured(settings):
        raise EmailNotConfiguredError("Email sending is not configured")
    try:
        response = httpx.post(
            _RESEND_ENDPOINT,
            headers={"Authorization": f"Bearer {settings.RESEND_API_KEY}"},
            json={
                "from": settings.RESEND_FROM_EMAIL,
                "to": [to],
                "subject": subject,
                "html": html,
                "text": text,
            },
            timeout=_SEND_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        # Class name only: h11 quotes an illegal header value verbatim, so a key with a
        # stray newline or space would ride the exception text into a stored error. And
        # `from None`, not `from exc` (Orly L-3): a chained cause is rendered by every
        # `_log.exception` up the stack (auth.py's reset), quoting the header all the same.
        raise EmailSendError(f"Resend request failed: {type(exc).__name__}") from None

    if response.status_code >= 300:
        # Never include the response body verbatim in a raised message that
        # might reach a log an attacker can read via some other path — Resend
        # error bodies don't contain secrets, but keep the habit consistent.
        raise EmailSendError(f"Resend rejected the send: HTTP {response.status_code}")
