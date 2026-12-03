"""Orders (ecom09, story M8, ADR-0091 §1).

Vendored-instance context, like every module test.

The transitions are hand-listed as a truth table (AC-M8.02); the receipt is asserted at the
seam — `orders.send_receipt` is monkeypatched at the router's import site, so the test proves
the router CALLS it with the right row and RECORDS what it returned, without a network.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend import orders, router
from modules.ecom.backend.models import (
    EcomSellableVariant,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from modules.ecom.backend.orders import IllegalTransition, transition

ORDERS = "/api/modules/ecom/orders"
SELLABLES = "/api/modules/ecom/sellables"


# --- the state table, by hand ---------------------------------------------------------------


def _txn(state: str) -> EcomTransaction:
    return EcomTransaction(
        id=uuid.uuid4(),
        tenant_id="default",
        contact_ref="b@x.co",
        buyer_email="b@x.co",
        normalized_email="b@x.co",
        currency="USD",
        subtotal_cents=1000,
        amount_cents=1000,
        state=state,
        expires_at=datetime.now(UTC),
    )


_NOW = datetime(2026, 9, 5, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    "from_state,to_state",
    [("paid", "fulfilled"), ("paid", "refunded"), ("fulfilled", "refunded")],
)
def test_legal_moves(from_state: str, to_state: str) -> None:
    row = _txn(from_state)
    assert transition(row, to_state, now=_NOW, note="  USPS 9400 1234  ") == from_state
    assert row.state == to_state
    if to_state == "fulfilled":
        assert row.fulfilled_at == _NOW and row.tracking_note == "USPS 9400 1234"
    else:
        assert row.refunded_at == _NOW and row.refund_note == "USPS 9400 1234"


@pytest.mark.parametrize(
    "from_state,to_state",
    [
        ("pending_payment", "fulfilled"),
        ("pending_payment", "refunded"),
        ("expired", "fulfilled"),
        ("fulfilled", "fulfilled"),  # a second shipment would overwrite the first's note
        ("refunded", "fulfilled"),
        ("refunded", "refunded"),
        ("paid", "paid"),  # only _mark_paid writes paid
        ("paid", "cancelled"),
    ],
)
def test_illegal_moves_are_refused_naming_the_state(from_state: str, to_state: str) -> None:
    row = _txn(from_state)
    with pytest.raises(IllegalTransition) as exc:
        transition(row, to_state, now=_NOW)
    assert exc.value.from_state == from_state
    assert row.state == from_state  # untouched


def test_blank_notes_store_as_absence() -> None:
    row = _txn("paid")
    transition(row, "fulfilled", now=_NOW, note="   ")
    assert row.tracking_note is None


# --- the receipt bodies -------------------------------------------------------------------


def _paid_with_lines() -> tuple[EcomTransaction, list[EcomTransactionLine]]:
    row = _txn("paid")
    row.subtotal_cents = 10_000
    row.discount_cents = 1000
    row.coupon_code = "FAMILY"
    row.shipping_cents = 0
    row.shipping_waived = True
    row.tax_cents = 630
    row.amount_cents = 9630
    row.ship_name = "Heather"
    row.ship_line1 = "1 Beach Drive"
    row.ship_city = "St. Petersburg"
    row.ship_region = "FL"
    row.ship_postal_code = "33701"
    row.ship_country = "US"
    line = EcomTransactionLine(
        transaction_id=row.id,
        tenant_id="default",
        page_id=uuid.uuid4(),
        title="Rockstar Woman",
        slug="rockstar-woman",
        sellable_kind="physical_good",
        quantity=2,
        unit_price_cents=5000,
        currency="USD",
        variant_1_key="Size",
        variant_1_value="30ml",
    )
    return row, [line]


def test_receipt_states_the_arithmetic_the_shop_charged() -> None:
    row, lines = _paid_with_lines()
    text = orders.render_receipt_text(row, lines, "Rockstar Blends")
    for fragment in (
        "Rockstar Blends",
        orders.order_number(row),
        "Reply to this message",
        "2 × Rockstar Woman (30ml) — $100.00",
        "Subtotal: $100.00",
        "Discount (FAMILY): -$10.00",
        "Shipping: Free",
        "Tax: $6.30",
        "Total: $96.30",
        "1 Beach Drive",
        "FL 33701",
    ):
        assert fragment in text, fragment
    html = orders.render_receipt_html(row, lines, "Rockstar Blends")
    assert "Discount (FAMILY)" in html and "$96.30" in html
    # No processor reference, no card, nothing the buyer did not type.
    assert "authorize" not in text.lower() and "card" not in text.lower()


def test_receipt_escapes_what_a_buyer_typed() -> None:
    row, lines = _paid_with_lines()
    row.ship_name = "<script>alert(1)</script>"
    assert "<script>" not in orders.render_receipt_html(row, lines, "Shop")
    assert "&lt;script&gt;" in orders.render_receipt_html(row, lines, "Shop")


def test_csv_is_one_row_per_line_with_totals_repeated() -> None:
    """AC-M8.05."""
    row, lines = _paid_with_lines()
    lines.append(
        EcomTransactionLine(
            transaction_id=row.id,
            tenant_id="default",
            page_id=uuid.uuid4(),
            title="Rockstar Man",
            slug="rockstar-man",
            sellable_kind="physical_good",
            quantity=1,
            unit_price_cents=7500,
            currency="USD",
        )
    )
    row.created_at = _NOW
    row.updated_at = _NOW
    parsed = list(csv.DictReader(io.StringIO(orders.render_csv([(row, lines)]))))
    assert [r["line_title"] for r in parsed] == ["Rockstar Woman", "Rockstar Man"]
    assert {r["order_total"] for r in parsed} == {"96.30"}
    assert parsed[0]["line_variant"] == "30ml" and parsed[0]["line_total"] == "100.00"
    assert parsed[0]["coupon_code"] == "FAMILY"


# --- the routes ------------------------------------------------------------------------------


async def _paid_order(
    db_session: AsyncSession, *, state: str = "paid", days_ago: int = 0
) -> EcomTransaction:
    row, lines = _paid_with_lines()
    row.state = state
    row.created_at = datetime.now(UTC) - timedelta(days=days_ago)
    db_session.add(row)
    await db_session.flush()
    for line in lines:
        db_session.add(line)
    await db_session.commit()
    return row


async def test_list_shows_settled_states_only_newest_first(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M8.01 — a pending checkout is a hold, not an order."""
    older = await _paid_order(db_session, days_ago=2)
    newer = await _paid_order(db_session, state="fulfilled")
    await _paid_order(db_session, state="pending_payment")
    await _paid_order(db_session, state="expired")
    res = await editor_client.get(ORDERS)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["total"] == 2
    assert [o["id"] for o in body["items"]] == [str(newer.id), str(older.id)]
    assert body["items"][0]["lines"][0]["title"] == "Rockstar Woman"
    assert body["items"][0]["amount_display"] == "$96.30"
    only = await editor_client.get(ORDERS, params={"state": "paid"})
    assert [o["id"] for o in only.json()["items"]] == [str(older.id)]


async def test_fulfil_then_refund_with_audit(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    """AC-M8.02 end to end: 200 on a legal move, 409 naming the state on an illegal one."""
    row = await _paid_order(db_session)
    res = await editor_client.post(f"{ORDERS}/{row.id}/fulfil", json={"note": "USPS 9400"})
    assert res.status_code == 200, res.text
    assert res.json()["state"] == "fulfilled" and res.json()["tracking_note"] == "USPS 9400"
    again = await editor_client.post(f"{ORDERS}/{row.id}/fulfil", json={})
    assert again.status_code == 409
    assert "fulfilled" in again.json()["error"]["message"]
    refund = await editor_client.post(f"{ORDERS}/{row.id}/refund", json={"note": "damaged"})
    assert refund.status_code == 200 and refund.json()["state"] == "refunded"
    from models import AuditLog

    actions = [
        a
        for a in (
            await db_session.execute(
                select(AuditLog.action).where(AuditLog.target_id == str(row.id))
            )
        ).scalars()
    ]
    assert actions == ["order.fulfilled", "order.refunded"]


async def test_a_pending_checkout_is_not_an_order(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    row = await _paid_order(db_session, state="pending_payment")
    assert (await editor_client.get(f"{ORDERS}/{row.id}")).status_code == 404
    assert (await editor_client.post(f"{ORDERS}/{row.id}/fulfil", json={})).status_code == 404


async def test_orders_are_editor_only(anon_client: AsyncClient) -> None:
    """AC-M8.07."""
    assert (await anon_client.get(ORDERS)).status_code in (401, 403)
    assert (await anon_client.get(f"{ORDERS}.csv")).status_code in (401, 403)
    assert (await anon_client.post(f"{ORDERS}/{uuid.uuid4()}/fulfil", json={})).status_code in (
        401,
        403,
    )


async def test_csv_route_downloads(editor_client: AsyncClient, db_session: AsyncSession) -> None:
    await _paid_order(db_session)
    res = await editor_client.get(f"{ORDERS}.csv")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/csv")
    assert "attachment" in res.headers["content-disposition"]
    assert res.text.splitlines()[0].startswith("order,state,placed_at")


# --- the receipt seam -----------------------------------------------------------------------


async def test_a_paid_row_records_the_receipt_outcome(
    editor_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-M8.03/.04 at the seam: the router calls the sender with the paid row and writes
    back exactly what it returned — sent, or the error, never silence."""
    row = await _paid_order(db_session)
    calls: list[dict[str, object]] = []

    def fake_send(settings: object, **kw: object) -> orders.ReceiptOutcome:
        calls.append(kw)
        return orders.ReceiptOutcome(sent=True)

    monkeypatch.setattr(router.orders, "send_receipt", fake_send)
    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    assert res.status_code == 200, res.text
    assert calls and calls[0]["row"] is not None and len(calls[0]["lines"]) == 1  # type: ignore[arg-type]  # the fake records untyped kwargs
    assert res.json()["receipt_sent_at"] is not None and res.json()["receipt_error"] is None

    def failing_send(settings: object, **kw: object) -> orders.ReceiptOutcome:
        return orders.ReceiptOutcome(sent=False, error="Resend rejected the send: HTTP 422")

    monkeypatch.setattr(router.orders, "send_receipt", failing_send)
    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    # No 200 on a send that did not happen — but the row still records why.
    assert res.status_code == 502
    assert "HTTP 422" in res.json()["error"]["message"]
    again = await editor_client.get(f"{ORDERS}/{row.id}")
    assert again.json()["receipt_error"] == "Resend rejected the send: HTTP 422"
    assert again.json()["state"] == "paid"  # a failed send never touches the money record


async def test_receipt_send_that_raises_is_recorded_not_raised(
    editor_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    row = await _paid_order(db_session)

    def boom(settings: object, **kw: object) -> orders.ReceiptOutcome:
        raise RuntimeError("network down")

    monkeypatch.setattr(router.orders, "send_receipt", boom)
    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    assert res.status_code == 502
    # BACKLOG-0314: the class name is recorded, never the exception's text — that text can
    # quote a header value, i.e. the sending key.
    assert "RuntimeError" in res.json()["error"]["message"]
    assert "network down" not in res.json()["error"]["message"]
    again = await editor_client.get(f"{ORDERS}/{row.id}")
    assert again.json()["receipt_error"] == "RuntimeError"


async def test_the_list_names_a_receipt_with_no_sending_key_not_set_up(
    editor_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """BACKLOG-0314: the Orders list's Receipt column reads the server's state. A site with no
    sending key says "not set up", never "failed" — nothing was attempted."""
    row = await _paid_order(db_session)
    first = await editor_client.get(f"{ORDERS}/{row.id}")
    assert first.json()["receipt_state"] == "not_sent"

    outcomes = {
        "not_set_up": orders.ReceiptOutcome(sent=False, error=orders.RECEIPT_NOT_CONFIGURED),
        "failed": orders.ReceiptOutcome(sent=False, error="Resend rejected the send: HTTP 422"),
        "sent": orders.ReceiptOutcome(sent=True),
    }
    for state, outcome in outcomes.items():
        monkeypatch.setattr(router.orders, "send_receipt", lambda s, _o=outcome, **kw: _o)
        await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
        listed = (await editor_client.get(ORDERS)).json()["items"]
        assert [o["receipt_state"] for o in listed if o["id"] == str(row.id)] == [state]


# --- the priced list ----------------------------------------------------------------------------


async def _good(
    db_session: AsyncSession, *, slug: str, price: int, status: str = "published"
) -> Page:
    page = Page(slug=slug, title=slug, status=status)
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=price,
            currency="USD",
            inventory_units=5,
        )
    )
    await db_session.commit()
    return page


async def test_the_list_is_public_published_only_and_says_from_for_variants(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _good(db_session, slug="woman", price=6900)
    await _good(db_session, slug="draft-box", price=9900, status="draft")
    sized = await _good(db_session, slug="tee", price=2800)
    db_session.add(
        EcomSellableVariant(
            page_id=sized.id,
            tenant_id="default",
            option_1_key="Size",
            option_1_value="S",
            price_cents=None,
            count_available=3,
            position=0,
        )
    )
    db_session.add(
        EcomSellableVariant(
            page_id=sized.id,
            tenant_id="default",
            option_1_key="Size",
            option_1_value="XL",
            price_cents=3200,
            count_available=3,
            position=1,
        )
    )
    await db_session.commit()
    res = await anon_client.get(SELLABLES)
    assert res.status_code == 200, res.text
    by_slug = {i["slug"]: i for i in res.json()["items"]}
    assert set(by_slug) == {"woman", "tee"}
    woman_id = by_slug["woman"].pop("page_id")
    assert by_slug["woman"] == {
        "slug": "woman",
        "sellable_kind": "physical_good",
        "price_cents": 6900,
        "price_display": "$69.00",
        "from_price": False,
        "availability": "InStock",
        "availability_display": None,
        "has_variants": False,
        "max_qty": 5,
        # No reviews feed placed on the page → no rating, honestly null (never "0 reviews").
        "rating_average": None,
        "rating_count": None,
    }
    assert uuid.UUID(woman_id)
    assert by_slug["tee"]["price_display"] == "$28.00" and by_slug["tee"]["from_price"] is True
    # The card fields (M10 refinement): a variant sellable cannot be added from a card.
    assert by_slug["tee"]["has_variants"] is True
    assert by_slug["tee"]["max_qty"] == 5


def test_csv_defuses_formula_injection() -> None:
    """Orly, M8 review — a buyer's name that starts with `=` must not execute in Excel."""
    row, lines = _paid_with_lines()
    row.ship_name = '=HYPERLINK("https://evil.example","click")'
    row.tracking_note = "-1+1"
    lines[0].title = "@SUM(A1)"
    row.created_at = _NOW
    row.updated_at = _NOW
    parsed = list(csv.DictReader(io.StringIO(orders.render_csv([(row, lines)]))))
    assert parsed[0]["ship_name"].startswith("'=")
    assert parsed[0]["tracking_note"] == "'-1+1"
    assert parsed[0]["line_title"] == "'@SUM(A1)"
    assert parsed[0]["order_total"] == "96.30"  # numbers untouched


async def test_an_unknown_state_filter_is_a_422_not_a_widened_list(
    editor_client: AsyncClient,
) -> None:
    res = await editor_client.get(ORDERS, params={"state": "pending_payment"})
    assert res.status_code == 422


async def test_a_redelivered_settlement_cannot_touch_a_fulfilled_order(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Cesar's review — the confirm/webhook guard admits only a hold (pending_payment)."""
    row = await _paid_order(db_session, state="fulfilled")
    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{row.id}/confirm",
        params={"provider_transaction_id": "60123456789"},
    )
    assert res.status_code == 200 and res.json()["state"] == "fulfilled"
    await db_session.refresh(row)
    assert row.state == "fulfilled"
