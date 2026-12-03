"""The merchant's commerce words (BACKLOG-0180).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Request, Response, status
from pydantic import ValidationError

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from core.email import email_transport_configured

from ..commerce import format_price
from ..models import (
    EcomConfig,
    EcomRecognition,
    EcomTransaction,
)
from ..order_extras import clean_buyer_text
from ..schemas import (
    CommerceConfigRead,
    CommerceConfigWrite,
    RecognitionRead,
    ShippingIn,
    StorefrontRead,
    StorefrontShippingBand,
    TrustStripItem,
)
from ..shop_words import GIFT_PLACEHOLDER_DEFAULT, PAID_LINE_DEFAULT
from ._common import (
    _EDITOR_DEP,
    _RECOGNITION_COOKIE,
    _SESSION_DEP,
    _TENANT,
    _config_row,
    _live_recognition,
    _return_category,
    _tier_rows,
)

router = APIRouter()

# ── The merchant's commerce words (BACKLOG-0180) ───────────────────────────────────────────

#: BACKLOG-0314 — the paid line when the site has no way to send email: it claims nothing was
#: mailed (PQ-5). It replaces the merchant's line too, which may say "we emailed your receipt".
#: Copy: Lisa (BP-4).
PAID_LINE_NO_RECEIPT = "Keep your order number — it is your record of this purchase."


def _paid_line_of(row: EcomConfig | None) -> str:
    """The merchant's paid-ending line, or the module's neutral default."""
    line = (row.paid_line or "").strip() if row else ""
    return line or PAID_LINE_DEFAULT


def _trust_strip(row: EcomConfig | None) -> list[TrustStripItem]:
    """The strip as stored, re-validated on read (BACKLOG-0195): a row that predates the
    column, or a NULL, is an empty strip; a stored item that no longer validates is dropped
    rather than rendered — the schema is the edge and the read is the backstop."""
    items: list[TrustStripItem] = []
    stored = (row.trust_strip if row else None) or []
    for raw in stored:
        try:
            items.append(TrustStripItem.model_validate(raw))
        except ValueError:
            continue
    return items


def _config_read(row: EcomConfig | None) -> CommerceConfigRead:
    stored = (row.paid_line or "").strip() if row else ""
    emailed = email_transport_configured(get_settings())
    return CommerceConfigRead(
        paid_line=stored or None,
        paid_line_effective=(stored or PAID_LINE_DEFAULT) if emailed else PAID_LINE_NO_RECEIPT,
        receipt_emailed=emailed,
        trust_strip=_trust_strip(row),
        trust_strip_mark_media_id=row.trust_strip_mark_media_id if row else None,
    )


def _trust_strip_mark_url(row: EcomConfig | None) -> str | None:
    """The strip mark's serve URL (ecom15) — the media route at a small uncropped width; the
    renderer interpolates this string into `<img src>` and never a raw id."""
    mid = row.trust_strip_mark_media_id if row else None
    return f"/api/media/{mid}?w=400" if mid else None


def _free_over_display(row: EcomConfig | None) -> str | None:
    """The shop's free-shipping line as it would say it — "$150", never "$150.00" when the
    cents are zero (BACKLOG-0197). Null when the shop has no threshold. Through
    `format_price`, the one place cents become a decimal (Cesar: no fourth formatter); the
    shop's currency is the sellables' — v1 is USD, and a shop prices in one currency."""
    cents = row.free_over_cents if row else None
    if cents is None:
        return None
    return format_price(cents, "USD").removesuffix(".00")


@router.get("/storefront", response_model=StorefrontRead)
async def read_storefront(session: AsyncSession = _SESSION_DEP) -> StorefrontRead:
    """PUBLIC — the shop-level words a product page renders (BACKLOG-0195): the trust strip.
    No auth: it is on every product page for every visitor. Read by the module's `pageBody`
    seam through `ctx.apiFetch`, once per render."""
    row = await _config_row(session)
    # BACKLOG-0220 — the band a ONE-item order pays. Bands are contiguous from 1 (validated on
    # write, ADR-0091 §2), so the band whose `min_items` is 1 is that order's price; no bands →
    # null, and the Offer states no shipping rate.
    tiers = await _tier_rows(session)
    first = next((t for t in tiers if t.min_items == 1), None)
    return StorefrontRead(
        trust_strip=_trust_strip(row),
        trust_strip_mark_url=_trust_strip_mark_url(row),
        free_shipping_over_display=_free_over_display(row),
        one_item_shipping_cents=first.cents if first else None,
        free_over_cents=row.free_over_cents if row else None,
        # BACKLOG-0220b — the rate card as checkout charges it, ordered by min_items.
        shipping_bands=[
            StorefrontShippingBand(min_items=t.min_items, max_items=t.max_items, cents=t.cents)
            for t in tiers
        ],
        ships_to_country=row.ships_to_country if row else None,
        return_policy_category=_return_category(row),
        return_days=row.return_days if row else None,
        returns_path=row.returns_path if row else None,
        gift_offered=bool(row and row.gift_enabled),
        gift_placeholder=(row.gift_placeholder if row else None) or GIFT_PLACEHOLDER_DEFAULT,
    )


@router.get("/config", response_model=CommerceConfigRead)
async def read_commerce_config(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> CommerceConfigRead:
    """The merchant's words, for the Orders tab."""
    return _config_read(await _config_row(session))


@router.put("/config", response_model=CommerceConfigRead)
async def write_commerce_config(
    payload: CommerceConfigWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> CommerceConfigRead:
    """Set the merchant's paid-ending line; blank clears it and the default speaks again.

    The line is stored VERBATIM (John, 2026-09-20: Rockstar's words move; they are not
    rewritten) and rendered as text by the drawer — never markup.
    """
    row = await _config_row(session)
    if row is None:
        row = EcomConfig(tenant_id=_TENANT)
        session.add(row)
    # Each field is applied only when the request CARRIES it: the paid-line form and the
    # strip form share this endpoint and must not wipe each other's words (BACKLOG-0195).
    # `null` or blank still clears — omitted is "leave it".
    if "paid_line" in payload.model_fields_set:
        line = (payload.paid_line or "").strip()
        row.paid_line = line or None
    if "trust_strip" in payload.model_fields_set:
        row.trust_strip = (
            [item.model_dump() for item in payload.trust_strip] if payload.trust_strip else None
        )
    if "trust_strip_mark_media_id" in payload.model_fields_set:
        row.trust_strip_mark_media_id = payload.trust_strip_mark_media_id
    await session.flush()
    return _config_read(row)


def _prefill(last: EcomTransaction) -> ShippingIn | None:
    """The stored address as a prefill, through the same rules a checkout meets (BACKLOG-0331).

    An invisible character in a stored row is stripped here, as at checkout. A row written
    before 0331 may also hold a line break it would now refuse: it keeps what it holds (the
    ticket's scope) but is not offered back, so the buyer types the address, as on a new
    device, rather than meeting a 500.
    """
    try:
        return ShippingIn(
            name=last.ship_name or "",
            line1=last.ship_line1 or "",
            line2=last.ship_line2,
            city=last.ship_city or "",
            region=last.ship_region,
            postal_code=last.ship_postal_code or "",
            country=last.ship_country or "",
        )
    except ValidationError:
        return None


def _greeting(stored: str | None, shipping: ShippingIn | None) -> str | None:
    """The name to greet by, cleaned like the address (0331 review #1): the token row's own name
    through `clean_buyer_text`, else the CLEANED prefill's. A legacy name that would now be refused
    (a line break) greets nobody rather than drawing a second line in the drawer."""
    if stored:
        try:
            return clean_buyer_text(stored, max_chars=200, max_lines=1)
        except ValueError:
            return None
    return shipping.name if shipping else None


@router.get(
    "/recognition",
    response_model=RecognitionRead,
    status_code=status.HTTP_200_OK,
    responses={204: {"description": "This device is not recognised."}},
)
async def read_recognition(
    request: Request,
    response: Response,
    session: AsyncSession = _SESSION_DEP,
) -> RecognitionRead | Response:
    """Greet a returning buyer, from the DEVICE — never from a typed email (ADR-0057 §5).

    THIS HANDLER TAKES NO PARAMETERS. The token arrives as an HttpOnly cookie; there is no
    query field, no body, and no path segment an address could occupy. That is AC-M3b.03
    enforced by the shape of the route rather than by a reviewer remembering the rule:
    looking a buyer up by the email they typed is an enumeration oracle — a stranger could
    learn whether someone is a customer, their first name, and where they live — and the
    strongest form of "we don't do that" is that the code to do it does not exist.

    An unrecognised device gets 204: no body, no hint, and the same answer whether or not
    the person behind it has ever bought anything.
    """
    now = datetime.now(UTC)
    row = await _live_recognition(session, request.cookies.get(_RECOGNITION_COOKIE), now)
    if row is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # The prefill is the most recent shipping details THIS DEVICE typed: orders created under this
    # token (or carried to it by a rotation), never orders that merely share its email. The email
    # on the token row is whatever the device typed at checkout and proves nothing, so reading by
    # it handed a device that typed another buyer's address that buyer's name and ship-to, paid or
    # unpaid (BACKLOG-0528, audit run 1 L-01). No state filter is needed: every row this can reach
    # was typed on the device holding the token.
    last = (
        await session.execute(
            select(EcomTransaction)
            .where(
                EcomTransaction.tenant_id == _TENANT,
                EcomTransaction.recognition_id == row.id,
                EcomTransaction.ship_line1.is_not(None),
                # BACKLOG-0325: a gift's address is the recipient's. Never offer it back to the
                # buyer, and never let the greeting fallback below read the recipient's name.
                EcomTransaction.is_gift.is_(False),
            )
            .order_by(EcomTransaction.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    shipping = _prefill(last) if last is not None else None

    # A statement, not an attribute flush: a checkout on this device may rotate the token away
    # between the load above and this write, and a flush onto a deleted row is a StaleDataError
    # and a 500. Zero rows matched is the honest outcome there: nobody holds that token now.
    await session.execute(
        update(EcomRecognition)
        .where(EcomRecognition.id == row.id)
        .values(last_seen_at=now)
        .execution_options(synchronize_session=False)
    )
    await session.commit()

    return RecognitionRead(greeting_name=_greeting(row.greeting_name, shipping), shipping=shipping)
