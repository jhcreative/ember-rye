"""The owner's notice for a Signup block that asks for one (BACKLOG-0431).

One plain-text email to the site owner per accepted signup on a block whose editor ticked "Email me
when someone signs up". Rockstar Blends' wholesale signup is the start of a sale: a practice leaves
a work email expecting Heather to write back, and nobody at the site otherwise hears about it until
someone opens Kit's subscriber list.

The same seam and the same promises as the review notice (`core/reviews.notify()`):

  * BEST-EFFORT. The consent row and the mirror job are the durable facts; this mail is the nudge.
    It runs as a background task after the signup has committed and the visitor has had their 202,
    so a mail failure can never fail the signup or change what the visitor sees.
  * NEVER SILENT. No address configured is logged at info, a failed send at warning, each with the
    consent id, so a typo'd SIGNUP_NOTIFY_EMAIL shows up in the logs rather than as a quiet inbox.
  * NO NEW OUTBOUND CALL to the email provider. The list is named by its id and by whose it is (the
    block's own or the site's signup list); asking Kit for the form's name would be a second
    provider round-trip per signup on an anonymous route, for a label the owner can read in Kit.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from html import escape

from core.config import Settings, get_settings
from core.email import EmailSendError, send_email

_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class SignupNotice:
    """What the notice says — gathered in the request, sent after it.

    Plain values only: the background task must not hold the request's session or ORM rows
    (the mirror delivery's session contract, `router.deliver_mirror_job`).
    """

    consent_id: uuid.UUID
    page_title: str
    email: str
    list_ref: str
    own_list: bool  # True → the block's own list (BACKLOG-0429); False → the site's signup list
    at: datetime


def current_settings() -> Settings:
    """The instance's settings, looked up at send time. One name to patch in a test."""
    return get_settings()


def notify_address(settings: Settings) -> str:
    """Where a notice goes: SIGNUP_NOTIFY_EMAIL, else ORDER_NOTIFY_EMAIL, else "" (nobody).

    One function so the editor's "it will go to …" line and the sender cannot disagree.
    """
    return settings.SIGNUP_NOTIFY_EMAIL.strip() or settings.ORDER_NOTIFY_EMAIL.strip()


def notice_text(notice: SignupNotice) -> str:
    whose = "this block's own list" if notice.own_list else "the site's signup list"
    return (
        f"New signup on {notice.page_title}.\n\n"
        f"Address: {notice.email}\n"
        f"List: {notice.list_ref} ({whose})\n"
        f"Time: {notice.at.astimezone(UTC):%Y-%m-%d %H:%M} UTC\n\n"
        "They have not confirmed yet: the email provider has sent them its confirmation."
    )


def send_signup_notice(notice: SignupNotice, settings: Settings | None = None) -> bool:
    """Send the owner's notice for one accepted signup. Returns whether a mail went.

    Synchronous on purpose: `send_email` is a blocking POST, and FastAPI runs a sync background
    task in its threadpool, off the event loop.

    WHAT THIS DEFENDS AGAINST: the address is the one thing in this mail a stranger typed. It is
    escaped into the HTML part (an email client is one more renderer, `reviews.notify`'s rule),
    and the subject carries only the page title, which an editor wrote.

    NOTHING ESCAPES. A background task that raises dies in the server log with no signup id
    attached, which is the silent failure this module promised not to have; every error is
    caught here and logged with the consent id.
    """
    try:
        settings = settings or current_settings()
        to = notify_address(settings)
        if not to:
            _log.info("signup %s: no notify address, owner not notified", notice.consent_id)
            return False
        text = notice_text(notice)
        send_email(
            settings,
            to=to,
            subject=f"New signup on {notice.page_title}",
            html=f'<pre style="font-family:inherit">{escape(text)}</pre>',
            text=text,
        )
    except EmailSendError as exc:
        _log.warning("signup %s: owner notice failed: %s", notice.consent_id, exc)
        return False
    except Exception:  # a background task must never die silently
        _log.warning("signup %s: owner notice failed", notice.consent_id, exc_info=True)
        return False
    return True
