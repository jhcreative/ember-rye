"""Ecom module feed sources (ECOM-FRESH-M10, ADR-0033 §5) — products in posts.

The ecom module DECLARES four feeds in its module.json and registers the in-process PROVIDER
for each here, exactly as `providers/backend/feeds.py` and `blog/backend/feeds.py` do:

  - `products`  — published physical goods
  - `services`  — published services
  - `events`    — published events
  - `tagged`    — every kind, narrowed to ONE core tag (empty until a tag is chosen)

One feed per facet is John's ruling (2026-09-08): a post about a tasting wants the tasting and
a post about a blend wants the blend, and the two never mix by accident. They mix only on
purpose, through `tagged` + a `tag:<slug>` scope — the only scope vocabulary this module
offers. `kind:` is not a scope; it is the feed.

ORDER is the page's `sort_order` — the drag order the Pages table already gives the children
of the shop pillar — so "manual, in sequence, like pages" costs no new column and no new UI.
Ties (every freshly created page is 0) break on `created_at`, oldest first, so the order is
stable across reads until the merchant drags.

Records are open field-maps with the well-known feed keys (title / link / description /
image_media_id / published_at) plus the commerce keys the feed card needs to be a product
card and to add to the cart without a second read: price, availability, kind, the sellable
id, and whether it has variants (a variant sellable cannot be added blind — its card links
to the page instead, PQ-5). Price and availability are derived through the SAME
`sellable_read_from_row` the page and the shop index use (ADR-0058 §5 rule 8), so the number
in a post can never disagree with the number on the page.

Draft safety: `Page.status == "published"` is in the QUERY, unconditionally — a draft's price
is not public, and the feed is public. The connector calls the provider in-process (no fetch,
no SSRF) and the records are escaped at render like every other feed.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from core.db import async_session_factory
from core.integrations.module_feeds import (
    ModuleFeedProvider,
    register_module_feed_provider,
    register_module_feed_scopes,
)
from core.integrations.static import derive_rating_summary
from models import Page, SiteSettings, Tag, page_tags
from routers.pages import load_site_galleries, resolve_card_image
from schemas.feeds import ModuleFeedScope

from .commerce import format_price
from .models import EcomOptionValue, EcomSellableVariant, SellableExt
from .schemas import sellable_read_from_row, stored_instant

MODULE_KEY = "ecom"

PRODUCTS_FEED_REF = "products"
SERVICES_FEED_REF = "services"
EVENTS_FEED_REF = "events"
TAGGED_FEED_REF = "tagged"

# feed_ref → the ONE sellable_kind it carries. `tagged` is absent on purpose: it carries every
# kind and is narrowed by tag alone.
_KIND_BY_REF: dict[str, str] = {
    PRODUCTS_FEED_REF: "physical_good",
    SERVICES_FEED_REF: "service",
    EVENTS_FEED_REF: "event",
}

# The only scope facet this module understands. Core validated the `facet:value` SHAPE; the
# value is a core tag slug.
_TAG_FACET = "tag"

__all__ = [
    "EVENTS_FEED_REF",
    "PRODUCTS_FEED_REF",
    "SERVICES_FEED_REF",
    "TAGGED_FEED_REF",
    "reviews_rating_by_page",
    "sellable_feed_records",
    "sellable_feed_scopes",
]


def _parse_tag_scope(scope: str | None) -> str | None:
    """`"tag:rockstar-woman"` → `"rockstar-woman"`. None, blank, or an unknown facet → None.

    Same posture as providers' `_parse_scope`: an unknown facet degrades to "no narrowing"
    rather than raising, because a stored binding can outlive the vocabulary. What it must
    never do is silently apply a DIFFERENT narrowing.
    """
    if not scope:
        return None
    facet, _, value = scope.partition(":")
    if facet != _TAG_FACET or not value:
        return None
    return value


def _format_event_start(instant: datetime, zone: str | None) -> tuple[str, bool]:
    """`"Tuesday, September 15, 2026 at 7:00 PM"` in the site's zone — the sellable page's
    own wording (`event-time.ts`, `formatEventStart`: en-US, long weekday/month, numeric
    hour, 2-digit minute), ported so a card in a post and the page say the same date.

    Returns `(label, unzoned)`. No zone, or an unknown one, falls back to UTC with
    `unzoned=True` — the honest failure the frontend makes too (PQ-5): the time still shows,
    and the card can say the zone is unknown rather than present a wrong local hour.
    """
    tz = None
    if zone and zone.strip():
        try:
            tz = ZoneInfo(zone.strip())
        except (ZoneInfoNotFoundError, ValueError):
            tz = None
    local = instant.astimezone(tz or UTC)
    hour12 = local.hour % 12 or 12
    meridiem = "AM" if local.hour < 12 else "PM"
    label = f"{local:%A, %B} {local.day}, {local.year} at {hour12}:{local.minute:02d} {meridiem}"
    return label, tz is None


def _format_event_short(instant: datetime, zone: str | None) -> tuple[str, bool]:
    """`"Fri Dec 4 · 7:30 PM"` in the site's zone — the storefront card's line under an event's
    name (BACKLOG-0557, SH1: Jony's sign-off walk, 2026-12-02). Same zone rules and honest UTC
    fallback as `_format_event_start`; the year is left off because a card lists what is coming.
    The middle dot is a separator, not a dash (PQ-34)."""
    tz = None
    if zone and zone.strip():
        try:
            tz = ZoneInfo(zone.strip())
        except (ZoneInfoNotFoundError, ValueError):
            tz = None
    local = instant.astimezone(tz or UTC)
    hour12 = local.hour % 12 or 12
    meridiem = "AM" if local.hour < 12 else "PM"
    return f"{local:%a %b} {local.day} · {hour12}:{local.minute:02d} {meridiem}", tz is None


async def reviews_rating_by_page(
    session: AsyncSession, page_ids: list[uuid.UUID]
) -> dict[uuid.UUID, tuple[float, int]]:
    """`page_id → (average, count)` for every page that PLACES a reviews feed (John, 2026-09-14:
    stars and a count on every product card, matching the review primitive).

    The link between a sellable and its reviews is not a column — it is the `media` block on the
    sellable's own page bound to a static feed of `feed_type == "reviews"` (BIND-01: feeds are
    site bindings, a page places one). So the rating a card shows is, by construction, the
    rating of the reviews the page shows — one truth, nothing to keep in sync (PQ-5). A page
    that places no reviews feed gets no entry, and the card shows no stars: an honest absence,
    never "0 reviews".

    The summary is the feed's declared `meta.rating_summary` when it has one (the pipeline
    and google_json paths write it) and otherwise — the admin CSV upload writes none — the
    one `core.integrations.static.derive_rating_summary` computes over the feed's records,
    which is also what the page's schema.org emitter uses (BACKLOG-0153). One arithmetic,
    two readers, no divergence.

    Cost: the storefront index deliberately never reads whole `Page` rows (html/js/scss text).
    This reads ONE column, `blocks`, for the published sellables only — a handful of rows per
    render — and picks the media blocks' feed names in Python. A Postgres-only jsonpath
    extraction was tried first and dropped: the backend gate's oracle is SQLite (local-gate.md
    §"the oracle is weaker than the product"), and a rating path the gate cannot execute is a
    rating path the gate cannot protect. One dialect-agnostic query, one code path.
    """
    if not page_ids:
        return {}
    feeds = (await session.execute(select(SiteSettings.feeds).limit(1))).scalar() or []
    summary: dict[str, tuple[float, int]] = {}
    for f in feeds:
        # The registry column is opaque jsonb; a non-dict entry must not 500 the storefront
        # (the same guard `routers/integrations._binding_or_404` applies to the same column).
        if not isinstance(f, dict):
            continue
        if f.get("kind") != "static" or f.get("feed_type") != "reviews":
            continue
        meta = f.get("meta")
        rs = meta.get("rating_summary") if isinstance(meta, dict) else None
        if isinstance(rs, dict):
            try:
                avg, count = float(rs["average"]), int(rs["total_count"])
            except (KeyError, TypeError, ValueError):
                continue
        else:
            # BACKLOG-0153 — no declared summary (the admin CSV upload writes none): the same
            # derivation the schema.org emitter uses, over the records this feed holds now.
            records = f.get("records")
            derived = derive_rating_summary(
                [r for r in records if isinstance(r, dict)] if isinstance(records, list) else []
            )
            if derived is None:
                continue
            avg, count = derived.average, derived.total_count
        if count > 0:
            summary[str(f.get("name"))] = (avg, count)
    if not summary:
        return {}
    rows = (
        await session.execute(select(Page.id, Page.blocks).where(Page.id.in_(page_ids)))
    ).all()
    out: dict[uuid.UUID, tuple[float, int]] = {}
    for page_id, blocks in rows:
        for block in blocks or []:
            if isinstance(block, dict) and block.get("type") == "media":
                name = block.get("feed_name")
                if isinstance(name, str) and name in summary:
                    out[page_id] = summary[name]
                    break
    return out


def _record_for(
    page: Page,
    parent_slug: str | None,
    row: SellableExt,
    variants: list[EcomSellableVariant],
    *,
    now: datetime,
    zone: str | None,
    rating: tuple[float, int] | None = None,
    option_values: list[EcomOptionValue] | None = None,
    site_galleries: Sequence[dict[str, object]] = (),
) -> dict[str, object]:
    read = sellable_read_from_row(
        row, now=now, variants=variants, option_values=option_values or []
    )
    # The lowest PURCHASABLE price, with `from_price` saying so — the shop index's rule, kept
    # identical here so a card in a post and a card in the shop say the same thing (PQ-4).
    # Offers, not rows: a price-only adjustment is part of the price (ECOM-VAR-01).
    prices = sorted({o.price_cents for o in read.offers}) or [read.price_cents]
    from_price = len(prices) > 1
    price_cents = prices[0]
    price_display = format_price(price_cents, read.currency)
    availability = read.availability.schema_org
    in_stock = availability == "InStock"
    has_variants = len(read.option_sets) > 0

    # A sellable is a child of the shop pillar, so its public route is `/{pillar}/{slug}`.
    # The PARENT's slug is read, not assumed: the pillar's slug is configuration, and a
    # feed that hardcoded "shop" would 404 on the day a site renames it.
    link = f"/{parent_slug}/{page.slug}" if parent_slug else f"/{page.slug}"

    rec: dict[str, object] = {
        "title": page.title,
        "link": link,
        # meta_description is the page's own one-sentence description; None → honest "".
        "description": page.meta_description or "",
        "slug": page.slug,
        # Renderer-owned keys (ADR-0084's category — the author never sees them). Together
        # they are exactly what the sellable page's buy wrapper carries, so the feed card's
        # Add-to-cart control can hand `cart-enhance.ts` the same line shape (PQ-4).
        "sellable_id": str(page.id),
        "sellable_kind": read.sellable_kind,
        "price_cents": price_cents,
        "price_display": price_display,
        "from_price": from_price,
        "availability": availability,
        "has_variants": has_variants,
    }
    if rating is not None:
        rec["rating_average"], rec["rating_count"] = rating
    # The page's own sentence for a not-in-stock state ("Out of stock", "This event has
    # passed"); absent when healthy — the key's absence is what keeps the card quiet.
    if not in_stock and read.availability.display:
        rec["availability_display"] = read.availability.display
    # The quantity ceiling the cart enforces (M3a): inventory for goods, capacity for events,
    # none for a service. Absent rather than null so a template `{{^max_qty}}` works.
    max_qty: int | None = None
    if read.sellable_kind == "physical_good":
        max_qty = row.inventory_units
    elif read.sellable_kind == "event":
        max_qty = row.capacity
    if max_qty is not None:
        rec["max_qty"] = max_qty
    # An event's calendar moment — the card shows the date; the substrate's `starts_at` is
    # the only time-aware field on any facet (ADR-0058 §5).
    # Through the module's own normaliser: the SQLite oracle hands back a NAIVE datetime and
    # Postgres an aware one; treating the naive one as local time would move the event by the
    # machine's offset (caught by the test suite, 2026-09-08).
    instant = stored_instant(row.starts_at) if read.sellable_kind == "event" else None
    if instant is not None:
        rec["starts_at"] = instant.isoformat()
        label, unzoned = _format_event_start(instant, zone)
        rec["starts_at_display"] = label
        if unzoned:
            rec["starts_at_unzoned"] = True
    # The CTA's words, decided HERE because only the module knows the verb — and only when
    # there is something the words can do (providers' rule: no dead CTA, PQ-5). A variant
    # sellable cannot be added from a card without choosing, so its action is the page.
    if in_stock:
        rec["cta_label"] = "Choose options" if has_variants else "Add to cart"
    published_at = page.published_at or page.created_at
    if published_at is not None:
        rec["published_at"] = published_at.isoformat()
    # The page's EFFECTIVE card cover — the same resolution the pillar card grid uses
    # (thumbnail → hero → first gallery → first image block), UUID-guarded inside it.
    media_id, _fx, _fy = resolve_card_image(page, site_galleries)
    if media_id:
        rec["image_url"] = f"/api/media/{media_id}"
        rec["image_media_id"] = media_id
    return rec


async def sellable_feed_records(
    session: AsyncSession,
    feed_ref: str,
    limit: int,
    scope: str | None = None,
    *,
    now: datetime | None = None,
) -> list[dict[str, object]]:
    """Published sellables for `feed_ref`, in page `sort_order`, as feed records.

    Session-taking so it is unit-testable against the test DB; the registered providers
    below wrap it with a self-opened read session. Filtering is in the QUERY — kind, status
    and tag — not after the fact, so a "3 products tagged X" block never shows two because
    the first three rows happened to be something else (providers' rule).

    `tagged` with no tag scope returns `[]`: an honest empty, not the whole catalogue. Its
    label tells the author to choose a tag; a core save-time rule for one module's one feed
    is not worth the seam.
    """
    kind = _KIND_BY_REF.get(feed_ref)
    tag_slug = _parse_tag_scope(scope)
    if feed_ref == TAGGED_FEED_REF and tag_slug is None:
        return []
    if kind is None and feed_ref != TAGGED_FEED_REF:
        return []

    parent = aliased(Page)
    stmt = (
        select(Page, parent.slug, SellableExt)
        .join(SellableExt, SellableExt.page_id == Page.id)
        .outerjoin(parent, parent.id == Page.parent_id)
        .where(Page.status == "published")
    )
    if kind is not None:
        stmt = stmt.where(SellableExt.sellable_kind == kind)
    if tag_slug is not None:
        stmt = stmt.where(
            Page.id.in_(
                select(page_tags.c.page_id)
                .join(Tag, Tag.id == page_tags.c.tag_id)
                .where(Tag.slug == tag_slug)
            )
        )
    rows = (
        await session.execute(
            stmt.order_by(Page.sort_order.asc(), Page.created_at.asc()).limit(limit)
        )
    ).all()
    if not rows:
        return []

    # One grouped variant read for the whole window — the shop index's shape, no N+1.
    page_ids: list[uuid.UUID] = [page.id for page, _parent_slug, _row in rows]
    variants_by_page: dict[uuid.UUID, list[EcomSellableVariant]] = {}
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
    option_values_by_page: dict[uuid.UUID, list[EcomOptionValue]] = {}
    for ov in (
        (
            await session.execute(
                select(EcomOptionValue)
                .where(EcomOptionValue.page_id.in_(page_ids))
                .order_by(EcomOptionValue.position)
            )
        )
        .scalars()
        .all()
    ):
        option_values_by_page.setdefault(ov.page_id, []).append(ov)

    # The site's zone, read once per feed — an event's card shows its date in the site's
    # clock, exactly as the sellable page does (M2e).
    zone = (await session.execute(select(SiteSettings.site_timezone).limit(1))).scalar()
    at = now if now is not None else datetime.now(UTC)
    ratings = await reviews_rating_by_page(session, [page.id for page, _p, _r in rows])
    site_galleries = await load_site_galleries(session)
    return [
        _record_for(
            page,
            parent_slug,
            row,
            variants_by_page.get(page.id, []),
            now=at,
            zone=zone,
            rating=ratings.get(page.id),
            option_values=option_values_by_page.get(page.id, []),
            site_galleries=site_galleries,
        )
        for page, parent_slug, row in rows
    ]


async def sellable_feed_scopes(session: AsyncSession) -> list[ModuleFeedScope]:
    """The tags carried by at least one PUBLISHED sellable — the second selector's options.

    In use, not merely defined (providers' rule): a tag no published sellable carries would
    be an option that always yields an empty block. Published-only for the same reason the
    records are — a draft must not reveal itself through the scope list.
    """
    rows = (
        await session.execute(
            select(Tag.slug, Tag.name)
            .join(page_tags, page_tags.c.tag_id == Tag.id)
            .join(Page, Page.id == page_tags.c.page_id)
            .join(SellableExt, SellableExt.page_id == Page.id)
            .where(Page.status == "published")
            .group_by(Tag.slug, Tag.name)
            .order_by(Tag.name)
        )
    ).all()
    return [
        ModuleFeedScope(value=f"{_TAG_FACET}:{slug}", label=name, group="Tag")
        for slug, name in rows
    ]


def _provider_for(feed_ref: str) -> ModuleFeedProvider:
    async def _provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
        async with async_session_factory() as session:
            return await sellable_feed_records(session, feed_ref, limit, scope)

    return _provider


async def _scopes_provider() -> list[ModuleFeedScope]:
    async with async_session_factory() as session:
        return await sellable_feed_scopes(session)


# Boot-time registration (side-effect of importing the vendored ecom backend — `router.py`
# imports this module). Idempotent by (module_key, feed_ref). Every feed offers the same
# one narrowing — by tag — so the scope provider is registered for all four.
for _ref in (PRODUCTS_FEED_REF, SERVICES_FEED_REF, EVENTS_FEED_REF, TAGGED_FEED_REF):
    register_module_feed_provider(MODULE_KEY, _ref, _provider_for(_ref))
    register_module_feed_scopes(MODULE_KEY, _ref, _scopes_provider)
