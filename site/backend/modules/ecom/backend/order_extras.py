"""Ecom module — what the buyer writes for the shop at checkout (BACKLOG-0324; 0325 reuses it).

THE NOTE IS UNTRUSTED TEXT that lands on four surfaces: the Workbench, the receipt, the merchant's
email and the books CSV. Each surface escapes it in its own way; this module does the part that is
the same for all of them, once, on the server, before anything is stored.
"""

from __future__ import annotations

import logging
import unicodedata
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from fastapi import status
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.db import async_session_factory
from core.errors import AppError

from . import orders
from .models import EcomConfig, EcomTransaction

if TYPE_CHECKING:
    from .order_schemas import GiftIn
    from .schemas import ShippingIn

_log = logging.getLogger(__name__)
_TENANT = "default"

# C0 controls except LF, DEL and C1: invisible characters that a terminal, a log viewer or a mail
# client may act on.
_STRIP = dict.fromkeys([*(c for c in range(0x00, 0x20) if c != 0x0A), 0x7F, *range(0x80, 0xA0)])

# Orly M-1: U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR are hard breaks to every renderer
# that follows UAX #14 (a mail client's <pre>, most text views). Left as they are, a note could
# draw a forged "From:" line into the owner's mail, and a card could pass the 6-line cap. They
# become "\n" BEFORE the caps, so the stored text is exactly what was judged. BACKLOG-0331 (Orly's
# review ruling): VT, FF and NEL are UAX #14 hard breaks too, so they join them; a one-line field
# refuses them and the note and card count them as lines. A TAB becomes one space, not nothing.
_TO_LF = {0x2028: "\n", 0x2029: "\n", 0x0B: "\n", 0x0C: "\n", 0x85: "\n", 0x09: " "}

#: The two format characters kept: ZERO WIDTH JOINER holds an emoji sequence (a family) together,
#: and ZERO WIDTH NON-JOINER is orthographic in Persian and Indic scripts (0331, Orly's ruling).
_JOINERS = ("\u200d", "\u200c")
#: The tag block. 97 of its 128 code points are Cf; the other 31 are unassigned (Cn) today, and a
#: later Unicode may assign them, so the whole block goes by range rather than by category.
_TAGS = range(0xE0000, 0xE0080)


def _visible(ch: str) -> bool:
    # Every Cf (format) character is invisible by definition: the bidi embeddings, overrides and
    # isolates (display spoofing), U+200B-U+200F, U+061C, U+2060-U+2064, U+FEFF and the tag
    # characters (ASCII smuggled invisibly into the Workbench, both CSVs, and anything that later
    # reads orders with a model).
    return ch in _JOINERS or (unicodedata.category(ch) != "Cf" and ord(ch) not in _TAGS)


def clean_buyer_text(value: str, *, max_chars: int, max_lines: int | None = None) -> str | None:
    """Normalise a buyer's free text, THEN cap it; None when nothing is left.

    CRLF, a lone CR, U+2028/U+2029, VT, FF and NEL become LF first (a TAB one space), so each is
    a line break rather than a stripped control or a break the line cap cannot see. Controls and
    invisible format characters go next. The cap is counted after normalisation, so the stored
    text is exactly what was judged.
    """
    text = value.replace("\r\n", "\n").replace("\r", "\n").translate(_TO_LF).translate(_STRIP)
    text = "".join(ch for ch in text if _visible(ch)).strip()
    if not text:
        return None
    if len(text) > max_chars:
        raise ValueError(f"must be {max_chars} characters or fewer")
    if max_lines is not None and text.count("\n") >= max_lines:
        raise ValueError(
            "must be one line" if max_lines == 1 else f"must be {max_lines} lines or fewer"
        )
    return text


# ── The gift (BACKLOG-0325) ─────────────────────────────────────────────────────────────────
#
# A gift puts a THIRD PARTY into the order: `ship_*` becomes the recipient's address, and the card
# is a personal message to them. They never dealt with the shop and agreed to nothing, so the
# recipient is cut out of every place that belongs to the buyer (the ESP record, the greeting, the
# next prefill), and a gift checkout that never paid loses them 30 days after it lapsed (Orly O-1).

#: The refusal a checkout gets for a gift the shop did not offer on this cart (409).
GIFT_NOT_OFFERED = "This shop isn't offering a gift card on this order."

#: Orly O-1: thirty days after a never-paid checkout lapsed, no late settlement can still arrive.
GIFT_PURGE_AFTER = timedelta(days=30)
#: One run's bound, so a backlog is worked off over several checkouts, never in one long UPDATE.
GIFT_PURGE_BATCH = 500

# What a lapsed gift row forgets: the recipient, the card, and the buyer's note beside it. Money,
# state and `is_gift` stay, so the shop's analytics still count the abandoned checkout.
_GIFT_PII = (
    EcomTransaction.ship_name,
    EcomTransaction.ship_line1,
    EcomTransaction.ship_line2,
    EcomTransaction.ship_city,
    EcomTransaction.ship_region,
    EcomTransaction.ship_postal_code,
    EcomTransaction.ship_country,
    EcomTransaction.gift_message,
    EcomTransaction.buyer_note,
)


def resolve_gift(
    gift: GiftIn | None, config: EcomConfig | None, *, has_physical: bool
) -> str | None:
    """The card message to store, or None for an ordinary order.

    The server refuses what it did not offer: a gift on a shop that has not turned the option on,
    or on a cart with nothing to put a card in. Called before `reserve`: a refusal holds no stock.
    """
    if gift is None:
        return None
    if not (config is not None and config.gift_enabled and has_physical):
        raise AppError(
            "GIFT_NOT_OFFERED",
            status=status.HTTP_409_CONFLICT,
            message=GIFT_NOT_OFFERED,
        )
    return gift.message


def esp_attrs_for(shipping: ShippingIn | None, *, is_gift: bool) -> dict[str, str]:
    """The ESP record is the BUYER's (BACKLOG-0130). On a gift the address names the recipient,
    who is not our customer: their name must never become the buyer's name in a campaign."""
    if is_gift or shipping is None or not shipping.name:
        return {}
    return {"name": shipping.name}


def greeting_for(shipping: ShippingIn | None, *, is_gift: bool) -> str | None:
    """ "Hey, John." greets the device's owner. On a gift the name typed is the recipient's."""
    if is_gift or shipping is None:
        return None
    return shipping.name


async def purge_lapsed_gift_checkouts(session: AsyncSession, *, now: datetime) -> int:
    """Null the recipient, the card and the note on lapsed, never-paid gift rows; the count.

    Only `is_gift` rows, only rows that never reached an order state, only once their hold lapsed
    more than 30 days ago, and only rows that still hold something, so a second run finds nothing.
    Never a row with a `provider_ref` (Orly L-2): a charge was captured, and if its webhook was
    lost a later confirm makes it a paid gift, which must still have somewhere to ship.
    Both conditions are re-checked in the UPDATE itself: a row settled between the two statements
    keeps its address, and a row a concurrent purge already cleared is not counted twice (S4
    review #5). Logs and audits the COUNT, never a row: the point is to forget these people.
    """
    still_purgeable = (
        EcomTransaction.state.not_in(orders.ORDER_STATES),
        EcomTransaction.provider_ref.is_(None),
        or_(*(col.is_not(None) for col in _GIFT_PII)),
    )
    lapsed = (
        (
            await session.execute(
                select(EcomTransaction.id)
                .where(
                    EcomTransaction.tenant_id == _TENANT,
                    EcomTransaction.is_gift.is_(True),
                    EcomTransaction.expires_at < now - GIFT_PURGE_AFTER,
                    *still_purgeable,
                )
                .order_by(EcomTransaction.expires_at)
                .limit(GIFT_PURGE_BATCH)
            )
        )
        .scalars()
        .all()
    )
    if not lapsed:
        return 0
    result = await session.execute(
        update(EcomTransaction)
        .where(EcomTransaction.id.in_(lapsed), *still_purgeable)
        .values(
            ship_name=None,
            ship_line1=None,
            ship_line2=None,
            ship_city=None,
            ship_region=None,
            ship_postal_code=None,
            ship_country=None,
            gift_message=None,
            buyer_note=None,
        )
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    count = int(getattr(result, "rowcount", 0) or 0)
    _log.info("gift checkout purge: %d lapsed gift checkout(s) cleared", count)
    if count:
        await record_event(
            session,
            action="ecom.gift_checkouts_purged",
            tenant=_TENANT,
            detail={"count": count},
        )
    return count


async def purge_lapsed_gift_checkouts_job() -> None:
    """Run the purge after a checkout's response, on a session of its own (compute restraint: it
    rides the event that can create a gift row, never a schedule). FAIL-SOFT: a purge that fails
    must never touch the sale that triggered it, and its warning names only the error's TYPE,
    because a driver error's text can carry the statement's parameters, which are the PII."""
    try:
        async with async_session_factory() as session:
            await purge_lapsed_gift_checkouts(session, now=datetime.now(UTC))
    except Exception as exc:  # a post-response job must never surface as a 500
        _log.warning("gift checkout purge skipped: %s", type(exc).__name__)
