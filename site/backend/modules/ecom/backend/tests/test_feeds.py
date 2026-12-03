"""Ecom module feed sources (ECOM-FRESH-M10, ADR-0033 §5) — the four providers.

Runs in a vendored `--module ecom` instance. The module declares `products`, `services`,
`events` and `tagged` in module.json and registers an in-process provider per ref; the
connector calls each with `(limit, scope)` and self-opens a session, so the DB logic lives in
the session-taking `sellable_feed_records`, tested here directly against the test DB. The seam
itself (binding → dispatch → honest status) is the core suite's `test_feeds_module.py`; the
manifest codegen is `scaffold/tests/module-install.test.js`.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations.module_feeds import get_module_feed_provider
from models import Page, Tag, page_tags
from modules.ecom.backend.feeds import (
    EVENTS_FEED_REF,
    MODULE_KEY,
    PRODUCTS_FEED_REF,
    SERVICES_FEED_REF,
    TAGGED_FEED_REF,
    _format_event_short,
    _format_event_start,
    reviews_rating_by_page,
    sellable_feed_records,
    sellable_feed_scopes,
)
from modules.ecom.backend.models import EcomSellableVariant, SellableExt

_NOW = datetime(2026, 9, 8, 12, 0, tzinfo=UTC)


async def _shop(db_session: AsyncSession) -> Page:
    pillar = Page(slug="shop", title="Shop", status="published")
    db_session.add(pillar)
    await db_session.flush()
    return pillar


async def _sellable(
    db_session: AsyncSession,
    parent: Page,
    slug: str,
    *,
    kind: str = "physical_good",
    status: str = "published",
    sort_order: int = 0,
    price_cents: int = 2400,
    inventory_units: int | None = 5,
    capacity: int | None = None,
    starts_at: datetime | None = None,
    bookable: str | None = None,
    hero_media_id: str | None = None,
    meta_description: str | None = None,
) -> Page:
    page = Page(
        slug=slug,
        title=slug.replace("-", " ").title(),
        status=status,
        parent_id=parent.id,
        sort_order=sort_order,
        hero_media_id=hero_media_id,
        meta_description=meta_description,
    )
    db_session.add(page)
    await db_session.flush()
    fields: dict[str, object] = {"sellable_kind": kind, "price_cents": price_cents}
    if kind == "physical_good":
        fields["inventory_units"] = inventory_units
    elif kind == "event":
        fields["capacity"] = capacity if capacity is not None else 10
        fields["starts_at"] = starts_at or (_NOW + timedelta(days=7))
    else:
        fields["bookable"] = bookable or "offered"
    db_session.add(SellableExt(page_id=page.id, **fields))
    await db_session.commit()
    return page


async def _tag(db_session: AsyncSession, slug: str, *pages: Page) -> Tag:
    tag = Tag(slug=slug, name=slug.title())
    db_session.add(tag)
    await db_session.flush()
    for page in pages:
        await db_session.execute(insert(page_tags).values(page_id=page.id, tag_id=tag.id))
    await db_session.commit()
    return tag


# --- discovery + registration (AC-M10.01) -------------------------------------


def test_every_declared_feed_has_a_registered_provider() -> None:
    # The four refs this package declares (the constants ARE the declaration the provider
    # registrations are keyed by) each have a provider. Deliberately NOT read from the
    # process-wide generated manifest: the blog suite swaps that manifest through the test
    # seam (`set_module_feed_sources_for_test`) and the swap outlives its test, so a check
    # that read it was order-dependent when the module suites ran together (found on the
    # 0.9.53 release gate, 2026-09-09 — PQ-7). That module.json and the manifest agree is
    # the scaffold suite's proof; this test's claim is narrower: every ref we declare, we serve.
    for ref in (PRODUCTS_FEED_REF, SERVICES_FEED_REF, EVENTS_FEED_REF, TAGGED_FEED_REF):
        assert get_module_feed_provider(MODULE_KEY, ref) is not None, ref


# --- the records (AC-M10.02) --------------------------------------------------


async def test_product_records_carry_the_well_known_and_commerce_keys(
    db_session: AsyncSession,
) -> None:
    shop = await _shop(db_session)
    media = str(uuid.uuid4())
    await _sellable(
        db_session, shop, "rockstar-woman", hero_media_id=media, meta_description="A bold blend."
    )
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    assert len(records) == 1
    rec = records[0]
    assert rec["title"] == "Rockstar Woman"
    assert rec["link"] == "/shop/rockstar-woman"
    assert rec["description"] == "A bold blend."
    assert rec["slug"] == "rockstar-woman"
    assert rec["sellable_kind"] == "physical_good"
    assert rec["price_cents"] == 2400
    assert rec["price_display"] == "$24.00"
    assert rec["from_price"] is False
    assert rec["availability"] == "InStock"
    assert "availability_display" not in rec
    assert rec["has_variants"] is False
    assert rec["max_qty"] == 5
    assert rec["cta_label"] == "Add to cart"
    assert rec["image_media_id"] == media
    assert rec["image_url"] == f"/api/media/{media}"
    assert uuid.UUID(str(rec["sellable_id"]))
    assert "published_at" in rec


async def test_draft_sellables_never_appear(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "live-one")
    await _sellable(db_session, shop, "secret-one", status="draft")
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    assert [r["slug"] for r in records] == ["live-one"]


async def test_each_facet_feed_carries_only_its_own_kind(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "a-good")
    await _sellable(db_session, shop, "a-service", kind="service")
    await _sellable(db_session, shop, "an-event", kind="event")
    products = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    services = await sellable_feed_records(db_session, SERVICES_FEED_REF, 10, now=_NOW)
    events = await sellable_feed_records(db_session, EVENTS_FEED_REF, 10, now=_NOW)
    assert [r["slug"] for r in products] == ["a-good"]
    assert [r["slug"] for r in services] == ["a-service"]
    assert [r["slug"] for r in events] == ["an-event"]
    # A service has no quantity ceiling; an event's is its capacity and it carries its moment.
    assert "max_qty" not in services[0]
    assert events[0]["max_qty"] == 10
    assert str(events[0]["starts_at"]).startswith("2026-09-15")
    # No site timezone in the test DB → UTC label, flagged unzoned (the page's own honest
    # failure, PQ-5), in the page's exact wording.
    assert events[0]["starts_at_display"] == "Tuesday, September 15, 2026 at 12:00 PM"
    assert events[0]["starts_at_unzoned"] is True


async def test_order_follows_the_pages_sort_order_then_creation(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "third", sort_order=2)
    await _sellable(db_session, shop, "first", sort_order=0)
    await _sellable(db_session, shop, "second", sort_order=1)
    await _sellable(db_session, shop, "fourth", sort_order=2)  # ties break oldest-first
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    assert [r["slug"] for r in records] == ["first", "second", "third", "fourth"]


async def test_limit_caps_the_window_in_the_query(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    for i in range(4):
        await _sellable(db_session, shop, f"item-{i}", sort_order=i)
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 2, now=_NOW)
    assert [r["slug"] for r in records] == ["item-0", "item-1"]


async def test_link_reads_the_real_pillar_slug(db_session: AsyncSession) -> None:
    pillar = Page(slug="store", title="Store", status="published")
    db_session.add(pillar)
    await db_session.flush()
    await _sellable(db_session, pillar, "thing")
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    assert records[0]["link"] == "/store/thing"


# --- sold out, variants, events (AC-M10.05's data half) -----------------------


async def test_sold_out_stays_in_the_feed_marked_and_without_a_cta(
    db_session: AsyncSession,
) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "gone", inventory_units=0)
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    assert len(records) == 1
    rec = records[0]
    assert rec["availability"] == "OutOfStock"
    assert rec["availability_display"] == "Out of stock"
    assert "cta_label" not in rec
    assert rec["max_qty"] == 0


async def test_a_past_event_is_marked_passed(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "last-week", kind="event", starts_at=_NOW - timedelta(days=7))
    records = await sellable_feed_records(db_session, EVENTS_FEED_REF, 10, now=_NOW)
    assert records[0]["availability"] == "OutOfStock"
    assert records[0]["availability_display"] == "This event has passed"
    assert "cta_label" not in records[0]


async def test_a_variant_sellable_says_choose_options_and_prices_from_the_lowest(
    db_session: AsyncSession,
) -> None:
    shop = await _shop(db_session)
    page = await _sellable(db_session, shop, "tee", price_cents=3000)
    for position, (size, cents) in enumerate([("S", 3000), ("XL", 3400)]):
        db_session.add(
            EcomSellableVariant(
                page_id=page.id,
                tenant_id="default",
                position=position,
                option_1_key="size",
                option_1_value=size,
                price_cents=cents,
                count_available=3,
            )
        )
    await db_session.commit()
    records = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    rec = records[0]
    assert rec["has_variants"] is True
    assert rec["from_price"] is True
    assert rec["price_cents"] == 3000
    assert rec["price_display"] == "$30.00"
    assert rec["cta_label"] == "Choose options"


# --- the tag scope (AC-M10.04) ------------------------------------------------


async def test_tag_scope_narrows_a_facet_feed(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    a = await _sellable(db_session, shop, "in-post")
    await _sellable(db_session, shop, "not-in-post")
    await _tag(db_session, "post-one", a)
    records = await sellable_feed_records(
        db_session, PRODUCTS_FEED_REF, 10, "tag:post-one", now=_NOW
    )
    assert [r["slug"] for r in records] == ["in-post"]


async def test_tagged_feed_mixes_kinds_only_by_tag(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    good = await _sellable(db_session, shop, "the-blend", sort_order=1)
    event = await _sellable(db_session, shop, "the-tasting", kind="event", sort_order=0)
    await _sellable(db_session, shop, "unrelated")
    await _tag(db_session, "tasting-night", good, event)
    records = await sellable_feed_records(
        db_session, TAGGED_FEED_REF, 10, "tag:tasting-night", now=_NOW
    )
    assert [r["slug"] for r in records] == ["the-tasting", "the-blend"]
    assert {r["sellable_kind"] for r in records} == {"event", "physical_good"}


async def test_tagged_without_a_scope_is_honest_empty(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "anything")
    assert await sellable_feed_records(db_session, TAGGED_FEED_REF, 10, None, now=_NOW) == []
    assert await sellable_feed_records(db_session, TAGGED_FEED_REF, 10, "", now=_NOW) == []


async def test_unknown_tag_or_facet_never_errors(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "anything")
    assert (
        await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, "tag:nope", now=_NOW) == []
    )
    # An unknown FACET degrades to "no narrowing" on a facet feed (a stale binding must not
    # throw) — and to empty on `tagged`, which has nothing to show without a tag.
    unscoped = await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, "region:FL", now=_NOW)
    assert [r["slug"] for r in unscoped] == ["anything"]
    assert await sellable_feed_records(db_session, TAGGED_FEED_REF, 10, "region:FL", now=_NOW) == []


async def test_unknown_feed_ref_is_empty(db_session: AsyncSession) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "anything")
    assert await sellable_feed_records(db_session, "reviews", 10, now=_NOW) == []


async def test_scopes_list_only_tags_a_published_sellable_carries(
    db_session: AsyncSession,
) -> None:
    shop = await _shop(db_session)
    live = await _sellable(db_session, shop, "live")
    draft = await _sellable(db_session, shop, "draft", status="draft")
    plain = Page(slug="about", title="About", status="published")
    db_session.add(plain)
    await db_session.flush()
    await _tag(db_session, "zeta", live)
    await _tag(db_session, "alpha", live, draft)
    await _tag(db_session, "draft-only", draft)
    await _tag(db_session, "page-only", plain)
    scopes = await sellable_feed_scopes(db_session)
    assert [(s.value, s.label, s.group) for s in scopes] == [
        ("tag:alpha", "Alpha", "Tag"),
        ("tag:zeta", "Zeta", "Tag"),
    ]


# --- the event date label (the page's wording, in the site's zone) -------------


def test_event_start_label_matches_the_page_in_the_site_zone() -> None:
    instant = datetime(2026, 9, 15, 23, 5, tzinfo=UTC)
    assert _format_event_start(instant, "America/New_York") == (
        "Tuesday, September 15, 2026 at 7:05 PM",
        False,
    )
    # Midnight and noon read 12, never 0; minutes keep their leading zero.
    assert _format_event_start(datetime(2026, 1, 1, 5, 0, tzinfo=UTC), "America/New_York")[0] == (
        "Thursday, January 1, 2026 at 12:00 AM"
    )
    # No zone, blank zone, unknown zone: UTC and flagged — never a throw, never a wrong hour.
    for zone in (None, "", "Mars/Olympus"):
        assert _format_event_start(instant, zone) == (
            "Tuesday, September 15, 2026 at 11:05 PM",
            True,
        )


async def _reviews_feed(db_session: AsyncSession, name: str, average: float, count: int) -> None:
    """Register a static reviews feed on the site, as import_reviews.py does (BIND-01)."""
    from sqlalchemy import select as _select

    from models import SiteSettings

    settings = (await db_session.execute(_select(SiteSettings))).scalars().first()
    if settings is None:
        settings = SiteSettings()
        db_session.add(settings)
    settings.feeds = [
        *(settings.feeds or []),
        {
            "name": name,
            "kind": "static",
            "feed_type": "reviews",
            "count": 3,
            "meta": {
                "source": "first_party",
                "rating_summary": {"average": average, "total_count": count},
            },
            "records": [],
        },
    ]
    await db_session.flush()


async def test_rating_comes_from_the_reviews_feed_the_page_places(db_session: AsyncSession) -> None:
    """A card's stars are the rating of the reviews feed the sellable's OWN page places — the
    media block on the page is the link, not a column (John, 2026-09-14). A page that places
    none gets no rating at all: both keys absent, never 0."""
    shop = await _shop(db_session)
    rated = await _sellable(db_session, shop, "woman")
    unrated = await _sellable(db_session, shop, "man")
    await _reviews_feed(db_session, "reviews-woman", 4.8, 18)
    rated.blocks = [
        {"type": "section", "headline": "About", "body": []},
        {"type": "media", "feed_name": "reviews-woman", "count": 3, "placement": "inline"},
    ]
    await db_session.commit()

    by_page = await reviews_rating_by_page(db_session, [rated.id, unrated.id])
    assert by_page == {rated.id: (4.8, 18)}

    recs = {
        r["slug"]: r
        for r in await sellable_feed_records(db_session, PRODUCTS_FEED_REF, 10, now=_NOW)
    }
    assert recs["woman"]["rating_average"] == 4.8 and recs["woman"]["rating_count"] == 18
    assert "rating_average" not in recs["man"] and "rating_count" not in recs["man"]


async def test_a_reviews_feed_with_no_reviews_yields_no_rating(db_session: AsyncSession) -> None:
    """`total_count: 0` is an empty feed, not a zero-star product — no rating is carried."""
    shop = await _shop(db_session)
    page = await _sellable(db_session, shop, "new-thing")
    await _reviews_feed(db_session, "reviews-new-thing", 0.0, 0)
    page.blocks = [
        {"type": "media", "feed_name": "reviews-new-thing", "count": 3, "placement": "inline"}
    ]
    await db_session.commit()
    assert await reviews_rating_by_page(db_session, [page.id]) == {}


async def test_a_csv_imported_feed_shows_the_same_stars_on_the_card_as_on_the_page(
    db_session: AsyncSession,
) -> None:
    """BACKLOG-0153 AC-.5 at the card: a reviews feed with NO declared summary — what the
    admin CSV upload produces — yields the rating derived over its records, through the same
    core function the page's schema.org emitter uses. A feed with a declared summary keeps it
    (the test above); one with neither meta nor rated records yields nothing."""
    from sqlalchemy import select as _select

    from core.integrations.static import derive_rating_summary
    from models import SiteSettings

    shop = await _shop(db_session)
    page = await _sellable(db_session, shop, "csv-thing")
    unrated = await _sellable(db_session, shop, "unrated-thing")
    records = [
        {"author_name": "Ada", "rating": 5, "text": "Wonderful", "published_at": "2026-03-11"},
        {"author_name": "Bo", "rating": 4, "text": "Great", "published_at": "2026-03-12"},
    ]
    settings = (await db_session.execute(_select(SiteSettings))).scalars().first()
    if settings is None:
        settings = SiteSettings()
        db_session.add(settings)
    settings.feeds = [
        *(settings.feeds or []),
        {
            "name": "reviews-csv",
            "kind": "static",
            "feed_type": "reviews",
            "count": 3,
            "meta": None,
            "records": records,
        },
        {"name": "reviews-empty", "kind": "static", "feed_type": "reviews", "count": 3},
    ]
    page.blocks = [{"type": "media", "feed_name": "reviews-csv", "count": 3, "placement": "inline"}]
    unrated.blocks = [
        {"type": "media", "feed_name": "reviews-empty", "count": 3, "placement": "inline"}
    ]
    await db_session.commit()

    derived = derive_rating_summary(records)
    assert derived is not None
    # The rated feed derives; the feed with neither meta nor records yields NO entry — the
    # card shows no stars, never zero stars.
    assert await reviews_rating_by_page(db_session, [page.id, unrated.id]) == {page.id: (4.5, 2)}
    assert (derived.average, derived.total_count) == (4.5, 2)  # the page's emitter, same number


async def test_the_page_read_carries_the_cards_rating_and_null_when_there_is_none(
    db_session: AsyncSession, anon_client: AsyncClient
) -> None:
    """ECOM-PDP-01 AC-PDP.04 — `GET /sellables/{id}` reports the SAME rating the card reads
    for the same page (one derivation, `reviews_rating_by_page`), and null/null — never
    0/0 — for a page that places no rated reviews. The product page's stars come from here;
    the card's from the feed; they cannot disagree because they are one function."""
    shop = await _shop(db_session)
    rated = await _sellable(db_session, shop, "rated-thing")
    unrated = await _sellable(db_session, shop, "unrated-thing")
    await _reviews_feed(db_session, "reviews-rated", 4.5, 12)
    rated.blocks = [
        {"type": "media", "feed_name": "reviews-rated", "count": 3, "placement": "inline"}
    ]
    await db_session.commit()

    by_page = await reviews_rating_by_page(db_session, [rated.id, unrated.id])
    assert by_page == {rated.id: (4.5, 12)}

    r = await anon_client.get(f"/api/modules/ecom/sellables/{rated.id}")
    assert r.status_code == 200, r.text
    assert (r.json()["rating_average"], r.json()["rating_count"]) == (4.5, 12)

    u = await anon_client.get(f"/api/modules/ecom/sellables/{unrated.id}")
    assert u.status_code == 200, u.text
    assert u.json()["rating_average"] is None and u.json()["rating_count"] is None


# --- BACKLOG-0557 (SH1): an event's card says when -----------------------------------------


def test_the_short_event_line_is_day_date_and_time_in_the_sites_zone() -> None:
    instant = datetime(2026, 12, 5, 0, 30, tzinfo=UTC)  # 7:30 PM on Dec 4 in Traverse City
    assert _format_event_short(instant, "America/New_York") == ("Fri Dec 4 · 7:30 PM", False)
    # No zone or an unknown one: UTC, flagged, never a wrong local hour passed off as right.
    assert _format_event_short(instant, None) == ("Sat Dec 5 · 12:30 AM", True)
    assert _format_event_short(instant, "Not/AZone") == ("Sat Dec 5 · 12:30 AM", True)
    line = _format_event_short(instant, None)[0]
    assert "—" not in line and "-" not in line


async def test_the_storefront_list_gives_an_event_its_line_and_leaves_goods_unchanged(
    db_session: AsyncSession, anon_client: AsyncClient
) -> None:
    shop = await _shop(db_session)
    await _sellable(db_session, shop, "a-good")
    await _sellable(
        db_session,
        shop,
        "a-night",
        kind="event",
        starts_at=datetime(2026, 12, 5, 0, 30, tzinfo=UTC),
    )
    async with anon_client as anon:
        res = await anon.get("/api/modules/ecom/sellables")
    assert res.status_code == 200, res.text
    by_slug = {i["slug"]: i for i in res.json()["items"]}
    # No zone in the test DB: the UTC line, flagged.
    assert by_slug["a-night"]["starts_at_display"] == "Sat Dec 5 · 12:30 AM"
    assert by_slug["a-night"]["starts_at_unzoned"] is True
    assert by_slug["a-night"]["starts_at"].startswith("2026-12-05")
    for key in ("starts_at", "starts_at_display", "starts_at_unzoned"):
        assert key not in by_slug["a-good"], key
