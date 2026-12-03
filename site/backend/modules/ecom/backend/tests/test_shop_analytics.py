"""BACKLOG-0283c — Shop analytics: visits (server log), time and the first two steps (browser),
submitted and paid (orders). One fixed shop, every figure worked by hand below."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from models.analytics_event import AnalyticsEvent
from models.audit_log import AuditLog
from models.traffic import TrafficCursor, TrafficHourly
from modules.ecom.backend.analytics import shop_analytics
from modules.ecom.backend.models import EcomTransaction, EcomTransactionLine, SellableExt

NOW = datetime(2026, 9, 10, 12, 30, tzinfo=UTC)  # 7d = Sep 4 .. Sep 10, by day


def _at(day: int, hour: int = 12, month: int = 9) -> datetime:
    return datetime(2026, month, day, hour, 0, tzinfo=UTC)


async def _shop(s: AsyncSession) -> dict[str, Page]:
    pillar = Page(
        slug="shop", title="Shop", status="published", page_mode="module", module_key="ecom"
    )
    s.add(pillar)
    await s.flush()
    pages = {"shop": pillar}
    for i, (slug, status) in enumerate(
        [("hemp-balm", "published"), ("calm-tea", "published"), ("draft-oil", "draft")]
    ):
        page = Page(
            slug=slug,
            title=slug.replace("-", " ").title(),
            status=status,
            parent_id=pillar.id,
            sort_order=i,
        )
        s.add(page)
        await s.flush()
        s.add(
            SellableExt(
                page_id=page.id, sellable_kind="service", price_cents=1500, bookable="offered"
            )
        )
        pages[slug] = page
    await s.flush()
    return pages


def _visit(path: str, hour: datetime, n: int, class_id: str = "people_pages") -> TrafficHourly:
    return TrafficHourly(
        hour=hour,
        class_id=class_id,
        family="",
        path_key=path,
        host="shop.example",
        status=200,
        count=n,
    )


def _order(state: str, created: datetime, expires: datetime | None = None) -> EcomTransaction:
    return EcomTransaction(
        id=uuid.uuid4(),
        tenant_id="default",
        contact_ref="b@example.com",
        buyer_email="b@example.com",
        normalized_email="b@example.com",
        currency="USD",
        subtotal_cents=1500,
        amount_cents=1500,
        state=state,
        created_at=created,
        expires_at=expires or created + timedelta(minutes=30),
    )


def _line(t: EcomTransaction, page: Page, qty: int) -> EcomTransactionLine:
    return EcomTransactionLine(
        id=uuid.uuid4(),
        transaction_id=t.id,
        tenant_id="default",
        page_id=page.id,
        title=page.title,
        slug=page.slug,
        sellable_kind="service",
        quantity=qty,
        unit_price_cents=1500,
        currency="USD",
    )


async def _seed(s: AsyncSession) -> None:
    pages = await _shop(s)
    s.add(TrafficCursor(id=1, first_line_at=_at(1, 0), finalized_through=_at(10, 12)))
    s.add_all(
        [
            _visit("/shop", _at(5, 10), 5),
            _visit("/shop", _at(5, 10), 9, class_id="scanners"),  # not a person: not counted
            _visit("/shop/hemp-balm", _at(5, 11), 3),
            _visit("/shop/hemp-balm", _at(9, 8), 2),
            _visit("/shop/calm-tea", _at(6, 9), 1),
            _visit("/about", _at(6, 9), 7),  # not a shop page
            _visit("/shop", _at(30, 9, month=8), 4),  # the previous period
        ]
    )

    def ev(kind: str, path: str, meta: dict[str, object] | None, ts: datetime) -> AnalyticsEvent:
        return AnalyticsEvent(event_type=kind, path=path, session_id="s", meta=meta, ts=ts)

    s.add_all(
        [
            ev("page_leave", "/shop", {"seconds": 10}, _at(5)),
            ev("page_leave", "/shop", {"seconds": 30}, _at(6)),
            ev("page_leave", "/shop/hemp-balm", {"seconds": 5}, _at(5)),
            ev("page_leave", "/shop/hemp-balm", {"seconds": 15}, _at(6)),
            ev("page_leave", "/shop/hemp-balm", {"seconds": 60}, _at(7)),
            ev("page_leave", "/shop/hemp-balm", {"seconds": 900}, _at(1)),  # before the window
            ev("page_leave", "/about", {"seconds": 400}, _at(6)),  # not a shop page (review C-2)
            ev("pageview", "/shop", None, _at(5)),
            ev("ecom.cart_add", "/shop/hemp-balm", {"slug": "hemp-balm"}, _at(5)),
            ev("ecom.cart_add", "/shop/hemp-balm", {"slug": "hemp-balm"}, _at(6)),
            ev("ecom.cart_add", "/shop/calm-tea", {"slug": "calm-tea"}, _at(6)),
            ev("ecom.checkout_start", "/shop/hemp-balm", None, _at(5)),
            ev("ecom.checkout_start", "/shop/calm-tea", None, _at(6)),
        ]
    )

    paid = _order("paid", _at(5))
    shipped = _order("fulfilled", _at(6))
    declined = _order("pending_payment", _at(7))
    left = _order("pending_payment", _at(8))
    still_open = _order("pending_payment", NOW - timedelta(minutes=5))
    before = _order("paid", _at(1))  # outside the window
    s.add_all([paid, shipped, declined, left, still_open, before])
    await s.flush()
    s.add_all(
        [
            _line(paid, pages["hemp-balm"], 2),
            _line(shipped, pages["calm-tea"], 1),
            _line(declined, pages["hemp-balm"], 1),
            _line(before, pages["hemp-balm"], 7),
        ]
    )
    s.add(
        AuditLog(action="payment.declined", target_type="transaction", target_id=str(declined.id))
    )
    await s.commit()


async def test_every_figure_by_hand(db_session: AsyncSession) -> None:
    await _seed(db_session)
    r = await shop_analytics(db_session, "7d", NOW)

    # Visits: people only, shop paths only, by day, the landing and the product pages apart.
    assert r.bucket == "day" and r.log_available
    assert [p.count for p in r.landing.points] == [0, 5, 0, 0, 0, 0, 0]
    assert (r.landing.total, r.landing.previous_total) == (5, 4)
    assert [p.count for p in r.products_total.points] == [0, 3, 1, 0, 0, 2, 0]
    assert r.products_total.total == 6

    # Time on page: the median of the leaves that arrived in the window, with their count.
    assert (r.landing_median_seconds, r.landing_leaves) == (20, 2)
    assert (r.products_median_seconds, r.products_leaves) == (15, 3)

    # The funnel: two browser steps, two order steps, each saying which.
    assert [(f.step, f.source, f.count) for f in r.funnel] == [
        ("cart_add", "browser", 3),
        ("checkout_start", "browser", 2),
        ("submitted", "orders", 5),
        ("paid", "orders", 2),
    ]
    assert r.paid_of_submitted_pct == 40.0
    assert r.not_paid.model_dump() == {"total": 3, "declined": 1, "left": 1, "open": 1}

    # Products: published only, ranked by visits, each with its own figures.
    assert [
        (p.slug, p.visits, p.median_seconds, p.leaves, p.adds, p.units_sold) for p in r.products
    ] == [
        ("hemp-balm", 5, 15, 3, 2, 2),
        ("calm-tea", 1, None, 0, 1, 1),
    ]


async def test_without_a_server_log_visits_are_null_not_zero(db_session: AsyncSession) -> None:
    await _shop(db_session)
    await db_session.commit()
    r = await shop_analytics(db_session, "today", NOW)
    assert r.bucket == "hour" and not r.log_available
    assert all(p.count is None for p in r.landing.points)
    assert len(r.landing.points) == 24
    assert [f.count for f in r.funnel] == [0, 0, 0, 0]
    assert r.paid_of_submitted_pct is None


async def test_the_read_is_editor_only_and_never_cached(
    anon_client: httpx.AsyncClient, editor_client: httpx.AsyncClient
) -> None:
    async with anon_client as client:
        anon = await client.get("/api/modules/ecom/analytics?period=7d")
    assert anon.status_code == 401
    async with editor_client as client:
        ok = await client.get("/api/modules/ecom/analytics?period=30d")
        bad = await client.get("/api/modules/ecom/analytics?period=1y")
    assert ok.status_code == 200, ok.text
    assert ok.headers["cache-control"] == "no-store"
    assert ok.json()["bucket"] == "day" and len(ok.json()["landing"]["points"]) == 30
    assert bad.status_code == 422
