"""Checkout (ECOM-FRESH-M3b, ADR-0057).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from core.errors import AppError
from core.rate_limit import (
    checkout_limiter,
    make_rate_limit_dependency,
)
from models import Page

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the PAID buyer into the ESP is how a customer comes to exist
# (ECOM-FRESH-00 principle 1; the capture itself runs at settle, BACKLOG-0337), so checkout
# refuses below when the shop has no list to send a buyer to.
from modules.email.backend.models import EmailConfig

from .. import order_extras, orders
from ..commerce import format_price
from ..coupons import CouponInvalid, allocate_discount, resolve_coupon
from ..models import (
    EcomRecognition,
    EcomSellableVariant,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from ..reservation import Countable, Oversold, countable_for, reserve
from ..schemas import (
    CheckoutIn,
    CheckoutLineIn,
    CheckoutLineOut,
    CheckoutOut,
    EventRead,
    PhysicalGoodRead,
    ServiceRead,
    VariantPairIn,
    sellable_read_from_row,
)
from ..shipping import (
    ShippingUnconfigured,
    resolve_shipping,
    threshold_waives,
)
from ..tax import TaxableLine, TaxUnconfigured, resolve_tax
from ._common import (
    _COUPON_MESSAGES,
    _RECOGNITION_COOKIE,
    _SESSION_DEP,
    _TENANT,
    _config_row,
    _hash_token,
    _live_recognition,
    consent_versions_accepted,
)
from .commerce_words import PAID_LINE_NO_RECEIPT, _paid_line_of
from .payment import _audit_payment, _mark_paid
from .sellables import _option_values_by_page

router = APIRouter()

# ── Checkout (ECOM-FRESH-M3b, ADR-0057) ──────────────────────────────────────────────
#
# Two public routes. Neither can answer a question about an email, and that is
# structural rather than procedural — see `schemas.py`'s contract note and ADR-0057 §5.
#
# WHY A MODULE-SPECIFIC ERROR CODE IS FINE HERE. `AppError` reads its message from core's
# registry when none is given, and raises KeyError on an unknown code — a deliberate
# programming-error tripwire. Passing an explicit `message` alongside a module code uses
# the seam as intended: core must not learn the names of a module's failures (ADR-0047,
# "core never names a module"), and the client still branches on a stable `error.code`.


_CHECKOUT_HOLD_MINUTES = 30
_RECOGNITION_DAYS = 180


def _normalize_email(value: str) -> str:
    return value.strip().lower()


def _match_variant(
    variants: list[EcomSellableVariant], chosen: list[VariantPairIn]
) -> EcomSellableVariant | None:
    """Find the row a buyer's selection names, or None.

    Matched on VALUES in order, not on keys: the key is the option set's name and is the
    same for every row, so comparing it adds nothing — while a client that sends the pairs
    in a different order than the author declared them is naming the same combination and
    should not be refused for it.
    """
    if not chosen:
        return None
    values = [pair.value for pair in chosen]
    for variant in variants:
        row_values = [variant.option_1_value]
        if variant.option_2_value is not None:
            row_values.append(variant.option_2_value)
        if row_values == values or sorted(row_values) == sorted(values):
            return variant
    return None


def _read_for_variant(
    read: ServiceRead | PhysicalGoodRead | EventRead, variant: EcomSellableVariant
) -> Any:
    """The derived read for one matched variant row.

    Reaches back into the SAME derivation the page renders rather than re-deriving price
    and availability here — two derivations is how a checkout comes to disagree with the
    page a buyer was looking at.
    """
    values = [variant.option_1_value]
    if variant.option_2_value is not None:
        values.append(variant.option_2_value)
    for candidate in read.variants:
        if [option.value for option in candidate.options] == values:
            return candidate
    # Unreachable: the row came out of the same list this read was built from.
    raise ValueError("matched variant row is absent from its own read model")


@router.post(
    "/checkout",
    response_model=CheckoutOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))],
)
async def create_checkout(
    payload: CheckoutIn,
    request: Request,
    response: Response,
    background: BackgroundTasks,
    session: AsyncSession = _SESSION_DEP,
) -> CheckoutOut:
    """Record an UNPAID transaction. The buyer reaches the ESP only when it is paid (BACKLOG-0337).

    201, not 202: a transaction resource genuinely is created. Its state is
    `pending_payment` and the body says so — M3b ends at a recorded intent, and calling it
    an order before money moves is the fake status PQ-5 forbids. M4 attaches payment.

    Payment-adjacent, so the why is spelled out per the pedagogical-comments standard.

    THE SERVER RE-PRICES EVERYTHING (AC-M3b.08). Each line arrives as a page reference and
    a quantity; every amount below is read from `sellable_ext` at this instant. There is no
    client total to compare against because `CheckoutIn` has no field for one — E7 proved
    the re-pricing rule and this contract makes violating it unrepresentable.

    THE RESPONSE DOES NOT VARY ON WHETHER WE KNOW THE BUYER (AC-M3b.04). Nothing in this
    handler branches on the email's existence — it is not looked up, and `enqueue_mirror`'s
    own dedupe result is not surfaced, exactly as the Signup route deliberately returns the
    same body on a fresh enqueue and on a dedupe. A known and an unknown address produce
    byte-identical responses because there is no code path that could tell them apart.

    THE ESP CAPTURE IS NOT HERE (BACKLOG-0337). It is an enqueue on the settle path
    (`esp_capture.capture_paid_buyer`, from `_mark_paid`), so an abandoned checkout makes no
    customer and sends no list email, and a Kit outage still degrades to "the list lags".
    """
    now = datetime.now(UTC)

    # ONE read for the whole cart, not one per line: a 20-line cart must not be 20 round
    # trips. Duplicate page ids in the cart (two variants of one sellable) share the row.
    page_ids = [line.page_id for line in payload.lines]
    result = await session.execute(
        select(Page, SellableExt)
        .join(SellableExt, SellableExt.page_id == Page.id)
        .where(Page.id.in_(page_ids))
    )
    by_id: dict[uuid.UUID, tuple[Page, SellableExt]] = {
        page.id: (page, row) for page, row in result.all()
    }
    # And ONE read for every variant in the cart, for the same reason (ECOM-FRESH-M2g).
    variant_rows = (
        (
            await session.execute(
                select(EcomSellableVariant)
                .where(EcomSellableVariant.page_id.in_(page_ids))
                .order_by(EcomSellableVariant.position, EcomSellableVariant.option_1_value)
            )
        )
        .scalars()
        .all()
    )
    variants_by_page: dict[uuid.UUID, list[EcomSellableVariant]] = {}
    for variant_row in variant_rows:
        variants_by_page.setdefault(variant_row.page_id, []).append(variant_row)
    option_values_by_page = await _option_values_by_page(session, list(by_id.keys()))

    currency: str | None = None
    subtotal_cents = 0
    # The count that prices shipping (ecom08): PHYSICAL items only. A service or an event
    # never goes in the box, so it never moves the tier — same rule the address step uses.
    physical_items = 0
    has_physical = False
    # (line, page, row, unit cents, the counted pairs, the price-only (key, value, delta))
    PricedLine = tuple[
        CheckoutLineIn, Page, SellableExt, int, list[VariantPairIn], tuple[str, str, int] | None
    ]
    priced: list[PricedLine] = []
    claims: list[Countable] = []

    for line in payload.lines:
        found = by_id.get(line.page_id)
        if found is None:
            raise AppError(
                "SELLABLE_NOT_FOUND",
                status=status.HTTP_409_CONFLICT,
                message="One of the items in your cart is no longer for sale.",
            )
        page, row = found
        # Published-only, unconditionally. There is no `?preview=1` escape on this route:
        # previewing a draft is an editor's business, and BUYING one never is.
        if page.status != "published":
            raise AppError(
                "SELLABLE_NOT_FOUND",
                status=status.HTTP_409_CONFLICT,
                message="One of the items in your cart is no longer for sale.",
            )

        # WHAT IS BOUGHT IS THE COMBINATION, not the sellable (AC-M2g.04). A sellable with
        # option sets must be bought by naming one of them; a sellable without them must not
        # be sent options at all. Both directions are refused rather than guessed — picking
        # "the first size" for a buyer who named none is how someone receives the wrong shirt.
        # THE PRICE-ONLY PAIR IS SPLIT OFF FIRST (ECOM-VAR-01). It names a value of
        # `row.price_only_key`, not a combination row: the counted pairs are matched to a
        # row exactly as before, the price-only pair to one of the set's values, and its
        # adjustment rides on the unit price. A sellable with a price-only set must be sent
        # one of its values — a buyer who skipped "engraving" is not charged for either.
        page_variants = variants_by_page.get(page.id, [])
        page_values = option_values_by_page.get(page.id, [])
        price_only_key = row.price_only_key
        counted_pairs = [pair for pair in line.variant if pair.key != price_only_key]
        price_only_pairs = [pair for pair in line.variant if pair.key == price_only_key]
        selected = _match_variant(page_variants, counted_pairs)
        if page_variants and selected is None:
            raise AppError(
                "VARIANT_REQUIRED",
                status=status.HTTP_409_CONFLICT,
                message=f"Choose an option for “{page.title}” before checking out.",
            )
        if not page_variants and counted_pairs:
            raise AppError(
                "VARIANT_UNKNOWN",
                status=status.HTTP_409_CONFLICT,
                message=f"“{page.title}” has no options to choose.",
            )
        price_delta_cents = 0
        if price_only_key is not None:
            chosen_value = price_only_pairs[0].value if len(price_only_pairs) == 1 else None
            decoration = next(
                (
                    ov
                    for ov in page_values
                    if ov.option_key == price_only_key and ov.option_value == chosen_value
                ),
                None,
            )
            if decoration is None:
                raise AppError(
                    "VARIANT_REQUIRED",
                    status=status.HTTP_409_CONFLICT,
                    message=f"Choose {price_only_key} for “{page.title}” before checking out.",
                )
            price_delta_cents = decoration.price_delta_cents

        # The SERVER's availability judgment, from the same derivation the page and the
        # Offer node use — one signal, one answer (ADR-0058 §5 rule 8). A passed event is
        # unpurchasable however many seats remain, and that ordering is resolved in
        # `derive_availability`, not re-litigated per caller. With variants, the judgment is
        # the CHOSEN combination's: Small being gone must not stop anyone buying Large.
        read = sellable_read_from_row(
            row, now=now, variants=page_variants, option_values=page_values
        )
        available = read.availability.schema_org == "InStock"
        unit_cents = row.price_cents
        if selected is not None:
            chosen = _read_for_variant(read, selected)
            available = chosen.availability.schema_org == "InStock"
            unit_cents = chosen.price_cents
        # The adjustment, on top of whichever price governs — the same arithmetic
        # `variant_reads` used for the offer the buyer saw, so the till and the page agree.
        # Deltas are non-negative at the edge; the max() is a backstop, not a rule.
        unit_cents = max(unit_cents + price_delta_cents, 0)
        if not available:
            raise AppError(
                "SELLABLE_UNAVAILABLE",
                status=status.HTTP_409_CONFLICT,
                message=f"“{page.title}” is no longer available.",
            )

        if currency is None:
            currency = row.currency
        elif row.currency != currency:
            # One cart, one currency. Summing two currencies would produce a number that
            # is not money — better to refuse than to invent a total (PQ-5).
            raise AppError(
                "MIXED_CURRENCY",
                status=status.HTTP_409_CONFLICT,
                message=(
                    "Those items are priced in different currencies and cannot be bought together."
                ),
            )

        subtotal_cents += unit_cents * line.quantity
        if row.sellable_kind == "physical_good":
            physical_items += line.quantity
        has_physical = has_physical or row.sellable_kind == "physical_good"
        priced.append(
            (
                line,
                page,
                row,
                unit_cents,
                counted_pairs,
                (price_only_key, price_only_pairs[0].value, price_delta_cents)
                if price_only_key is not None
                else None,
            )
        )
        claims.append(
            countable_for(
                page_id=page.id,
                title=page.title,
                quantity=line.quantity,
                row=row,
                variant=selected,
            )
        )

    # Shipping is asked for ONLY when something has to be shipped, and is required then
    # (AC-M3b.02). The condition is decided HERE, from the facets the server read — a
    # client-declared "this cart needs shipping" would be a validation the client can lie
    # about in either direction.
    if has_physical and payload.shipping is None:
        raise AppError(
            "SHIPPING_REQUIRED",
            status=status.HTTP_422_UNPROCESSABLE_ENTITY,
            message="A shipping address is needed for the physical items in your cart.",
        )
    shipping = payload.shipping if has_physical else None
    config_row = await _config_row(session)  # read ONCE: the gift offer, free-over and paid line
    gift_message = order_extras.resolve_gift(payload.gift, config_row, has_physical=has_physical)

    # The destination list. Refusing beats mirroring nowhere — the Signup route's
    # precedent, and the stronger case here: a shop that cannot record its customer is not
    # configured to sell yet (ECOM-FRESH-00 principle 1), and discovering that after taking
    # money is worse than a clear refusal before.
    config = (
        await session.execute(select(EmailConfig).where(EmailConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()
    # BOTH halves, because there is deliberately no default provider: picking one for a site
    # would mean guessing which third party its customer list lives in. A shop that has not
    # chosen cannot record its customer, and discovering that after taking money is worse
    # than a clear refusal before. Same rule the signup route applies, for the same reason.
    if config is None or not config.provider or not config.default_list_ref:
        raise AppError(
            "EMAIL_LIST_NOT_CONFIGURED",
            status=status.HTTP_409_CONFLICT,
            message="This shop is not finished setting up its customer list yet.",
        )

    # ecom22: the consent version the buyer's page rendered. MISSING means the buyer was shown
    # no consent words, so none is recorded (null): the order still goes through, and the
    # capture at settle adds this buyer to no list (Nathan, 2026-12-01). A version this SHOP
    # does not show is refused (400, BACKLOG-0574), never stored: an unknown one would mean
    # nothing, and another list's would record words the buyer's list does not keep.
    consent_version = payload.consent_version
    if consent_version is not None and consent_version not in consent_versions_accepted(
        config.provider
    ):
        raise AppError(
            "CONSENT_VERSION_UNKNOWN",
            status=status.HTTP_400_BAD_REQUEST,
            message="Please reload the page and try again.",
        )

    email = payload.email.strip()
    normalized = _normalize_email(email)

    # SHIPPING (ecom08). Per ORDER, from the shop's tier table and the count of physical items
    # the server just tallied — never a number the client sent. A shop with a physical good
    # in the cart and no tier that prices it refuses, for the same reason it refuses without
    # a customer list: it is not finished being set up, and finding that out after taking
    # money is worse than a clear refusal before.
    try:
        shipping_outcome = await resolve_shipping(
            session, tenant_id=_TENANT, physical_items=physical_items
        )
    except ShippingUnconfigured as exc:
        raise AppError(
            "SHIPPING_NOT_CONFIGURED",
            status=status.HTTP_409_CONFLICT,
            message="This shop is not finished setting up its shipping rates yet.",
        ) from exc
    shipping_cents = shipping_outcome.cents

    # THE COUPON (ecom08). Resolved on the server's subtotal, and refused by NAME when it
    # cannot apply — a buyer who typed a code and got full price with no message has been
    # misled (DOD-5). The discount is capped at the subtotal in `discount_for`, so a total
    # can never go negative, and shipping is waived only if the code says so.
    discount_cents = 0
    coupon_code: str | None = None
    shipping_waived = False
    if payload.coupon_code and payload.coupon_code.strip():
        try:
            applied = await resolve_coupon(
                session,
                tenant_id=_TENANT,
                code=payload.coupon_code,
                subtotal_cents=subtotal_cents,
                now=now,
            )
        except CouponInvalid as exc:
            raise AppError(
                "COUPON_INVALID",
                status=status.HTTP_409_CONFLICT,
                message=_COUPON_MESSAGES[exc.reason],
            ) from exc
        discount_cents = applied.discount_cents
        coupon_code = applied.code
        shipping_waived = applied.free_shipping

    # The discount, spread across the lines so tax can be taken on what the buyer actually
    # pays for each one (a t-shirt and a ticket answer to different rates).
    line_discounts = allocate_discount(
        [unit_cents * line.quantity for line, _page, _row, unit_cents, _pairs, _po in priced],
        discount_cents,
    )

    # THE FREE-OVER LINE (BACKLOG-0197, ADR-0091 §3 amended). Application order: subtotal →
    # discount → SHIPPABLE subtotal (the discounted value of the physical goods only) →
    # tier → waived if the shop's threshold is met OR the coupon says so → tax. The threshold
    # is judged AFTER the discount, on the goods that ship, so a code cannot carry a cart
    # over the line and a service cannot either. One waiver, one reason: the coupon is the
    # buyer's explicit act and wins the label when both apply — the coupon report counts
    # codes, not thresholds.
    shippable_cents = sum(
        unit_cents * line.quantity - off
        for (line, _page, row, unit_cents, _pairs, _po), off in zip(
            priced, line_discounts, strict=True
        )
        if row.sellable_kind == "physical_good"
    )
    shipping_waived_reason: Literal["threshold", "coupon"] | None = None
    if shipping_outcome.tier is None:
        # Nothing shipped (a services-only cart): a free-shipping code has nothing to waive,
        # and "Free" on a box that never existed would be a claim (Cesar's cold read).
        shipping_waived = False
    elif shipping_waived:
        shipping_waived_reason = "coupon"
    elif threshold_waives(config_row.free_over_cents if config_row else None, shippable_cents):
        shipping_waived = True
        shipping_waived_reason = "threshold"
    if shipping_waived:
        shipping_cents = 0

    # SALES TAX (ecom06). Computed HERE — on the server's re-priced basket, after shipping and
    # before anything is written — because the client already cannot name a price and must not
    # be able to name a tax. The destination comes from the address the server just validated,
    # never from a field the caller could set independently of it.
    #
    # The taxable base is built from the same `line_total` the subtotal was built from, so tax
    # cannot be taken on a number the buyer was never shown.
    try:
        tax = await resolve_tax(
            session,
            tenant_id=_TENANT,
            lines=[
                TaxableLine(
                    sellable_kind=row.sellable_kind,
                    line_total_cents=unit_cents * line.quantity - line_discount,
                    # An event answers to the state it is HELD in, which it carries itself —
                    # two tickets in one basket can be held in two states.
                    event_state=row.event_state,
                )
                for (line, _page, row, unit_cents, _pairs, _po), line_discount in zip(
                    priced, line_discounts, strict=True
                )
            ],
            shipping_cents=shipping_cents,
            ship_region=shipping.region if shipping else None,
        )
    except TaxUnconfigured as exc:
        # The shop charges tax and cannot price this cart — an event that names no state.
        # Same shape and reason as the customer-list refusal above: a shop that cannot price
        # what it is selling is not finished being set up, and finding that out AFTER taking
        # money is worse than a clear refusal before it. Raised before `reserve`, so a refused
        # checkout has taken no hold on anyone's stock.
        raise AppError(
            "TAX_NOT_CONFIGURED",
            status=status.HTTP_409_CONFLICT,
            message=(
                "This shop is not finished setting up its sales tax yet — one of these "
                "events has no state set."
            ),
        ) from exc

    total_cents = subtotal_cents - discount_cents + shipping_cents + tax.tax_cents

    # NO OVERSELL (M3c, ADR-0055). Taken here, inside this request's transaction and
    # immediately before its rows are written, so the count that was checked is the count the
    # write happens against. The pending row about to be created IS the hold.
    try:
        await reserve(session, claims, now=now)
    except Oversold as exc:
        raise AppError(
            "SELLABLE_JUST_TAKEN",
            status=status.HTTP_409_CONFLICT,
            message=(
                f"Someone took the last one while you were checking out — "
                f"“{exc.title}” is no longer available in that quantity."
            ),
        ) from exc

    transaction = EcomTransaction(
        tenant_id=_TENANT,
        # The consumer owns this reference (the epic's source-of-truth reconciliation):
        # for a guest checkout the address IS the reference, exactly as for a signup.
        contact_ref=email,
        buyer_email=email,
        normalized_email=normalized,
        currency=currency or "USD",
        subtotal_cents=subtotal_cents,
        shipping_cents=shipping_cents,
        tax_cents=tax.tax_cents,
        # HOW that tax was reached, frozen at the sale. Rate rows are editable; without this
        # a stored order would silently restate what it charged the next time someone fixed a
        # rate. NULL when nothing was computed — never `[]`, which would claim otherwise.
        tax_breakdown=tax.breakdown,
        # What the code and the tier did to THIS order, frozen at the sale (ecom08).
        discount_cents=discount_cents,
        coupon_code=coupon_code,
        shipping_waived=shipping_waived,
        shipping_waived_reason=shipping_waived_reason,
        shipping_breakdown=shipping_outcome.as_record(),
        amount_cents=total_cents,
        state="pending_payment",
        # The pending row IS the hold (ADR-0055): an abandoned checkout releases when this
        # passes, which is the release mechanism M3c states rather than assumes.
        expires_at=now + timedelta(minutes=_CHECKOUT_HOLD_MINUTES),
        ship_name=shipping.name if shipping else None,
        ship_line1=shipping.line1 if shipping else None,
        ship_line2=shipping.line2 if shipping else None,
        ship_city=shipping.city if shipping else None,
        ship_region=shipping.region if shipping else None,
        ship_postal_code=shipping.postal_code if shipping else None,
        ship_country=shipping.country if shipping else None,
        buyer_note=payload.note,  # BACKLOG-0324: already normalised by `BuyerNote`
        is_gift=gift_message is not None,  # BACKLOG-0325: `ship_*` above is the RECIPIENT's
        gift_message=gift_message,
        consent_version=consent_version,
    )
    session.add(transaction)
    await session.flush()  # assign the id the lines point at

    out_lines: list[CheckoutLineOut] = []
    for line, page, row, unit_cents, counted_pairs, price_only in priced:
        # The counted pairs go in `variant_1/2` — the columns the hold and the consumption
        # match on; the price-only choice in its own three (ECOM-VAR-01). The response
        # echoes every pair the buyer chose, price-only last, as the receipt will.
        variant = list(counted_pairs)
        if price_only is not None:
            variant.append(VariantPairIn(key=price_only[0], value=price_only[1]))
        first = counted_pairs[0] if len(counted_pairs) > 0 else None
        second = counted_pairs[1] if len(counted_pairs) > 1 else None
        line_total = unit_cents * line.quantity
        session.add(
            EcomTransactionLine(
                transaction_id=transaction.id,
                tenant_id=_TENANT,
                # A COPY, not a pointer: `page_id` carries no FK, and the title/slug/kind
                # are the values AS SOLD. Deleting the sellable later leaves this row
                # still able to say what was bought (AC-M3b.11).
                page_id=page.id,
                title=page.title,
                slug=page.slug,
                sellable_kind=row.sellable_kind,
                sku=row.sku,
                quantity=line.quantity,
                unit_price_cents=unit_cents,
                currency=row.currency,
                # Per-item shipping was retired by ecom08; the column stays for orders
                # sold under the old rule and is NULL for every order since.
                shipping_flat_cents_at_sale=None,
                variant_1_key=first.key if first else None,
                variant_1_value=first.value if first else None,
                variant_2_key=second.key if second else None,
                variant_2_value=second.value if second else None,
                option_key=price_only[0] if price_only else None,
                option_value=price_only[1] if price_only else None,
                option_delta_cents=price_only[2] if price_only else None,
            )
        )
        out_lines.append(
            CheckoutLineOut(
                page_id=page.id,
                title=page.title,
                slug=page.slug,
                sellable_kind=row.sellable_kind,
                quantity=line.quantity,
                unit_price_cents=unit_cents,
                unit_price_display=format_price(unit_cents, row.currency),
                line_total_cents=line_total,
                line_total_display=format_price(line_total, row.currency),
                variant=variant,
            )
        )

    # NO ESP CAPTURE HERE (BACKLOG-0337). This row is UNPAID: a buyer who walks away now is not
    # a customer, and capturing them sent the ESP's double-opt-in email for an order that never
    # existed. The capture runs in `_mark_paid`, on the request that settles the payment
    # (`esp_capture.py`). The EMAIL_LIST_NOT_CONFIGURED refusal above stays: it is a
    # configuration check before money moves, not a capture.

    # The recognition token — written ONLY when the visitor's consent state permits, which
    # the client relays as `remember_me` (CONSENT-01 owns the asking). The default is
    # False, so a client that never implements consent cannot accidentally opt anyone in,
    # and checkout completes identically either way (AC-M3b.06).
    #
    # THE ORDER IS BOUND TO THE TOKEN, NOT TO THE EMAIL (BACKLOG-0528). The email typed here is
    # proved by nothing, so the token reaches only orders stamped with its id; a device that types
    # someone else's address gets a token for its OWN order and nothing else (ADR-0057 §5).
    #
    # A device that already holds a live token ROTATES it: the new token takes over the rows the
    # old one held and the old row is deleted. The presenter could already read those rows, so the
    # carry reveals nothing; and a token planted in someone else's browser never collects that
    # person's later orders, because each consenting checkout issues one the planter does not hold.
    if payload.remember_me:
        held = await _live_recognition(session, request.cookies.get(_RECOGNITION_COOKIE), now)
        token = secrets.token_urlsafe(32)
        # A rotation replaces the credential, never extends it: the new token dies when the held
        # one would have, so a device is remembered 180 days from its first consenting checkout.
        expires_at = now + timedelta(days=_RECOGNITION_DAYS)
        if held is not None:
            # SQLite (the test backend) hands a stored timestamp back naive; Postgres, aware.
            held_until = held.expires_at
            if held_until.tzinfo is None:
                held_until = held_until.replace(tzinfo=UTC)
            expires_at = min(expires_at, held_until)
        recognition = EcomRecognition(
            id=uuid.uuid4(),
            token_hash=_hash_token(token),
            tenant_id=_TENANT,
            normalized_email=normalized,
            # A gift or a cart with no ship-to names no one; the device's earlier name stands.
            greeting_name=(
                order_extras.greeting_for(shipping, is_gift=transaction.is_gift)
                or (held.greeting_name if held else None)
            ),
            expires_at=expires_at,
        )
        session.add(recognition)
        # Flushed before anything points at it: the FK is checked per statement on Postgres.
        await session.flush()
        transaction.recognition_id = recognition.id
        if held is not None:
            await session.execute(
                update(EcomTransaction)
                .where(
                    EcomTransaction.tenant_id == _TENANT,
                    EcomTransaction.recognition_id == held.id,
                )
                .values(recognition_id=recognition.id)
            )
            # A statement, not `session.delete`: two checkouts racing on one device must not
            # turn the loser's zero-row delete into a stale-row error after its order exists.
            await session.execute(delete(EcomRecognition).where(EcomRecognition.id == held.id))
        response.set_cookie(
            _RECOGNITION_COOKIE,
            token,
            # The row's own remaining life, so no browser keeps the cookie past its expiry.
            max_age=int((expires_at - now).total_seconds()),
            # HttpOnly: the token is a bearer credential for a name and an address, so
            # script must never be able to read it — the same posture as the session
            # cookie. SameSite=Lax rather than Strict: recognition is a convenience on a
            # top-level navigation from anywhere (an email link, a search result), and
            # Strict would make a returning buyer look new exactly when they arrive.
            httponly=True,
            samesite="lax",
            # Secure follows core's own session-cookie setting (True in prod; local HTTP
            # dev sets it False so the browser will actually store it). Reusing that flag
            # rather than inventing a second rule means one place decides, and a hardened
            # deployment cannot harden the session cookie while leaving this one plain.
            secure=get_settings().SESSION_COOKIE_SECURE,
            path="/",
        )

    await session.commit()

    # SEC-05 — the order exists before any money moves, so it gets the first row. Without it
    # a `payment.*` row has no antecedent and the trail starts mid-story.
    #
    # AFTER the commit, never inside it. `record_event` fails soft by rolling the session
    # back (`core/audit.py`), so auditing before this commit would let a failed audit write
    # discard the transaction, its lines and the recognition token —
    # and this handler would still return 201 with a transaction id that does not exist. The
    # same ordering rule as `_mark_paid`, for the same reason.
    #
    # NO BUYER EMAIL IN `detail`: the row already identifies the transaction, and `audit_log`
    # is append-only and never purged, so a personal address here is a permanent record the
    # buyer cannot be removed from. The address lives on the transaction row, where it can.
    await _audit_payment(
        session,
        request,
        action="order.created",
        transaction_id=transaction.id,
        detail={
            "amount_cents": total_cents,
            # The tax, so the trail reconciles against the processor rather than against a
            # total nobody can decompose. Zero is recorded rather than omitted: "we charged no
            # tax on this order" is exactly the assertion an auditor wants to find in writing.
            "tax_cents": tax.tax_cents,
            "currency": transaction.currency,
            "line_count": len(out_lines),
            "state_to": "pending_payment",
        },
        commit=True,
    )

    # BACKLOG-0325 (Orly O-1): lapsed, never-paid gift checkouts forget the recipient. Event-driven.
    background.add_task(order_extras.purge_lapsed_gift_checkouts_job)

    # A FREE ORDER (Cesar's review, 2026-09-08): a code that takes the whole subtotal off, with
    # shipping waived and no tax, leaves nothing to charge — and Authorize.net declines a
    # $0.00 authorisation, so a pending row here would be a hold nothing could ever settle.
    # Settle it now through the SAME path a card settles through: stock, coupon use, audit,
    # receipt. The client sees `state: paid` and goes straight to done.
    if total_cents == 0:
        await _mark_paid(
            session,
            request,
            transaction,
            action="payment.free",
            provider_ref=None,
            background=background,
        )

    # BACKLOG-0314: with no sending key the receipt send refuses, so the paid ending must not
    # say a receipt was emailed. Nor when the shop has buyer receipts off (ECOM_BUYER_RECEIPT).
    receipt_emailed = orders.buyer_receipt_on(get_settings())
    return CheckoutOut(
        transaction_id=transaction.id,
        number=orders.order_number(transaction),
        state=transaction.state,
        currency=transaction.currency,
        subtotal_cents=subtotal_cents,
        subtotal_display=format_price(subtotal_cents, transaction.currency),
        shipping_cents=shipping_cents,
        shipping_display=format_price(shipping_cents, transaction.currency),
        tax_cents=tax.tax_cents,
        # A DISPLAY STRING ONLY WHEN THERE IS TAX TO DISPLAY. `None` is what tells the client
        # to render no tax row at all — as opposed to "$0.00", which reads as "no tax is due
        # here" and is a statement about a buyer's tax position that this shop has not earned
        # the right to make. The cents field stays a number so the total still adds up on
        # inspection; it is the LABELLED LINE that would be the lie.
        tax_display=(
            format_price(tax.tax_cents, transaction.currency) if tax.tax_cents > 0 else None
        ),
        discount_cents=discount_cents,
        # No "−$0.00" row: a discount line appears only when a code took something off.
        discount_display=(
            format_price(discount_cents, transaction.currency) if discount_cents > 0 else None
        ),
        coupon_code=coupon_code,
        shipping_waived=shipping_waived,
        shipping_waived_reason=shipping_waived_reason,
        total_cents=total_cents,
        total_display=format_price(total_cents, transaction.currency),
        lines=out_lines,
        paid_line=_paid_line_of(config_row) if receipt_emailed else PAID_LINE_NO_RECEIPT,
        receipt_emailed=receipt_emailed,
        is_gift=transaction.is_gift,
    )
