"""Password-reset email body — plain text + minimal HTML (ADR-0026).

Terse, functional, no illustrations — the same empty-state ethos Round 5
already set for the product ("one short sentence, no illustrations") applies
here too: a password-reset email is a security-sensitive utility message, not
a marketing moment. If this copy ever needs a brand-voice pass, that is Kriz's
lane (BP-4) — the initial version is deliberately plain.

Both `render_html` and `render_text` take the SAME `reset_link` and say the
SAME thing — no information appears in one that's missing from the other,
so a text-only mail client's reader isn't missing anything a HTML reader gets.
"""

from __future__ import annotations

from html import escape

_TTL_HOURS_TEXT = "1 hour"


def render_text(reset_link: str) -> str:
    """Plain-text body — the fallback every mail client can render."""
    return (
        "A password reset was requested for your account.\n\n"
        f"Reset your password: {reset_link}\n\n"
        f"This link expires in {_TTL_HOURS_TEXT} and can only be used once.\n\n"
        "If you didn't request this, you can ignore this email — your password "
        "will not change."
    )


def render_html(reset_link: str) -> str:
    """Minimal HTML body — one link, no images, no styling beyond system fonts.

    `reset_link` is instance-constructed: `core.config.public_base_url` (APP_BASE_URL, else
    ORIGIN — BACKLOG-0271) plus a CSPRNG token from core.password_reset. Nothing an outside
    party controls reaches it, but it IS attribute-escaped (PR #240 S-2): two configuration
    sources now feed this `href`, and a `"` in a base's path passes the base-URL check.
    Escaping costs nothing on an ordinary link except `&` → `&amp;`, which every client decodes.
    """
    return (
        "<!doctype html><html><body "
        'style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; '
        'color: #1a1a1a; line-height: 1.5;">'
        "<p>A password reset was requested for your account.</p>"
        f'<p><a href="{escape(reset_link, quote=True)}">Reset your password</a></p>'
        f"<p>This link expires in {_TTL_HOURS_TEXT} and can only be used once.</p>"
        "<p>If you didn't request this, you can ignore this email — your "
        "password will not change.</p>"
        "</body></html>"
    )
