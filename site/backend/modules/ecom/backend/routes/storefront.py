"""The priced storefront list (ecom09).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings

from ..commerce import format_price
from ..feeds import _format_event_short, reviews_rating_by_page
from ..models import (
    EcomSellableVariant,
    SellableExt,
)
from ..schemas import (
    SellableList,
    SellableListItem,
    sellable_read_from_row,
    stored_instant,
)
from ._common import _SESSION_DEP
from .sellables import _option_values_by_page

router = APIRouter()

# ── The priced storefront list (ecom09) ──────────────────────────────────────────────────

# ── The priced storefront list (ecom09) ──────────────────────────────────────────────────


@router.get("/sellables", response_model=SellableList)
async def list_sellables(session: AsyncSession = _SESSION_DEP) -> SellableList:
    """Every PUBLISHED sellable's price, in one read, keyed by slug for the storefront cards.

    Published-only and unconditionally so: this is the public index's data and a draft's
    price is not public. Derived through the same `sellable_read_from_row` the page uses,
    so the number on the card and the number on the page come from one derivation.
    """
    now = datetime.now(UTC)
    # Columns, not whole `Page` rows: a page carries html/js/scss text and a blocks jsonb that
    # this list never reads, and this runs on every storefront render.
    rows = (
        await session.execute(
            select(Page.id, Page.slug, SellableExt)
            .join(SellableExt, SellableExt.page_id == Page.id)
            .where(Page.status == "published")
        )
    ).all()
    page_ids = [page_id for page_id, _slug, _row in rows]
    variants_by_page: dict[uuid.UUID, list[EcomSellableVariant]] = {}
    if page_ids:
        for variant in (
            (
                await session.execute(
                    select(EcomSellableVariant)
                    .where(EcomSellableVariant.page_id.in_(page_ids))
                    .order_by(EcomSellableVariant.position)
                )
            )
            .scalars()
            .all()
        ):
            variants_by_page.setdefault(variant.page_id, []).append(variant)
    option_values_by_page = await _option_values_by_page(session, page_ids)
    ratings = await reviews_rating_by_page(session, page_ids)
    zone = (await session.execute(select(SiteSettings.site_timezone).limit(1))).scalar()
    items: list[SellableListItem] = []
    for page_id, slug, row in rows:
        read = sellable_read_from_row(
            row,
            now=now,
            variants=variants_by_page.get(page_id, []),
            option_values=option_values_by_page.get(page_id, []),
        )
        rating = ratings.get(page_id)
        # "From" the lowest PURCHASABLE price (ECOM-VAR-01): the offers, which include a
        # price-only adjustment; the rows alone would say "from $42" for a shop that only
        # ever sells "$42 + engraving".
        prices = sorted({o.price_cents for o in read.offers}) or [read.price_cents]
        # BACKLOG-0557 (SH1): an event's card says when, in the site's zone.
        instant = stored_instant(row.starts_at) if read.sellable_kind == "event" else None
        when = _format_event_short(instant, zone) if instant is not None else None
        items.append(
            SellableListItem(
                slug=slug,
                page_id=page_id,
                sellable_kind=read.sellable_kind,
                price_cents=prices[0],
                price_display=format_price(prices[0], read.currency),
                from_price=len(prices) > 1,
                availability=read.availability.schema_org,
                # The page's own words for a not-in-stock state ("Out of stock", "This event
                # has passed", "Unavailable") — never a card-side guess (PQ-5).
                availability_display=(
                    read.availability.display if read.availability.schema_org != "InStock" else None
                ),
                # "Choose options" whenever there is a choice to make — a price-only set
                # with no counted rows is still a choice (ECOM-VAR-01).
                has_variants=len(read.option_sets) > 0,
                max_qty=(
                    row.inventory_units
                    if read.sellable_kind == "physical_good"
                    else row.capacity
                    if read.sellable_kind == "event"
                    else None
                ),
                rating_average=rating[0] if rating else None,
                rating_count=rating[1] if rating else None,
                starts_at=instant.isoformat() if instant is not None else None,
                starts_at_display=when[0] if when else None,
                starts_at_unzoned=(True if when and when[1] else None),
            )
        )
    return SellableList(items=items)
