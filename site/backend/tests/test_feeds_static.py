"""FEEDS-03a — static feed source: binding, connector, honest status, envelope.

Evidence for the 03a acceptance criteria (ADR-0033 §1-2, §6):

  PB-1  static kind validates into StaticFeedBinding (feed_type/meta/records)
  PB-2  a legacy binding with no `kind` validates as rss — no migration
  PB-6  the binding forbids unknown fields (extra="forbid")
  PB-7  records over MAX_STATIC_ITEMS → rejected (422 at the API edge)
  HS-1  GET /data for a static binding → ok with records (≤ count); records
        round-trip inline in pages.feeds jsonb (no new table)
  HS-2  records=[] → empty
  HS-3  a static feed never yields stale/error (unreachable by construction);
        the fetch registry refuses to route a static binding through the cache
  HS-7  FeedData carries items:list[dict[str, object]] + fields (name+kind) + declared aggregate

No network is touched — a static feed fetches nothing. The declared-aggregate
honesty rule (PQ-5) is asserted directly: a summary of 4.8/27 survives an import
of fewer records; it is never recomputed from the subset.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from pydantic import ValidationError

import core.config
from core.integrations.registry import get_connector
from core.integrations.static import StaticConnector, fields_from_records
from models import SiteSettings
from schemas.feeds import (
    RssFeedBinding,
    StaticFeedBinding,
    validate_feed_binding,
)

# A canonical reviews binding (the Google-export shape): an envelope declaring an
# aggregate over ALL of the source's reviews, plus a few imported records.
# Named separately so the round-trip assertions can slice it — reaching back through
# `_REVIEWS_BINDING["records"]` yields `object`, which is not indexable.
_REVIEWS_RECORDS: list[dict[str, object]] = [
    {"author_name": "Ada", "rating": 5, "text": "Wonderful", "published_at": "2026-03-11"},
    {"author_name": "Bo", "rating": 4, "text": "Great", "image_url": "https://cdn.x/p.jpg"},
    {"author_name": "Cy", "rating": 5, "text": "Loved it"},
]

_REVIEWS_BINDING: dict[str, object] = {
    "name": "reviews",
    "kind": "static",
    "feed_type": "reviews",
    "count": 2,
    "meta": {
        "source": "google_places_api",
        "business_name": "Bionic Bloom",
        "rating_summary": {"average": 4.8, "total_count": 27},
    },
    "records": _REVIEWS_RECORDS,
}


# ---- Binding validation (PB-1, PB-2, PB-6, PB-7) --------------------------


def test_legacy_binding_without_kind_validates_as_rss() -> None:
    # PB-2 — a FEEDS-01 binding predates `kind`; the storage-read boundary defaults
    # it to rss so it validates untouched. No data migration.
    b = validate_feed_binding({"name": "news", "url": "https://ex.com/rss"})
    assert isinstance(b, RssFeedBinding)
    assert b.kind == "rss"


def test_static_binding_validates() -> None:
    # PB-1 — static kind routes to StaticFeedBinding with its typed envelope.
    b = validate_feed_binding(_REVIEWS_BINDING)
    assert isinstance(b, StaticFeedBinding)
    assert b.feed_type == "reviews"
    assert b.meta is not None and b.meta.source == "google_places_api"
    assert b.meta.rating_summary is not None and b.meta.rating_summary.total_count == 27
    assert len(b.records) == 3


def test_static_binding_forbids_unknown_fields() -> None:
    # PB-6 — extra="forbid": a typo'd key is a hard error, not silently kept.
    with pytest.raises(ValidationError):
        validate_feed_binding({"name": "r", "kind": "static", "bogus": 1})


def test_static_custom_defaults() -> None:
    # A custom static feed needs no envelope — feed_type defaults to 'custom'
    # (the catch-all display format; 'reviews' is the first-class opt-in).
    b = validate_feed_binding({"name": "notes", "kind": "static", "records": [{"a": "1"}]})
    assert isinstance(b, StaticFeedBinding)
    assert b.feed_type == "custom"
    assert b.meta is None


def test_static_events_feed_type(monkeypatch: pytest.MonkeyPatch) -> None:
    # FEEDS-05 — `events` is the second first-class display format. It stores exactly like
    # any static feed (open records inline); what the type buys is the RENDER: the events
    # card and schema.org Event instead of a generic NewsArticle.
    b = validate_feed_binding(
        {
            "name": "retreats",
            "kind": "static",
            "feed_type": "events",
            "records": [
                {
                    "title": "Single Day Retreat",
                    "start_date": "2026-08-22T12:00:00-0400",
                    "tickets_url": "https://events.example.com/x/tickets",
                }
            ],
        }
    )
    assert isinstance(b, StaticFeedBinding)
    assert b.feed_type == "events"

    # The other direction: the Literal is closed, so a display format we never built is a
    # hard error rather than a binding that renders as an unstyled surprise in production.
    with pytest.raises(ValidationError):
        validate_feed_binding({"name": "x", "kind": "static", "feed_type": "webinars"})


def test_events_record_keys_infer_render_kinds() -> None:
    # The `events` contract is a promise about keys, and the ESCAPING follows the inferred
    # kind — so this pins the inference the record contract depends on. `sales_end_at` is
    # named with the `_at` suffix precisely so it infers `date`; `sales_end` would not.
    kinds = {
        f.name: f.kind
        for f in fields_from_records(
            [
                {
                    "title": "t",
                    "start_date": "2026-08-22T12:00:00-0400",
                    "sales_end_at": "2026-08-22T22:00:00Z",
                    "image": "/api/media/x.png",
                    "tickets_url": "https://e.com/t",
                    "venue": "v",
                }
            ]
        )
    }
    assert kinds == {
        "title": "text",
        "start_date": "date",
        "sales_end_at": "date",
        "image": "image",
        "tickets_url": "url",
        "venue": "text",
    }
    # No key infers `html` — a typed static feed opens no raw-HTML path (§6).
    assert "html" not in kinds.values()


def test_records_over_cap_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    # PB-7 — the cap is a runtime setting; over-cap is a validation error (→ 422).
    monkeypatch.setattr(core.config, "get_settings", lambda: SimpleNamespace(MAX_STATIC_ITEMS=2))
    with pytest.raises(ValidationError):
        validate_feed_binding(
            {"name": "big", "kind": "static", "records": [{"a": 1}, {"a": 2}, {"a": 3}]}
        )


async def test_over_cap_static_feed_rejected_by_api_422(admin_client) -> None:
    # PB-7 at the edge — the create-page path validates feeds through the same
    # schema, so an over-cap static binding is a 422 before anything is stored.
    over = [{"author_name": "A", "rating": 5, "text": "t"} for _ in range(501)]  # cap is 500
    async with admin_client as c:
        r = await c.post(
            "/api/pages",
            json={
                "slug": "reviews-page",
                "title": "Reviews",
                "feeds": [{"name": "reviews", "kind": "static", "records": over}],
            },
        )
    assert r.status_code == 422


# ---- StaticConnector: records, field discovery, declared aggregate --------


def test_static_connector_records_and_fields() -> None:
    b = validate_feed_binding(_REVIEWS_BINDING)
    assert isinstance(b, StaticFeedBinding)
    conn = StaticConnector(b)
    assert conn.records() == b.records
    kinds = {f.name: f.kind for f in conn.fields()}
    # Fields are the union of record keys, in first-seen order, with inferred kinds.
    assert kinds["author_name"] == "text"
    assert kinds["published_at"] == "date"
    assert kinds["image_url"] == "image"


def test_reserved_record_keys_are_not_offered_to_the_author() -> None:
    # ADR-0084. A renderer-owned key rides in the record and must never reach the author's
    # token list. `image_media_id` is the reason the rule exists: `infer_field_kind` promotes
    # anything containing "image", so before this it was offered AS AN IMAGE FIELD — a bare
    # UUID in an `img src`, which is the broken <img> ADR-0083's own closing rule forbids.
    records: list[dict[str, object]] = [
        {
            "title": "Abigail Hagan MT-BC",
            "image_url": "https://cdn.example.com/a.jpg",
            "image_media_id": "3f7c1b52-0000-4000-8000-000000000001",
            "regions": "MA · NY",
            "regions_values": ["MA", "NY"],
            "services": "Initial Consultation",
            "services_values": ["Initial Consultation"],
            "tags_values": ["care"],
        }
    ]
    names = {f.name for f in fields_from_records(records)}
    assert names == {"title", "image_url", "regions", "services"}
    # The author's keys keep their kinds — hiding the renderer's keys must not disturb them.
    kinds = {f.name: f.kind for f in fields_from_records(records)}
    assert kinds["image_url"] == "image"
    assert kinds["regions"] == "text"


def test_static_fields_never_html_kind() -> None:
    # Escape-by-kind safety (§6): a static feed exposes no `html` field, so every
    # value is HTML-escaped at render — a <script> in review text renders inert.
    b = validate_feed_binding(_REVIEWS_BINDING)
    assert isinstance(b, StaticFeedBinding)
    assert all(f.kind != "html" for f in StaticConnector(b).fields())


def test_aggregate_is_declared_not_recomputed() -> None:
    # PQ-5 headline: the declared 4.8/27 survives even though only 3 records were
    # imported. Computing "5.0 from 3" would misreport — the connector never does.
    b = validate_feed_binding(_REVIEWS_BINDING)
    assert isinstance(b, StaticFeedBinding)
    agg = StaticConnector(b).aggregate()
    assert agg is not None and agg.average == 4.8 and agg.total_count == 27


# ---- BACKLOG-0153 — no declared summary: derived over the feed's OWN records ----------
#
# The admin CSV upload writes no envelope, so until this the page rendered its reviews with
# stars while the product card (which reads the same feed's aggregate) showed none. The
# derivation lives in ONE function both readers call; these pin its arithmetic and the two
# edges where deriving would itself be a lie. The test above is unchanged and is the guard
# that a declared summary is never replaced by a derived one.


def _csv_shaped(records: list[dict[str, object]]) -> StaticFeedBinding:
    b = validate_feed_binding({**_REVIEWS_BINDING, "meta": None, "records": records})
    assert isinstance(b, StaticFeedBinding)
    return b


def test_an_undeclared_reviews_feed_derives_its_aggregate_from_its_records() -> None:
    """AC-0153.1 — mean over the rated records, count = those records, two places, the
    same way `import_reviews.py` declares it for the pipeline path."""
    agg = StaticConnector(_csv_shaped(_REVIEWS_RECORDS)).aggregate()
    assert agg is not None
    assert agg.average == round((5 + 4 + 5) / 3, 2) == 4.67 and agg.total_count == 3


def test_derivation_skips_records_that_carry_no_usable_rating() -> None:
    """AC-0153.2 — missing, blank, non-numeric, out-of-bounds and boolean ratings are left
    out of BOTH the mean and the count, so one bad row cannot drag an average."""
    records: list[dict[str, object]] = [
        {"author_name": "Ada", "rating": 5, "text": "x"},
        {"author_name": "Bo", "rating": "3", "text": "x"},  # CSV cells arrive as text
        {"author_name": "Cy", "text": "no rating at all"},
        {"author_name": "Di", "rating": "", "text": "x"},
        {"author_name": "Ed", "rating": "five", "text": "x"},
        {"author_name": "Fi", "rating": 11, "text": "x"},
        {"author_name": "Gi", "rating": True, "text": "x"},
    ]
    agg = StaticConnector(_csv_shaped(records)).aggregate()
    assert agg is not None and agg.average == 4.0 and agg.total_count == 2


def test_no_rated_records_means_no_aggregate_not_a_zero() -> None:
    """AC-0153.3 — absent, never `{average: 0, total_count: 0}`: a card must show no stars,
    not zero stars, and a `0` aggregate in schema.org would be a claim about the product."""
    assert StaticConnector(_csv_shaped([])).aggregate() is None
    assert StaticConnector(_csv_shaped([{"author_name": "A", "text": "x"}])).aggregate() is None


def test_a_custom_static_feed_never_derives_an_aggregate() -> None:
    """A `rating` column in an open custom feed is data, not a review score."""
    b = validate_feed_binding(
        {
            "name": "specs",
            "kind": "static",
            "feed_type": "custom",
            "count": 2,
            "records": [{"rating": 5}],
        }
    )
    assert isinstance(b, StaticFeedBinding)
    assert StaticConnector(b).aggregate() is None


def test_static_binding_not_routed_through_fetch_cache() -> None:
    # HS-3 (guard) — a static binding must never reach the fetch/cache connector;
    # the registry refuses it loudly so a routing mistake fails fast, not silently.
    b = validate_feed_binding(_REVIEWS_BINDING)
    with pytest.raises(ValueError):
        get_connector(b)


# ---- Data endpoint: honest status, round-trip, envelope shape -------------


async def _seed_static_site_feeds(db_session, *bindings: dict[str, object]) -> None:
    """BIND-01 (2026-08-17): feeds are site-scoped (`site_settings.feeds`), not
    page-scoped — one registry, so (unlike the old per-page version of this helper)
    every binding passed here must have a DISTINCT `name`; two bindings sharing a
    name is no longer two independent pages' own copies, it's a real collision."""
    settings = SiteSettings(id=1, feeds=list(bindings))
    db_session.add(settings)
    await db_session.commit()


async def test_static_endpoint_ok_returns_records(anon_client, db_session) -> None:
    # HS-1 — ok with records; count truncates; records round-trip inline (03a.5);
    # HS-7 — items are open dicts, fields+aggregate present.
    await _seed_static_site_feeds(db_session, _REVIEWS_BINDING)
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "reviews"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert len(body["items"]) == 2  # truncated to binding.count
    # Round-trip: the items ARE the stored records (first `count`), byte-for-byte.
    assert body["items"] == _REVIEWS_RECORDS[:2]
    field_kinds = {f["name"]: f["kind"] for f in body["fields"]}
    assert field_kinds["author_name"] == "text" and field_kinds["published_at"] == "date"
    assert body["aggregate"] == {"average": 4.8, "total_count": 27}


async def test_static_endpoint_empty(anon_client, db_session) -> None:
    # HS-2 — no records → empty (honest). A declared aggregate still rides along:
    # the source claims 27 reviews even if zero were imported.
    empty_binding = {**_REVIEWS_BINDING, "records": []}
    await _seed_static_site_feeds(db_session, empty_binding)
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "reviews"})
    body = r.json()
    assert body["status"] == "empty"
    assert body["items"] == []
    assert body["aggregate"] == {"average": 4.8, "total_count": 27}


async def test_static_endpoint_status_only_ok_or_empty(anon_client, db_session) -> None:
    # HS-3 — a static feed fetches nothing, so stale/error are unreachable. Whatever
    # the records, the status is one of exactly {ok, empty}. Two DISTINCTLY NAMED
    # bindings in the same registry (site-level names must be unique — see the helper).
    cases: list[tuple[str, list[dict[str, object]], str]] = [
        ("reviews-ok", [{"a": "1"}], "ok"),
        ("reviews-empty", [], "empty"),
    ]
    bindings: list[dict[str, object]] = [
        {"name": name, "kind": "static", "records": records} for name, records, _expected in cases
    ]
    await _seed_static_site_feeds(
        db_session,
        *bindings,
    )
    async with anon_client as c:
        for name, _records, expected in cases:
            r = await c.get("/api/feeds/data", params={"name": name})
            assert r.json()["status"] == expected


async def test_static_refresh_is_noop_returns_current(admin_client, db_session) -> None:
    # A static feed has no cache to invalidate; refresh honestly returns current.
    await _seed_static_site_feeds(db_session, _REVIEWS_BINDING)
    async with admin_client as c:
        r = await c.post("/api/feeds/refresh", params={"name": "reviews"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["items"] == _REVIEWS_RECORDS[:2]
