"""BACKLOG-0325 — a gift, with a card written by hand: the shop's offer, the checkout that refuses
what it did not offer, the three recipient seams (ESP attrs, recognition greeting, prefill), what
the owner and the buyer read, both CSVs, and Orly's O-1 purge of lapsed, never-paid gift rows.

Vendored-instance context, like every module test. The order fixtures are 0323's and the shop is
0324's, so all three stories build orders the same way. The purge's `UPDATE … WHERE` is the reason
this file also runs on Postgres (tools/postgres-suite).
"""

from __future__ import annotations

import csv
import io
import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from models import AuditLog, Page
from modules.ecom.backend import authnet, order_extras, orders, payments, portability
from modules.ecom.backend.models import (
    EcomConfig,
    EcomRecognition,
    EcomTaxConfig,
    EcomTaxRate,
    EcomTransaction,
    SellableExt,
)
from modules.ecom.backend.routes._common import _RECOGNITION_COOKIE, _hash_token
from modules.ecom.backend.tests import test_buyer_note_0324 as note_0324
from modules.ecom.backend.tests.test_buyer_note_0324 import _checkout, _shop
from modules.ecom.backend.tests.test_order_history_0323 import (
    ANN,
    BOOKS_CSV,
    BOOKS_HEADER,
    ORDERS,
    SHIPPING_CSV,
    _at,
    _ids,
    _order,
    _rows,
)
from modules.email.backend.models import EmailConsent, EmailMirrorJob

CHECKOUT = "/api/modules/ecom/checkout"
inline_keys = note_0324.inline_keys  # 0324's fake in-page credential set, as a fixture here too
SHIPPING = "/api/modules/ecom/shipping"
STOREFRONT = "/api/modules/ecom/storefront"
RECOGNITION = "/api/modules/ecom/recognition"
CANARY = "GIFT-CANARY-0325"
CARD = "Happy birthday, Mum.\nLove, Ann"
GRAN = {
    "name": "Margaret Lee",
    "line1": "4 Willow Bend",
    "city": "Naples",
    "region": "FL",
    "postal_code": "34102",
    "country": "US",
}
MARGARET = {
    "ship_name": "Margaret Lee",
    "ship_line1": "4 Willow Bend",
    "ship_line2": None,
    "ship_city": "Naples",
    "ship_region": "FL",
    "ship_postal_code": "34102",
    "ship_country": "United States",
}
SHIP_COLS = (
    "ship_name", "ship_line1", "ship_line2", "ship_city", "ship_region", "ship_postal_code",
    "ship_country",
)  # fmt: skip


async def _gift_shop(
    db: AsyncSession, *, enabled: bool = True, kind: str = "physical_good"
) -> Page:
    page = await _shop(db, kind)
    db.add(EcomConfig(tenant_id="default", gift_enabled=enabled))
    await db.commit()
    return page


def _gift(page: Page, message: str = CARD, **over: Any) -> dict[str, Any]:
    return _checkout(page, shipping=GRAN, gift={"message": message}, **over)


async def _txns(db: AsyncSession) -> list[EcomTransaction]:
    return list((await db.execute(select(EcomTransaction))).scalars().all())


async def _gifted(db: AsyncSession, message: str | None, **kw: Any) -> EcomTransaction:
    row = await _order(db, **kw)
    row.is_gift = True
    row.gift_message = message
    await db.commit()
    return row


@pytest.fixture
def quiet_jobs(monkeypatch: pytest.MonkeyPatch) -> None:
    """The ESP push opens the app's own session factory after the response; here it is a no-op."""
    import modules.ecom.backend.esp_capture as esp_capture  # BACKLOG-0337: the push is at settle

    async def _deliver(job_id: uuid.UUID) -> None:
        return None

    monkeypatch.setattr(esp_capture, "deliver_mirror_job", _deliver)


@pytest.fixture
def purge_on_test_db(
    monkeypatch: pytest.MonkeyPatch, _session_factory: async_sessionmaker[AsyncSession]
) -> None:
    """The purge runs after the response on a session of its own; here, from the test's factory."""
    monkeypatch.setattr(order_extras, "async_session_factory", _session_factory, raising=False)


# --- AC-1: the shop's offer ----------------------------------------------------------------------


async def test_gift_enabled_is_read_written_and_never_reset_by_omission(
    editor_client: AsyncClient, anon_client: AsyncClient
) -> None:
    fresh = await editor_client.get(SHIPPING)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["gift_enabled"] is False
    assert (await anon_client.get(STOREFRONT)).json()["gift_offered"] is False

    on = await editor_client.put(SHIPPING, json={"gift_enabled": True})
    assert on.status_code == 200, on.text
    assert on.json()["gift_enabled"] is True
    assert (await editor_client.get(SHIPPING)).json()["gift_enabled"] is True
    assert (await anon_client.get(STOREFRONT)).json()["gift_offered"] is True

    # A PUT that does not carry it (the bands-only client, BACKLOG-0220's rule) leaves it alone.
    tiers = await editor_client.put(
        SHIPPING, json={"tiers": [{"min_items": 1, "max_items": None, "cents": 600}]}
    )
    assert tiers.status_code == 200, tiers.text
    assert tiers.json()["gift_enabled"] is True
    assert (await editor_client.put(SHIPPING, json={"gift_enabled": None})).json()[
        "gift_enabled"
    ] is True

    off = await editor_client.put(SHIPPING, json={"gift_enabled": False})
    assert off.json()["gift_enabled"] is False
    assert (await anon_client.get(STOREFRONT)).json()["gift_offered"] is False


def test_gift_enabled_travels_with_the_config() -> None:
    # The pre-ecom19 bundle importing `false` is S0's `test_a_pre_ecom19_bundle_imports_…`.
    assert "gift_enabled" in portability.CONFIG_COLUMNS
    assert {"is_gift", "gift_message"} <= set(portability.TRANSACTION_COLUMNS)


# --- AC-2: the gift checkout stores the card and ships to the recipient --------------------------


async def test_a_gift_checkout_stores_the_card_and_the_recipient(
    anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    page = await _gift_shop(db_session)
    db_session.add(EcomTaxConfig(id=uuid.uuid4(), tenant_id="default", enabled=True))
    db_session.add(
        EcomTaxRate(
            id=uuid.uuid4(), tenant_id="default", state="FL", physical_rate_millipercent=6000,
            event_rate_millipercent=0, shipping_taxable=False,
        )
    )  # fmt: skip
    await db_session.commit()
    res = await anon_client.post(
        CHECKOUT, json=_gift(page, "  Happy birthday, Mum.\r\nLove, Ann  ")
    )
    assert res.status_code == 201, res.text
    (txn,) = await _txns(db_session)
    assert txn.is_gift is True
    assert txn.gift_message == CARD
    assert (txn.ship_name, txn.ship_city, txn.ship_region) == (
        "Margaret Lee",
        "Naples",
        "FL",
    )
    # Tax is sourced on where the parcel goes: the recipient's Florida, not the buyer's own state.
    assert txn.tax_cents == 96
    assert "gift" not in res.json() and "Happy birthday" not in res.text


async def test_an_ordinary_checkout_is_not_a_gift(
    anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    page = await _gift_shop(db_session)
    assert (await anon_client.post(CHECKOUT, json=_checkout(page))).status_code == 201
    (txn,) = await _txns(db_session)
    assert (txn.is_gift, txn.gift_message, txn.ship_name) == (False, None, "Ann Lee")


# --- AC-3: refusals ------------------------------------------------------------------------------


@pytest.mark.parametrize("case", ["shop_off", "services_only"])
async def test_a_gift_the_shop_did_not_offer_is_refused_before_any_hold(
    case: str, anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    if case == "shop_off":
        page = await _gift_shop(db_session, enabled=False)
        body = _gift(page)
    else:
        page = await _gift_shop(db_session, kind="service")
        body = _gift(page)
        del body["shipping"]
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "GIFT_NOT_OFFERED"
    assert res.json()["error"]["message"] == "This shop isn't offering a gift card on this order."
    assert await _txns(db_session) == []
    ext = await db_session.get(SellableExt, page.id)
    assert ext is not None
    await db_session.refresh(ext)
    if case == "shop_off":
        assert ext.inventory_units == 10


@pytest.mark.parametrize(
    "message",
    ["", "   \n\t ", "x" * 201, "1\n2\n3\n4\n5\n6\n7", "a\r\nb\r\nc\r\nd\r\ne\r\nf\rg"],
)
async def test_an_empty_or_oversized_card_is_a_422_naming_the_message(
    message: str, anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    page = await _gift_shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_gift(page, message))
    assert res.status_code == 422, res.text
    assert res.json()["detail"][0]["loc"] == ["body", "gift", "message"]
    assert await _txns(db_session) == []


@pytest.mark.parametrize(
    "message,stored",
    [
        ("x" * 200, "x" * 200),
        (
            "x" * 200 + "\x00" * 9 + "‮",
            "x" * 200,
        ),  # the cap is counted after normalisation
        ("1\n2\n3\n4\n5\n6", "1\n2\n3\n4\n5\n6"),
        ("1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n", "1\n2\n3\n4\n5\n6"),
    ],
)
async def test_the_card_cap_is_200_characters_and_6_lines_after_normalisation(
    message: str,
    stored: str,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
) -> None:
    page = await _gift_shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_gift(page, message))
    assert res.status_code == 201, res.text
    assert (await _txns(db_session))[0].gift_message == stored


# --- AC-4 / AC-5: the ESP and the greeting never take the recipient's name -----------------------


async def test_a_gift_sends_no_name_to_the_esp_and_greets_no_one(
    anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    page = await _gift_shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_gift(page, remember_me=True))
    assert res.status_code == 201, res.text
    # The ESP half is at settle now (BACKLOG-0337): test_esp_on_settle_0337's gift test pays and
    # asserts `attrs == {}`. Unpaid, nothing reaches the ESP at all.
    assert (await db_session.execute(select(EmailMirrorJob))).scalars().all() == []
    (rec,) = (await db_session.execute(select(EcomRecognition))).scalars().all()
    assert rec.greeting_name is None


async def test_an_ordinary_physical_checkout_still_names_the_buyer(
    anon_client: AsyncClient, db_session: AsyncSession, quiet_jobs: None
) -> None:
    """BACKLOG-0130's behaviour, kept: the buyer's own name reaches their ESP record."""
    page = await _gift_shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, remember_me=True))
    assert res.status_code == 201, res.text
    # The ESP name is asserted at settle (test_esp_on_settle_0337, in-page charge test).
    (rec,) = (await db_session.execute(select(EcomRecognition))).scalars().all()
    assert rec.greeting_name == "Ann Lee"


# --- AC-6: the prefill and the greeting fallback skip gift orders --------------------------------


async def _recognised(db: AsyncSession, client: AsyncClient, email: str) -> dict[str, Any]:
    """The device that placed `email`'s orders: a token, and those orders stamped with its id.

    BACKLOG-0528: the prefill reads orders bound to the token, never orders sharing its email, so
    the seed binds them the way a consenting checkout does."""
    token = f"tok-{uuid.uuid4().hex}"
    rec = EcomRecognition(
        id=uuid.uuid4(), token_hash=_hash_token(token), tenant_id="default",
        normalized_email=email, greeting_name=None,
        expires_at=datetime.now(UTC) + timedelta(days=30),
    )  # fmt: skip
    db.add(rec)
    await db.flush()
    await db.execute(
        update(EcomTransaction)
        .where(EcomTransaction.normalized_email == email)
        .values(recognition_id=rec.id)
    )
    await db.commit()
    client.cookies.set(_RECOGNITION_COOKIE, token)
    res = await client.get(RECOGNITION)
    assert res.status_code == 200, res.text
    return dict(res.json())


async def test_the_prefill_offers_the_buyers_own_address_never_a_recipients(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _order(db_session, at=_at("2026-09-01"), ship=ANN)
    await _gifted(db_session, CARD, at=_at("2026-09-20"), ship=MARGARET)
    known = await _recognised(db_session, anon_client, "buyer@example.com")
    assert known["shipping"]["name"] == "Ann Lee"
    assert known["shipping"]["city"] == "Dayton"
    assert known["greeting_name"] == "Ann Lee"
    assert "Margaret" not in json.dumps(known) and "Naples" not in json.dumps(known)


async def test_a_buyer_who_has_only_sent_gifts_gets_no_prefill_and_no_greeting(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _gifted(db_session, CARD, at=_at("2026-09-20"), ship=MARGARET, email="gifts@example.com")
    known = await _recognised(db_session, anon_client, "gifts@example.com")
    assert known["shipping"] is None
    assert known["greeting_name"] is None


# --- AC-7: the owner's filter and read ----------------------------------------------------------


async def test_gift_only_narrows_the_list_and_both_csvs_and_combines(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    card = await _gifted(db_session, CARD, at=_at("2026-09-20"), ship=MARGARET)
    await _order(db_session, at=_at("2026-09-21"), ship=ANN)
    sent = await _gifted(
        db_session,
        "Drive safe.",
        at=_at("2026-09-10"),
        ship=MARGARET,
        state="fulfilled",
    )
    res = await editor_client.get(ORDERS, params={"gift": 1})
    assert res.status_code == 200, res.text
    assert set(_ids(res.json())) == {str(card.id), str(sent.id)}
    assert res.json()["total"] == 2
    item = next(o for o in res.json()["items"] if o["id"] == str(card.id))
    assert item["is_gift"] is True and item["gift_message"] == CARD
    combos: list[tuple[dict[str, Any], set[str]]] = [
        ({"state": "paid"}, {str(card.id)}),
        ({"state": "fulfilled"}, {str(sent.id)}),
        ({"q": "naples"}, {str(card.id), str(sent.id)}),
        ({"placed_to": "2026-09-15"}, {str(sent.id)}),
        ({"has_note": 1}, set()),
    ]
    for params, expect in combos:
        got = (await editor_client.get(ORDERS, params={"gift": 1, **params})).json()
        assert set(_ids(got)) == expect and got["total"] == len(expect), params
    assert (await editor_client.get(ORDERS, params={"gift": 0})).json()["total"] == 3
    numbers = {orders.order_number(card), orders.order_number(sent)}
    books = _rows((await editor_client.get(BOOKS_CSV, params={"gift": 1})).text)
    assert {r["order"] for r in books} == numbers
    ship = _rows((await editor_client.get(SHIPPING_CSV, params={"gift": 1})).content.decode())
    assert {r["Order ID"] for r in ship} == numbers
    one = (await editor_client.get(f"{ORDERS}/{card.id}")).json()
    assert one["is_gift"] is True and one["gift_message"] == CARD
    plain = (await editor_client.get(ORDERS, params={"gift": 0, "q": "dayton"})).json()["items"]
    assert [(o["is_gift"], o["gift_message"]) for o in plain] == [(False, None)]


# --- AC-8: the buyer's receipt ------------------------------------------------------------------


def _row(*, gift: str | None, note: str | None = None, ship: dict[str, Any] = MARGARET) -> Any:
    return EcomTransaction(
        id=uuid.UUID("5e442b70-0000-4000-8000-000000000001"),
        buyer_email="ann@example.com",
        currency="USD",
        subtotal_cents=1600,
        discount_cents=0,
        shipping_cents=0,
        shipping_waived=False,
        tax_cents=0,
        amount_cents=1600,
        buyer_note=note,
        is_gift=gift is not None,
        gift_message=gift,
        **ship,
    )


def test_a_gift_receipt_names_the_recipient_and_quotes_the_card() -> None:
    text = orders.render_receipt_text(_row(gift=CARD), [], "Calm Shop")
    assert "Shipping to:" not in text
    lines = text.split("\n")
    at = lines.index("A gift for:")
    assert lines[at + 1 : at + 5] == [
        "Margaret Lee",
        "4 Willow Bend",
        "Naples",
        "FL 34102",
    ]
    card = lines.index("Your card will read:")
    assert card > at
    assert lines[card + 1 : card + 4] == [
        '"Happy birthday, Mum.',
        'Love, Ann"',
        "We'll write it by hand. Prices and this receipt stay out of the box.",
    ]
    assert lines.index("Total: $16.00") < at
    assert text.endswith("Reply to this message if anything is wrong.")


def test_a_gift_receipt_keeps_the_note_after_the_card() -> None:
    text = orders.render_receipt_text(_row(gift=CARD, note="ring twice"), [], "Calm Shop")
    assert text.index("Your card will read:") < text.index("Your note to us:")


def test_the_gift_receipt_html_escapes_the_card_then_breaks_its_lines() -> None:
    html = orders.render_receipt_html(_row(gift="<b>hi</b>\nLove, Ann"), [], "Calm Shop")
    assert "<b>hi</b>" not in html
    assert "&lt;b&gt;hi&lt;/b&gt;<br>Love, Ann" in html
    assert "A gift for:<br>Margaret Lee" in html
    assert "Your card will read:" in html and "Shipping to:" not in html
    assert "stay out of the box." in html


def test_a_non_gift_receipt_is_unchanged() -> None:
    plain = _row(gift=None, ship=ANN)
    text = orders.render_receipt_text(plain, [], "Calm Shop")
    assert "Shipping to:\nAnn Lee" in text
    for word in ("A gift for", "Your card will read", "out of the box"):
        assert word not in text
        assert word not in orders.render_receipt_html(plain, [], "Calm Shop")


# --- AC-9: the merchant's notification -----------------------------------------------------------


def test_the_merchant_reads_the_gift_line_first_then_the_note() -> None:
    text = orders.render_merchant_text(
        _row(gift=CARD, note="ring twice"), [], "Calm Shop", "https://x/o"
    )
    lines = text.split("\n")
    assert lines[0].startswith("New order on Calm Shop: ")
    assert lines[1] == 'GIFT — write a card: "Happy birthday, Mum. / Love, Ann"'
    assert lines[2] == "Note from the buyer: ring twice"
    only = orders.render_merchant_text(_row(gift=CARD), [], "Calm Shop", "https://x/o")
    assert only.split("\n")[2] == ""
    plain = orders.render_merchant_text(_row(gift=None, ship=ANN), [], "Calm Shop", "https://x/o")
    assert "GIFT" not in plain


# --- AC-10: the exports --------------------------------------------------------------------------


async def test_the_shipping_csv_flags_a_gift_and_never_carries_the_card(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    card = await _gifted(
        db_session, f"Secret {CANARY}\nline two", at=_at("2026-09-20"), ship=MARGARET
    )
    plain = await _order(db_session, at=_at("2026-09-21"), ship=ANN)
    body = (await editor_client.get(SHIPPING_CSV, params={"state": "paid"})).content.decode()
    header = body.lstrip("﻿").split("\r\n")[0].split(",")
    assert header[-1] == "Gift"
    rows = {r["Order ID"]: r for r in _rows(body)}
    assert rows[orders.order_number(card)]["Gift"] == "Yes"
    assert rows[orders.order_number(plain)]["Gift"] == ""
    assert CANARY not in body and "line two" not in body


async def test_the_books_csv_appends_gift_and_the_card_defused(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    formula = await _gifted(db_session, "=1+1 cookies\nLove", at=_at("2026-09-20"), ship=MARGARET)
    plain = await _order(db_session, at=_at("2026-09-21"), ship=ANN)
    reader = list(csv.reader(io.StringIO((await editor_client.get(BOOKS_CSV)).text)))
    header = reader[0]
    width = len(BOOKS_HEADER)
    assert header[:width] == BOOKS_HEADER, "every earlier column keeps its name and place"
    assert header[width:] == ["buyer_note", "gift", "gift_message"]
    by_order = {r[0]: r for r in reader[1:]}
    assert by_order[orders.order_number(formula)][width + 1 :] == [
        "Yes",
        "'=1+1 cookies / Love",
    ]
    assert by_order[orders.order_number(plain)][width + 1 :] == ["", ""]


# --- AC-11: the card and the recipient never reach the audit log or a log -----------------------


def _blob(obj: Any) -> str:
    return json.dumps({c.key: getattr(obj, c.key) for c in obj.__table__.columns}, default=str)


@pytest.mark.usefixtures("inline_keys")
async def test_the_canary_never_reaches_the_esp_the_audit_log_or_a_log(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
    purge_on_test_db: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    import modules.ecom.backend.routes.payment as payment_route

    async def _receipt(transaction_id: uuid.UUID) -> None:
        row = await db_session.get(EcomTransaction, transaction_id)
        assert row is not None
        await payment_route._send_receipt_for(db_session, row)

    monkeypatch.setattr(payment_route, "send_receipt_job", _receipt)
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(orders, "send_email", lambda settings, **kw: sent.append(kw))

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    page = await _gift_shop(db_session)
    created = await anon_client.post(
        CHECKOUT,
        json=_checkout(
            page, shipping={**GRAN, "name": CANARY}, gift={"message": f"Love, {CANARY}"},
            remember_me=True,
        ),
    )  # fmt: skip
    assert created.status_code == 201, created.text
    (txn,) = await _txns(db_session)
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    await db_session.refresh(txn)
    # Positive controls: the canary is live on the order and reached the buyer's own receipt.
    assert txn.state == "paid" and txn.ship_name == CANARY and CANARY in (txn.gift_message or "")
    assert any(CANARY in m["text"] for m in sent if m["to"] == "buyer@example.com")

    jobs = (await db_session.execute(select(EmailMirrorJob))).scalars().all()
    consents = (await db_session.execute(select(EmailConsent))).scalars().all()
    recs = (await db_session.execute(select(EcomRecognition))).scalars().all()
    assert jobs and consents and recs
    for row in [*jobs, *consents, *recs]:
        assert CANARY not in _blob(row), type(row).__name__
    audit = (await db_session.execute(select(AuditLog))).scalars().all()
    assert {a.action for a in audit} >= {"order.created"}
    for a in audit:
        assert CANARY not in json.dumps(a.detail, default=str), a.action
    for record in (r for r in caplog.records if r.name != "aiosqlite"):
        assert CANARY not in record.getMessage(), record.name
        assert CANARY not in repr(record.args), record.name
    for res in (created, paid):
        assert CANARY not in res.text
    for url in ("/recognition", "/storefront", "/sellables"):
        public = await anon_client.get(f"/api/modules/ecom{url}")
        assert public.status_code < 500, (url, public.text)
        assert CANARY not in public.text and "gift_message" not in public.text, url


def test_only_checkout_writes_the_gift_and_only_the_purge_clears_the_card() -> None:
    """Structural: checkout assigns `is_gift` and `gift_message`; the purge only writes NULL."""
    backend = Path(__file__).resolve().parents[1]
    writes = re.compile(r"\b(is_gift|gift_message)\s*=(?!=)")
    writers: dict[str, set[str]] = {}
    for p in backend.rglob("*.py"):
        if "tests" in p.parts or "migrations" in p.parts:
            continue
        for m in writes.finditer(p.read_text(encoding="utf-8")):
            writers.setdefault(str(p.relative_to(backend)), set()).add(m.group(1))
    assert writers == {
        "routes/checkout.py": {"is_gift", "gift_message"},
        "order_extras.py": {"gift_message"},
    }, writers
    purge = (backend / "order_extras.py").read_text(encoding="utf-8")
    assert re.findall(r"\bgift_message\s*=\s*([^,\n)]+)", purge) == ["None"]


# --- AC-12 / AC-13: the purge (Orly O-1) ---------------------------------------------------------

_DAY = timedelta(days=1)


async def _lapsed(
    db: AsyncSession,
    *,
    gift: bool,
    state: str,
    expired: timedelta,
    note: str | None = "ring twice",
) -> EcomTransaction:
    now = datetime.now(UTC)
    row = await _order(db, at=now - expired - timedelta(minutes=30), ship=MARGARET, state=state)
    row.expires_at = now - expired
    row.is_gift = gift
    row.gift_message = CARD if gift else None
    row.buyer_note = note
    await db.commit()
    return row


def _pii(row: EcomTransaction) -> list[Any]:
    return [getattr(row, c) for c in (*SHIP_COLS, "gift_message", "buyer_note")]


async def _purge_audits(db: AsyncSession) -> list[AuditLog]:
    rows = await db.execute(select(AuditLog).where(AuditLog.action == "ecom.gift_checkouts_purged"))
    return list(rows.scalars().all())


async def test_a_new_checkout_purges_only_lapsed_never_paid_gift_rows(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
    purge_on_test_db: None,
) -> None:
    a = await _lapsed(db_session, gift=True, state="pending_payment", expired=31 * _DAY)
    b = await _lapsed(db_session, gift=True, state="pending_payment", expired=29 * _DAY)
    c = await _lapsed(db_session, gift=True, state="paid", expired=90 * _DAY)
    d = await _lapsed(db_session, gift=False, state="pending_payment", expired=31 * _DAY)
    before = {r.id: _pii(r) for r in (b, c, d)}
    amount = a.amount_cents

    page = await _shop(db_session, kind="service")
    body = _checkout(page)
    del body["shipping"]
    assert (await anon_client.post(CHECKOUT, json=body)).status_code == 201

    for row in (a, b, c, d):
        await db_session.refresh(row)
    assert _pii(a) == [None] * 9
    assert (a.amount_cents, a.state, a.is_gift) == (amount, "pending_payment", True)
    for row in (b, c, d):
        assert _pii(row) == before[row.id], row.id
    (audit,) = await _purge_audits(db_session)
    assert audit.detail == {"count": 1}

    # A second run finds nothing left to clear, and says nothing.
    assert (await anon_client.post(CHECKOUT, json=body)).status_code == 201
    assert len(await _purge_audits(db_session)) == 1


@pytest.mark.parametrize(
    "state,purged",
    [
        ("pending_payment", True),
        ("payment_failed", True),
        ("expired", True),
        ("cancelled", True),
        ("paid", False),
        ("fulfilled", False),
        ("refunded", False),
    ],
)
async def test_the_purge_never_touches_an_order_state(
    state: str, purged: bool, db_session: AsyncSession
) -> None:
    row = await _lapsed(db_session, gift=True, state=state, expired=40 * _DAY)
    kept = _pii(row)
    count = await order_extras.purge_lapsed_gift_checkouts(db_session, now=datetime.now(UTC))
    await db_session.refresh(row)
    assert count == (1 if purged else 0)
    assert _pii(row) == ([None] * 9 if purged else kept)
    assert row.state == state and row.is_gift is True


async def test_the_purge_is_bounded_per_run(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(order_extras, "GIFT_PURGE_BATCH", 2, raising=False)
    for days in (31, 45, 60):
        await _lapsed(db_session, gift=True, state="pending_payment", expired=days * _DAY)
    now = datetime.now(UTC)
    runs = [await order_extras.purge_lapsed_gift_checkouts(db_session, now=now) for _ in range(3)]
    assert runs == [2, 1, 0]
    assert [a.detail for a in await _purge_audits(db_session)] == [
        {"count": 2},
        {"count": 1},
    ]


async def test_the_purge_audit_and_log_hold_a_count_and_nothing_else(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    row = await _lapsed(db_session, gift=True, state="expired", expired=31 * _DAY, note=CANARY)
    row.ship_name = CANARY
    await db_session.commit()
    assert await order_extras.purge_lapsed_gift_checkouts(db_session, now=datetime.now(UTC)) == 1
    (audit,) = await _purge_audits(db_session)
    assert audit.detail == {"count": 1}
    assert audit.target_id is None
    mine = [r for r in caplog.records if r.name == order_extras.__name__]
    assert mine, "the purge logs its count"
    for record in (r for r in caplog.records if r.name != "aiosqlite"):
        text = record.getMessage() + repr(record.args)
        for secret in (CANARY, "Margaret", "Willow", "Happy birthday"):
            assert secret not in text, record.name


async def test_a_failing_purge_never_breaks_the_checkout(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    quiet_jobs: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    await _lapsed(db_session, gift=True, state="pending_payment", expired=31 * _DAY, note=CANARY)

    class _Broken:
        async def execute(self, *a: Any, **kw: Any) -> Any:
            raise OperationalError(
                f"UPDATE … ship_name='{CANARY}'", {"p": CANARY}, Exception(CANARY)
            )

        async def commit(self) -> None:
            return None

        async def rollback(self) -> None:
            return None

    @asynccontextmanager
    async def _factory() -> AsyncIterator[_Broken]:
        yield _Broken()

    monkeypatch.setattr(order_extras, "async_session_factory", _factory, raising=False)
    page = await _shop(db_session, kind="service")
    body = _checkout(page)
    del body["shipping"]
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    warnings = [
        r
        for r in caplog.records
        if r.name == order_extras.__name__ and r.levelno >= logging.WARNING
    ]
    assert len(warnings) == 1
    assert CANARY not in warnings[0].getMessage() + repr(warnings[0].args)
    assert await _purge_audits(db_session) == []
