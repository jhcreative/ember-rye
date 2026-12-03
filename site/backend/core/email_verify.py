"""CLI: send ONE real transactional email through the configured Resend
credentials, and report plainly whether Resend accepted or refused it.

BACKLOG-0094 item 2. The old first-deploy gate (docs/runbooks/first-deploy.md
B2) only checked that `RESEND_API_KEY` / `RESEND_FROM_EMAIL` were non-empty
strings in `.env`. A box can have correct-LOOKING, even genuinely correct,
keys and still be unable to deliver to anyone but the Resend account owner —
the shared `onboarding@resend.dev` sender delivers ONLY to that account's own
address, HTTP 403 for everyone else. curationapp.com shipped exactly that and
it passed every existing gate for weeks (BACKLOG-0094). The only real test is
a real send to a real, non-operator recipient, reading what Resend's API
actually returns.

Deliberately reuses `core.email.send_email` — the ONE call site into Resend
(see that module's docstring on why there's exactly one) — rather than
re-implementing the HTTP request here. A verification path with its own,
second implementation could pass while the real path is broken, or fail while
the real path is fine; neither is useful.

Usage, run INSIDE the backend container so `get_settings()` reads the real,
running environment (see `scripts/verify-email-send.sh`, which wraps this):

    python -m core.email_verify --to ops@example.com

Exit 0 — Resend accepted the send. Exit 1 — it did not (bad/revoked key,
unverified sending domain, refused recipient, network failure); the reason is
`EmailSendError`'s message, which already excludes the API key and the raw
response body (see `core.email.send_email`).
"""

from __future__ import annotations

import argparse
import sys

from core.config import get_settings
from core.email import EmailSendError, email_transport_configured, send_email

_SUBJECT = "Tailor first-deploy email verification"
_HTML = (
    "<p>This is a real send from your Tailor instance's first-deploy email "
    "verification step (BACKLOG-0094 item 2). If you received this, outbound "
    "email works for recipients other than the Resend account owner.</p>"
)
_TEXT = (
    "This is a real send from your Tailor instance's first-deploy email "
    "verification step (BACKLOG-0094 item 2). If you received this, outbound "
    "email works for recipients other than the Resend account owner."
)


def main(argv: list[str] | None = None) -> int:
    """Parse `--to`, attempt one real send, print an honest result, return an
    exit code. No retry — this is a diagnostic gate, not a delivery path; a
    transient failure here should be re-run by the operator, not silently
    absorbed (PQ-5, same "no silent retry" stance as `send_email` itself)."""
    parser = argparse.ArgumentParser(
        prog="core.email_verify",
        description="Send one real test email via this instance's configured Resend credentials.",
    )
    parser.add_argument(
        "--to",
        required=True,
        help=(
            "Recipient address. Must NOT be the Resend account owner's own address — "
            "that address always succeeds and would prove nothing. See first-deploy.md B10a."
        ),
    )
    args = parser.parse_args(argv)

    settings = get_settings()
    if not email_transport_configured(settings):
        print(
            "EMAIL VERIFY FAILED: RESEND_API_KEY or RESEND_FROM_EMAIL is empty in this "
            "container's environment — fill .env (first-deploy.md B2) before running this.",
            file=sys.stderr,
        )
        return 1

    print(f"Sending a real test email from {settings.RESEND_FROM_EMAIL} to {args.to} ...")
    try:
        send_email(settings, to=args.to, subject=_SUBJECT, html=_HTML, text=_TEXT)
    except EmailSendError as exc:
        print(f"EMAIL VERIFY FAILED: Resend refused the send — {exc}", file=sys.stderr)
        return 1

    print(f"EMAIL VERIFY OK: Resend accepted the send to {args.to}.")
    print("Acceptance is not delivery — go confirm the message actually arrived.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
