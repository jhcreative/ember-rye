"""BACKLOG-0323 — the order history: server-side filters, the SKU as sold, the honest receipt
state, the shipping CSV and the hardened `_cell` both CSVs share.

Vendored-instance context, like every module test. The module's new files are imported INSIDE
the tests that need them, so a missing implementation fails that test, not the whole file.

The time-zone tests write `created_at` in UTC on purpose: SQLite drops the offset on write, so a
non-UTC aware datetime would be stored as its wall time and the test would prove the backend, not
the product. Postgres (tools/postgres-suite) runs the same file.
"""

from __future__ import annotations

import csv
import io
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings
from modules.ecom.backend import orders, router
from modules.ecom.backend.models import (
    EcomConfig,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from modules.email.backend.models import EmailConfig
from tests.conftest import make_role_client

ORDERS = "/api/modules/ecom/orders"
SHIPPING_CSV = f"{ORDERS}/shipping.csv"
BOOKS_CSV = f"{ORDERS}.csv"

SHIPPING_HEADER = (
    "Order ID,Order Date,Name,Address Line 1,Address Line 2,City,State,Zip,Country,Email,"
    "Items,Item Count,SKUs,Order Total,Gift"
)  # BACKLOG-0325 appends Gift (Yes or empty) and never the card
BOOKS_HEADER = [
    "order", "state", "placed_at", "buyer_email", "line_title", "line_variant", "quantity",
    "unit_price", "line_total", "currency", "order_subtotal", "order_discount", "coupon_code",
    "order_shipping", "order_tax", "order_total", "ship_name", "ship_line1", "ship_line2",
    "ship_city", "ship_region", "ship_postal_code", "ship_country", "fulfilled_at",
    "tracking_note", "refunded_at", "refund_note",
]  # fmt: skip

TEA = ("Calm Tea", 2, 1600, "CT-S", ("Size", "Small"))
MUG = ("Mug", 1, 1600, "MUG-01", None)
ANN = {
    "ship_name": "Ann Lee",
    "ship_line1": "12 Elm St",
    "ship_line2": "Apt 4",
    "ship_city": "Dayton",
    "ship_region": "OH",
    "ship_postal_code": "45402",
    "ship_country": "United States",
}


def _at(day: str, hm: str = "12:00") -> datetime:
    return datetime.fromisoformat(f"{day}T{hm}:00+00:00")


async def _order(
    db: AsyncSession,
    *,
    at: datetime,
    state: str = "paid",
    email: str = "buyer@example.com",
    ship: Mapping[str, str | None] | None = None,
    lines: tuple[tuple[str, int, int, str | None, tuple[str, str] | None], ...] = (TEA, MUG),
    order_id: uuid.UUID | None = None,
    tracking_note: str | None = None,
) -> EcomTransaction:
    subtotal = sum(qty * cents for _t, qty, cents, _s, _v in lines)
    row = EcomTransaction(
        id=order_id or uuid.uuid4(),
        tenant_id="default",
        contact_ref=email,
        buyer_email=email,
        normalized_email=email,
        currency="USD",
        subtotal_cents=subtotal,
        amount_cents=subtotal,
        state=state,
        expires_at=at + timedelta(minutes=30),
        created_at=at,
        updated_at=at,
        tracking_note=tracking_note,
        **(ship or {}),
    )
    db.add(row)
    await db.flush()
    for i, (title, qty, cents, sku, variant) in enumerate(lines):
        db.add(
            EcomTransactionLine(
                transaction_id=row.id,
                tenant_id="default",
                page_id=uuid.uuid4(),
                title=title,
                slug=title.lower().replace(" ", "-"),
                sellable_kind="physical_good" if ship else "service",
                quantity=qty,
                unit_price_cents=cents,
                currency="USD",
                sku=sku,
                variant_1_key=variant[0] if variant else None,
                variant_1_value=variant[1] if variant else None,
                created_at=at + timedelta(seconds=i),
            )
        )
    await db.commit()
    return row


async def _site_zone(db: AsyncSession, zone: str | None) -> None:
    row = (await db.execute(select(SiteSettings).limit(1))).scalar_one_or_none()
    if row is None:
        row = SiteSettings(id=1)
        db.add(row)
    row.site_timezone = zone
    await db.commit()


def _ids(res_json: dict[str, Any]) -> list[str]:
    return [o["id"] for o in res_json["items"]]


def _rows(body: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(body.lstrip("﻿"))))


# --- AC-2: the SKU as sold ------------------------------------------------------------------


async def test_checkout_copies_the_sku_as_sold_and_a_later_edit_leaves_it(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    pages = []
    for sku in ("CT-S", None):
        page = Page(slug=f"sell-{uuid.uuid4().hex[:8]}", title=f"Tea {sku}", status="published")
        db_session.add(page)
        await db_session.flush()
        db_session.add(
            SellableExt(
                page_id=page.id,
                sellable_kind="physical_good",
                price_cents=1600,
                currency="USD",
                inventory_units=10,
                sku=sku,
            )
        )
        pages.append(page)
    await db_session.commit()
    res = await anon_client.post(
        "/api/modules/ecom/checkout",
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(p.id), "quantity": 1} for p in pages],
            "shipping": {
                "name": "Ann Lee",
                "line1": "12 Elm St",
                "city": "Dayton",
                "region": "OH",
                "postal_code": "45402",
                "country": "US",
            },
        },
    )
    assert res.status_code == 201, res.text
    ext = await db_session.get(SellableExt, pages[0].id)
    assert ext is not None
    ext.sku = "CT-S-RENAMED"
    await db_session.commit()
    lines = (await db_session.execute(select(EcomTransactionLine))).scalars().all()
    by_page = {line.page_id: line.sku for line in lines}
    assert by_page == {pages[0].id: "CT-S", pages[1].id: None}


# --- AC-4 / AC-5: q --------------------------------------------------------------------------


async def test_q_matches_number_prefix_email_name_city_and_zip_only(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    ann = await _order(
        db_session,
        at=_at("2026-09-20"),
        email="Ann.Buyer@Example.com",
        ship=ANN,
        order_id=uuid.UUID("5e442b70-0000-4000-8000-000000000001"),
        tracking_note="USPS 9400 dayton-lookalike-not-searched",
    )
    other = await _order(
        db_session,
        at=_at("2026-09-21"),
        email="zed@example.com",
        ship={**ANN, "ship_name": "Bo Kim", "ship_city": "Akron", "ship_postal_code": "44308"},
        order_id=uuid.UUID("77aa0000-0000-4000-8000-000000000002"),
    )
    for q in ("5e44", "5E442B70", "ann.buyer@", "EXAMPLE.COM", "lee", "DAYTON", "4540"):
        res = await editor_client.get(ORDERS, params={"q": q})
        assert res.status_code == 200, (q, res.text)
        expect = {str(ann.id), str(other.id)} if q == "EXAMPLE.COM" else {str(ann.id)}
        assert set(_ids(res.json())) == expect, q
    # Matches nothing else: a line title, a tracking note, a state, the hex past the number.
    for q in ("Calm Tea", "USPS", "paid", "Elm St", "5e442b7000"):
        res = await editor_client.get(ORDERS, params={"q": q})
        assert res.json()["total"] == 0, q
    # `total` counts the filtered set, not the page.
    both = await editor_client.get(ORDERS, params={"q": "example.com", "page_size": 1})
    assert both.json()["total"] == 2 and len(both.json()["items"]) == 1


async def test_q_is_literal_capped_and_blank_is_no_filter(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    pct = await _order(db_session, at=_at("2026-09-20"), ship={**ANN, "ship_name": "100% Ann"})
    under = await _order(db_session, at=_at("2026-09-21"), ship={**ANN, "ship_name": "Ann_Lee"})
    await _order(db_session, at=_at("2026-09-22"), ship=ANN)
    assert _ids((await editor_client.get(ORDERS, params={"q": "%"})).json()) == [str(pct.id)]
    assert _ids((await editor_client.get(ORDERS, params={"q": "_"})).json()) == [str(under.id)]
    assert (await editor_client.get(ORDERS, params={"q": "x" * 101})).status_code == 422
    assert (await editor_client.get(ORDERS, params={"q": "x" * 100})).status_code == 200
    assert (await editor_client.get(ORDERS, params={"q": "   "})).json()["total"] == 3


# --- AC-6: the shop's day ----------------------------------------------------------------------


async def test_dates_are_inclusive_days_in_the_shops_zone(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, None)
    # 23:30 and 00:10 in New York, written as the UTC instants they are.
    late = await _order(db_session, at=_at("2026-10-01", "03:30"))
    next_day = await _order(db_session, at=_at("2026-10-01", "04:10"))
    ny = {"tz": "America/New_York"}
    res = await editor_client.get(ORDERS, params={**ny, "placed_to": "2026-09-30"})
    assert res.status_code == 200, res.text
    assert _ids(res.json()) == [str(late.id)]
    assert res.json()["shop_timezone"] == "America/New_York"
    res = await editor_client.get(ORDERS, params={**ny, "placed_from": "2026-10-01"})
    assert _ids(res.json()) == [str(next_day.id)]
    both = await editor_client.get(
        ORDERS, params={**ny, "placed_from": "2026-09-30", "placed_to": "2026-10-01"}
    )
    assert both.json()["total"] == 2
    # No tz and no site zone: UTC, where both are on Oct 1.
    utc = await editor_client.get(ORDERS, params={"placed_from": "2026-10-01"})
    assert utc.json()["total"] == 2 and utc.json()["shop_timezone"] == "UTC"
    # The site's zone wins over the browser's: in Los Angeles both are still Sep 30.
    await _site_zone(db_session, "America/Los_Angeles")
    la = await editor_client.get(ORDERS, params={**ny, "placed_to": "2026-09-30"})
    assert la.json()["total"] == 2 and la.json()["shop_timezone"] == "America/Los_Angeles"


async def test_a_backwards_range_is_a_422(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    # An unknown `tz` is no longer refused (S4 review #4): test_v102_s4_fixes.py holds that.
    await _site_zone(db_session, None)
    backwards = await editor_client.get(
        ORDERS, params={"placed_from": "2026-10-02", "placed_to": "2026-10-01"}
    )
    assert backwards.status_code == 422
    assert backwards.json()["error"]["code"] == "ORDER_FILTER_INVALID"


# --- AC-7 / AC-8: sort per view, and the deep link ---------------------------------------------


async def test_to_ship_is_oldest_first_and_every_other_view_newest_first(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    tie = _at("2026-09-25")
    a = await _order(db_session, at=tie, order_id=uuid.UUID(int=0xA << 124))
    b = await _order(db_session, at=tie, order_id=uuid.UUID(int=0xB << 124))
    old = await _order(db_session, at=_at("2026-09-01"))
    new = await _order(db_session, at=_at("2026-09-28"))
    shipped_old = await _order(db_session, at=_at("2026-09-02"), state="fulfilled")
    shipped_new = await _order(db_session, at=_at("2026-09-27"), state="fulfilled")
    refunded = await _order(db_session, at=_at("2026-09-03"), state="refunded")
    paid = await editor_client.get(ORDERS, params={"state": "paid"})
    assert _ids(paid.json()) == [str(r.id) for r in (old, a, b, new)]
    shipped = await editor_client.get(ORDERS, params={"state": "fulfilled"})
    assert _ids(shipped.json()) == [str(shipped_new.id), str(shipped_old.id)]
    everything = await editor_client.get(ORDERS)
    assert _ids(everything.json()) == [
        str(r.id) for r in (new, shipped_new, b, a, refunded, shipped_old, old)
    ]
    # Paging over the tie is stable: page 2 of size 2 on To ship is exactly (b, new).
    page2 = await editor_client.get(ORDERS, params={"state": "paid", "page": 2, "page_size": 2})
    assert _ids(page2.json()) == [str(b.id), str(new.id)]


async def test_a_deep_linked_order_ignores_every_filter(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    row = await _order(db_session, at=_at("2026-09-20"))
    res = await editor_client.get(
        f"{ORDERS}/{row.id}",
        params={"state": "refunded", "q": "nobody", "placed_from": "2030-01-01", "tz": "Nope/X"},
    )
    assert res.status_code == 200 and res.json()["id"] == str(row.id)


# --- AC-9 / AC-10: the receipt state, error first ----------------------------------------------


def test_an_error_after_a_send_reads_failed_and_keeps_the_send_date() -> None:
    """Red on v1.0.1: `receipt_state` checked `receipt_sent_at` first and said "sent"."""
    row = EcomTransaction(id=uuid.uuid4(), receipt_sent_at=_at("2026-09-30", "18:50"))
    row.receipt_error = "Resend rejected the send: HTTP 422"
    assert orders.receipt_state(row) == "failed"
    notice = orders.receipt_notice(row) or ""
    assert "HTTP 422" in notice and "Sep 30, 2026" in notice
    row.receipt_error = orders.RECEIPT_NOT_CONFIGURED
    assert orders.receipt_state(row) == "not_set_up"
    assert "Sep 30, 2026" in (orders.receipt_notice(row) or "")


async def test_a_failed_resend_after_a_send_is_failed_and_a_good_one_clears_it(
    editor_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = await _order(db_session, at=_at("2026-09-20"))
    row.receipt_sent_at = _at("2026-09-20", "12:03")
    await db_session.commit()

    def failing(settings: object, **kw: object) -> orders.ReceiptOutcome:
        return orders.ReceiptOutcome(sent=False, error="Resend rejected the send: HTTP 422")

    monkeypatch.setattr(router.orders, "send_receipt", failing)
    assert (await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")).status_code == 502
    read = (await editor_client.get(f"{ORDERS}/{row.id}")).json()
    assert read["receipt_state"] == "failed"
    assert "HTTP 422" in read["receipt_notice"] and "Sep 20, 2026" in read["receipt_notice"]
    assert read["receipt_sent_at"].startswith("2026-09-20T12:03")
    listed = (await editor_client.get(ORDERS)).json()["items"]
    assert [o["receipt_state"] for o in listed] == ["failed"]

    monkeypatch.setattr(
        router.orders, "send_receipt", lambda s, **kw: orders.ReceiptOutcome(sent=True)
    )
    assert (await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")).status_code == 200
    read = (await editor_client.get(f"{ORDERS}/{row.id}")).json()
    assert read["receipt_state"] == "sent" and read["receipt_notice"] is None


# --- AC-11 / AC-12: the shipping CSV -----------------------------------------------------------


async def test_shipping_csv_is_one_row_per_parcel_bom_crlf_and_exact_columns(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, None)
    parcel = await _order(db_session, at=_at("2026-09-30", "22:50"), ship=ANN)
    await _order(db_session, at=_at("2026-09-29"), lines=(TEA,))  # services only: no address
    zip0 = await _order(
        db_session,
        at=_at("2026-09-28"),
        ship={**ANN, "ship_name": "Lena Hart", "ship_postal_code": "01060", "ship_line2": None,
              "ship_region": "ma", "ship_country": "Narnia"},
        lines=(("Soap", 1, 1200, None, None),),
    )  # fmt: skip
    await _order(db_session, at=_at("2026-09-27"), ship=ANN, state="fulfilled")
    res = await editor_client.get(SHIPPING_CSV, params={"state": "paid", "tz": "America/New_York"})
    assert res.status_code == 200, res.text  # 422 here = the route sits behind /orders/{id}
    raw = res.content
    assert raw[:3] == b"\xef\xbb\xbf"
    body = raw.decode("utf-8")
    assert body.endswith("\r\n") and "\n" not in body.replace("\r\n", "")
    assert body.lstrip("﻿").split("\r\n")[0] == SHIPPING_HEADER
    rows = _rows(body)
    assert [r["Order ID"] for r in rows] == [orders.order_number(zip0), orders.order_number(parcel)]
    zip_row, ann_row = rows
    assert ann_row == {
        "Order ID": orders.order_number(parcel),
        "Order Date": "2026-09-30",  # 22:50 UTC is still Sep 30 in New York
        "Name": "Ann Lee",
        "Address Line 1": "12 Elm St",
        "Address Line 2": "Apt 4",
        "City": "Dayton",
        "State": "OH",
        "Zip": "45402",
        "Country": "US",
        "Email": "buyer@example.com",
        "Items": "2 × Calm Tea (Small); 1 × Mug",
        "Item Count": "3",
        "SKUs": "CT-S; MUG-01",
        "Order Total": "48.00",
        "Gift": "",
    }
    assert zip_row["Zip"] == "01060" and zip_row["State"] == "MA"
    assert zip_row["Country"] == "Narnia" and zip_row["SKUs"] == ""
    # The list's filters narrow the file exactly as they narrow the list.
    one = await editor_client.get(SHIPPING_CSV, params={"q": "lena"})
    assert [r["Name"] for r in _rows(one.content.decode())] == ["Lena Hart"]


def test_country_maps_known_names_to_alpha_2_and_writes_the_rest_as_typed() -> None:
    from modules.ecom.backend import shipping_csv

    cases = {
        "usa": "US", " United States ": "US", "US": "US", "united states of america": "US",
        "Canada": "CA", "ca": "CA", "UK": "GB", "Great Britain": "GB", "Australia": "AU",
        "mexico": "MX", "Narnia": "Narnia", "": "", None: "",
    }  # fmt: skip
    for typed, code in cases.items():
        assert shipping_csv.country_code(typed) == code, typed


# --- AC-13: the formula defence, in `_cell` ----------------------------------------------------


def test_cell_defuses_leading_whitespace_strips_tab_and_cr_and_joins_lines() -> None:
    """Red on v1.0.1: a leading space or tab before `=` slipped past `value[:1]`."""
    cell = orders._cell
    assert cell(' =HYPERLINK("http://x","y")') == '\' =HYPERLINK("http://x","y")'
    assert cell("\t=1+1") == "'=1+1"
    assert cell("  @SUM(A1)") == "'  @SUM(A1)"
    assert cell("+1") == "'+1" and cell("-1+1") == "'-1+1"
    assert cell("a\tb\rc") == "abc"
    assert cell("first\nsecond") == "first / second"
    assert cell("first\r\nsecond") == "first / second"
    assert cell("Ann Lee") == "Ann Lee"
    assert cell(3) == 3 and cell("48.00") == "48.00"


async def test_both_csvs_defuse_a_hostile_name(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _order(
        db_session,
        at=_at("2026-09-20"),
        ship={**ANN, "ship_name": ' =HYPERLINK("http://x","y")', "ship_city": "\t=1+1"},
    )
    books = _rows((await editor_client.get(BOOKS_CSV)).text)
    ship = _rows((await editor_client.get(SHIPPING_CSV)).content.decode())
    assert books[0]["ship_name"].startswith("' =") and books[0]["ship_city"] == "'=1+1"
    assert ship[0]["Name"].startswith("' =") and ship[0]["City"] == "'=1+1"
    assert books[0]["order_total"] == "48.00" and ship[0]["Order Total"] == "48.00"


# --- AC-14 / AC-15: filename, no-store, and who may read -------------------------------------


async def test_csv_filenames_come_from_the_view_map_and_nothing_is_cached(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _site_zone(db_session, None)
    await _order(db_session, at=_at("2026-09-20"), ship=ANN)
    zone = "Pacific/Kiritimati"
    days = {datetime.now(ZoneInfo(zone)).date().isoformat()}
    hostile = {"q": '"; filename=evil.exe', "tz": zone, "placed_from": "2020-01-01"}
    cases = [
        (SHIPPING_CSV, {"state": "paid"}, "orders-to-ship"),
        (SHIPPING_CSV, {"state": "fulfilled"}, "orders-shipped"),
        (SHIPPING_CSV, {"state": "refunded"}, "orders-refunded"),
        (SHIPPING_CSV, {}, "orders-all"),
        (BOOKS_CSV, {"state": "paid"}, "orders-books-to-ship"),
        (BOOKS_CSV, {}, "orders-books-all"),
    ]
    for url, params, stem in cases:
        res = await editor_client.get(url, params={**params, **hostile})
        assert res.status_code == 200, (url, res.text)
        days.add(datetime.now(ZoneInfo(zone)).date().isoformat())
        assert res.headers["content-disposition"] in {
            f'attachment; filename="{stem}-{day}.csv"' for day in days
        }, res.headers["content-disposition"]
        assert res.headers["cache-control"] == "no-store"
        assert res.headers["content-type"].startswith("text/csv")


@pytest.mark.parametrize(
    "role,expected", [("author", 403), ("editor", 200), ("admin", 200), ("agency", 200)]
)
async def test_every_order_surface_is_editor_tier(
    role: str, expected: int, db_session: AsyncSession, anon_client: AsyncClient
) -> None:
    row = await _order(db_session, at=_at("2026-09-20"), ship=ANN)
    client = await make_role_client(
        db_session, role=role, email=f"{role}-{uuid.uuid4().hex[:8]}@test.example"
    )
    for url in (ORDERS, f"{ORDERS}/{row.id}", BOOKS_CSV, SHIPPING_CSV):
        assert (await client.get(url)).status_code == expected, (role, url)
        assert (await anon_client.get(url)).status_code == 401, url


# --- AC-16: the books CSV keeps its shape and takes the filters ------------------------------


async def test_books_csv_keeps_its_rows_and_narrows_like_the_list(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    old = await _order(db_session, at=_at("2026-09-01"), ship=ANN, state="fulfilled")
    new = await _order(
        db_session, at=_at("2026-09-20"), ship={**ANN, "ship_name": "Bo Kim"}, lines=(MUG,)
    )
    db_session.add(EcomConfig(tenant_id="default", ships_to_country="US"))
    await db_session.commit()
    res = await editor_client.get(BOOKS_CSV)
    assert not res.content.startswith(b"\xef\xbb\xbf")  # the books file is unchanged: no BOM
    reader = list(csv.reader(io.StringIO(res.text)))
    assert reader[0][: len(BOOKS_HEADER)] == BOOKS_HEADER  # 0324+ append after these
    # One row per line, newest order first, the order's totals repeated (AC-M8.05).
    assert [(r[0], r[4]) for r in reader[1:]] == [
        (orders.order_number(new), "Mug"),
        (orders.order_number(old), "Calm Tea"),
        (orders.order_number(old), "Mug"),
    ]
    assert reader[2][5] == "Small" and reader[2][15] == "48.00"
    assert reader[2][2].startswith("2026-09-01T12:00:00")
    for params in ({"state": "paid"}, {"q": "bo kim"}, {"placed_to": "2026-09-10"}):
        listed = (await editor_client.get(ORDERS, params=params)).json()["items"]
        books = _rows((await editor_client.get(BOOKS_CSV, params=params)).text)
        assert {r["order"] for r in books} == {o["number"] for o in listed} != set(), params


async def test_the_page_names_the_shops_country(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    db_session.add(EcomConfig(tenant_id="default", ships_to_country="US"))
    await db_session.commit()
    assert (await editor_client.get(ORDERS)).json()["ships_to_country"] == "US"
