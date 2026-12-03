"""BACKLOG-0324 — the buyer's note: normalised and capped on the server, stored once at checkout,
read first by the owner on every surface where the order is worked, and absent from every place
Orly ruled it must never go (the ESP, `audit_log`, application logs, the shipping CSV).

Vendored-instance context, like every module test. The order fixtures are 0323's, so both stories
build orders the same way. AC-4 (portability) is `test_portability.py`'s ecom19 pair (S0).
"""

from __future__ import annotations

import csv
import io
import json
import logging
import re
import uuid
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from models import AuditLog, Page
from modules.ecom.backend import authnet, orders, payments
from modules.ecom.backend.models import EcomTransaction, SellableExt
from modules.ecom.backend.order_extras import clean_buyer_text
from modules.ecom.backend.schemas import CheckoutIn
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
from modules.email.backend.models import EmailConfig, EmailConsent, EmailMirrorJob
from tests.conftest import make_role_client

CHECKOUT = "/api/modules/ecom/checkout"
CANARY = "ESP-CANARY-0324"
HOSTILE = "<script>alert(1)</script>\nsecond line"
SHIP = {
    "name": "Ann Lee",
    "line1": "12 Elm St",
    "city": "Dayton",
    "region": "OH",
    "postal_code": "45402",
    "country": "US",
}


@pytest.fixture
def inline_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A complete in-page credential set. Fake values — never a real key in a repo."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "SECRET-TRANSACTION-KEY")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")


async def _shop(db: AsyncSession, kind: str = "physical_good") -> Page:
    db.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    page = Page(slug=f"note-{uuid.uuid4().hex[:8]}", title="Calm Tea", status="published")
    db.add(page)
    await db.flush()
    extra: dict[str, Any] = (
        {"inventory_units": 10} if kind == "physical_good" else {"bookable": "offered"}
    )
    db.add(
        SellableExt(page_id=page.id, sellable_kind=kind, price_cents=1600, currency="USD", **extra)
    )
    await db.commit()
    return page


def _checkout(page: Page, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(page.id), "quantity": 1}],
        "shipping": SHIP,
        "consent_version": "checkout-v2",  # ecom22: the page showed the general consent
    }
    body.update(over)
    return body


async def _txn(db: AsyncSession) -> EcomTransaction:
    return (await db.execute(select(EcomTransaction))).scalars().one()


async def _noted(db: AsyncSession, note: str | None, **kw: Any) -> EcomTransaction:
    row = await _order(db, **kw)
    row.buyer_note = note
    await db.commit()
    return row


# --- AC-1: checkout stores the note, normalised; no note is NULL ---------------------------------


async def test_checkout_stores_the_note_as_normalised(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, note="  Leave it\r\nwith Ann  "))
    assert res.status_code == 201, res.text
    assert (await _txn(db_session)).buyer_note == "Leave it\nwith Ann"
    assert "note" not in res.json() and "Leave it" not in res.text


@pytest.mark.parametrize("over", [{}, {"note": None}, {"note": ""}, {"note": " \r\n\t "}])
async def test_no_note_or_a_blank_one_is_null(
    over: dict[str, Any], anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session, kind="service")
    body = _checkout(page, **over)
    del body["shipping"]
    res = await anon_client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    assert (await _txn(db_session)).buyer_note is None


# --- AC-2: normalisation, then the cap -----------------------------------------------------------


@pytest.mark.parametrize(
    "typed,stored",
    [
        ("a\r\nb\rc", "a\nb\nc"),
        ("\x00\x07x\x1b", "x"),
        ("‮evil", "evil"),
        ("‪‫‬‭⁦⁧⁨⁩ok", "ok"),
        ("tab\there", "tab here"),  # 0331, Orly review #4: a tab is one space
        ("  \n ", None),
        ("line one\n\nline three", "line one\n\nline three"),
        ("Zoë Ångström — 東京 ✓", "Zoë Ångström — 東京 ✓"),
    ],
)
def test_the_note_is_normalised_before_it_is_stored(typed: str, stored: str | None) -> None:
    assert clean_buyer_text(typed, max_chars=500) == stored
    assert _validated(typed) == stored


def _validated(note: str) -> str | None:
    body = CheckoutIn.model_validate(
        {"email": "a@example.com", "lines": [{"page_id": str(uuid.uuid4()), "quantity": 1}],
         "note": note}
    )  # fmt: skip
    return body.note


def test_the_cap_is_counted_after_normalisation() -> None:
    assert _validated("x" * 500) == "x" * 500
    # 500 characters plus CRs and controls that normalisation removes: still 500, still accepted.
    typed = "x" * 250 + "\r\n" * 3 + "x" * 247 + "\x00" * 40
    assert _validated(typed) == "x" * 250 + "\n\n\n" + "x" * 247
    with pytest.raises(ValueError, match="500"):
        clean_buyer_text("x" * 501, max_chars=500)


async def test_501_characters_is_a_422_naming_the_note(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    page = await _shop(db_session)
    res = await anon_client.post(CHECKOUT, json=_checkout(page, note="x" * 501))
    assert res.status_code == 422, res.text
    assert res.json()["detail"][0]["loc"] == ["body", "note"]
    assert (await db_session.execute(select(EcomTransaction))).scalars().first() is None
    ok = await anon_client.post(CHECKOUT, json=_checkout(page, note="y" * 500))
    assert ok.status_code == 201, ok.text


# --- AC-3: nothing after checkout writes it ------------------------------------------------------


async def test_fulfil_and_refund_leave_the_note(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    row = await _noted(db_session, HOSTILE, at=_at("2026-09-20"), ship=ANN)
    fulfil = await editor_client.post(f"{ORDERS}/{row.id}/fulfil", json={"note": "USPS 9400"})
    assert fulfil.status_code == 200, fulfil.text
    assert fulfil.json()["buyer_note"] == HOSTILE
    refund = await editor_client.post(f"{ORDERS}/{row.id}/refund", json={"note": "damaged"})
    assert refund.status_code == 200, refund.text
    await db_session.refresh(row)
    assert row.buyer_note == HOSTILE and refund.json()["buyer_note"] == HOSTILE


def test_only_checkout_writes_the_note() -> None:
    """Structural: no route but checkout assigns `buyer_note` (the bundle importer restores it).
    The one other writer is 0325's purge of lapsed gift checkouts, which only ever writes NULL."""
    backend = Path(__file__).resolve().parents[1]
    writes = re.compile(r"\bbuyer_note\s*=(?!=)")
    writers = {
        str(p.relative_to(backend))
        for p in backend.rglob("*.py")
        if "tests" not in p.parts and "migrations" not in p.parts
        and writes.search(p.read_text(encoding="utf-8"))
    }  # fmt: skip
    assert writers == {"routes/checkout.py", "order_extras.py"}, writers


# --- AC-5: the filter, and the read ------------------------------------------------------------


async def test_has_note_narrows_the_list_and_both_csvs(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    noted = await _noted(db_session, "ring twice", at=_at("2026-09-20"), ship=ANN)
    await _order(db_session, at=_at("2026-09-21"), ship=ANN)
    shipped = await _noted(
        db_session, "for the 14th", at=_at("2026-09-10"), ship=ANN, state="fulfilled"
    )
    res = await editor_client.get(ORDERS, params={"has_note": 1})
    assert res.status_code == 200, res.text
    assert set(_ids(res.json())) == {str(noted.id), str(shipped.id)}
    assert res.json()["total"] == 2
    item = next(o for o in res.json()["items"] if o["id"] == str(noted.id))
    assert item["buyer_note"] == "ring twice"
    # It combines with state, q and the dates.
    combos: list[tuple[dict[str, Any], set[str]]] = [
        ({"state": "paid"}, {str(noted.id)}),
        ({"state": "fulfilled"}, {str(shipped.id)}),
        ({"q": "dayton"}, {str(noted.id), str(shipped.id)}),
        ({"placed_to": "2026-09-15"}, {str(shipped.id)}),
        ({"state": "refunded"}, set()),
    ]
    for params, expect in combos:
        got = (await editor_client.get(ORDERS, params={"has_note": 1, **params})).json()
        assert set(_ids(got)) == expect and got["total"] == len(expect), params
    assert (await editor_client.get(ORDERS, params={"has_note": 0})).json()["total"] == 3
    numbers = {orders.order_number(noted), orders.order_number(shipped)}
    books = _rows((await editor_client.get(BOOKS_CSV, params={"has_note": 1})).text)
    assert {r["order"] for r in books} == numbers
    ship = _rows((await editor_client.get(SHIPPING_CSV, params={"has_note": 1})).content.decode())
    assert {r["Order ID"] for r in ship} == numbers
    one = (await editor_client.get(f"{ORDERS}/{noted.id}")).json()
    assert one["buyer_note"] == "ring twice"


# --- AC-6: the receipt -------------------------------------------------------------------------


def _row(note: str | None) -> EcomTransaction:
    return EcomTransaction(
        id=uuid.UUID("5e442b70-0000-4000-8000-000000000001"),
        buyer_email="buyer@example.com",
        currency="USD",
        subtotal_cents=1600,
        discount_cents=0,
        shipping_cents=0,
        shipping_waived=False,
        tax_cents=0,
        amount_cents=1600,
        buyer_note=note,
        **{k: v for k, v in ANN.items()},
    )


def test_the_receipt_text_ends_with_the_note_before_the_reply_line() -> None:
    text = orders.render_receipt_text(_row(HOSTILE), [], "Calm Shop")
    tail = text.split("\n")[-5:]
    assert tail == [
        "Your note to us:",
        "<script>alert(1)</script>",
        "second line",
        "",
        "Reply to this message if anything is wrong.",
    ]
    assert text.index("Total:") < text.index("Your note to us:")
    assert "Your note to us" not in orders.render_receipt_text(_row(None), [], "Calm Shop")


def test_the_receipt_html_escapes_first_and_breaks_lines_after() -> None:
    html = orders.render_receipt_html(_row(HOSTILE), [], "Calm Shop")
    assert "<script>" not in html
    assert "Your note to us:<br>&lt;script&gt;alert(1)&lt;/script&gt;<br>second line" in html
    # A `<br>` the BUYER typed is text, not a break: escaping ran before the line breaks.
    typed = orders.render_receipt_html(_row("a<br>b"), [], "Calm Shop")
    assert "a&lt;br&gt;b" in typed
    assert "Your note to us" not in orders.render_receipt_html(_row(None), [], "Calm Shop")


# --- AC-7: the merchant's notification ---------------------------------------------------------


def test_the_merchant_reads_the_note_directly_under_the_order_line() -> None:
    text = orders.render_merchant_text(_row(HOSTILE), [], "Calm Shop", "https://x/o")
    lines = text.split("\n")
    assert lines[0].startswith("New order on Calm Shop: ")
    # One line: a note's own line breaks cannot draw a fake "From:" into the owner's email.
    assert lines[1] == "Note from the buyer: <script>alert(1)</script> / second line"
    assert lines.index("From: buyer@example.com") > 1
    spoof = orders.render_merchant_text(
        _row("hi\n\nFrom: boss@example.com"), [], "Calm Shop", "https://x/o"
    )
    assert spoof.count("\nFrom: ") == 1
    plain = orders.render_merchant_text(_row(None), [], "Calm Shop", "https://x/o")
    assert "Note from the buyer" not in plain


def test_the_merchant_html_stays_escaped_pre(monkeypatch: pytest.MonkeyPatch) -> None:
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(orders, "send_email", lambda settings, **kw: sent.append(kw))
    outcome = orders.send_receipt(
        get_settings(),
        row=_row(HOSTILE),
        lines=[],
        site_name="Calm Shop",
        merchant_to="owner@example.com",
        order_url="https://x/o",
    )
    assert outcome.sent
    merchant = next(m for m in sent if m["to"] == "owner@example.com")
    assert merchant["html"].startswith("<pre")
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in merchant["html"]
    assert "<script>" not in merchant["html"]


# --- AC-8: the books CSV carries it last; the shipping CSV never ------------------------------


async def test_the_books_csv_appends_the_note_defused_and_flattened(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    cmd = await _noted(db_session, "=cmd|' /C calc'!A0", at=_at("2026-09-20"), ship=ANN)
    two = await _noted(db_session, "line one\nline two", at=_at("2026-09-21"), ship=ANN)
    await _order(db_session, at=_at("2026-09-22"), ship=ANN)
    res = await editor_client.get(BOOKS_CSV)
    reader = list(csv.reader(io.StringIO(res.text)))
    header = reader[0]
    width = len(BOOKS_HEADER)
    assert header[:width] == BOOKS_HEADER, "every earlier column keeps its name and place"
    assert header[width] == "buyer_note"
    notes = {r[0]: r[width] for r in reader[1:]}
    assert notes[orders.order_number(cmd)] == "'=cmd|' /C calc'!A0"
    assert notes[orders.order_number(two)] == "line one / line two"
    assert sorted(notes.values())[0] == ""
    ship = (await editor_client.get(SHIPPING_CSV)).content.decode("utf-8").lstrip("﻿")
    first = ship.split("\r\n")[0]
    assert "note" not in first.lower(), first
    assert "line one" not in ship and "cmd|" not in ship


# --- AC-9 / AC-10: where it must never go (Orly O-3, O-5) --------------------------------------


def _blob(obj: Any) -> str:
    cols = obj.__table__.columns
    return json.dumps({c.key: getattr(obj, c.key) for c in cols}, default=str)


async def test_the_canary_never_reaches_the_esp_the_audit_log_or_a_log(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    import modules.ecom.backend.esp_capture as esp_capture  # BACKLOG-0337: the push is at settle

    delivered: list[uuid.UUID] = []

    async def _deliver(job_id: uuid.UUID) -> None:
        delivered.append(job_id)

    monkeypatch.setattr(esp_capture, "deliver_mirror_job", _deliver)
    import modules.ecom.backend.routes.payment as payment_route

    async def _receipt(transaction_id: uuid.UUID) -> None:
        # The post-response job opens the app's own session factory; the test's session stands in.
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

    page = await _shop(db_session)
    created = await anon_client.post(
        CHECKOUT, json=_checkout(page, note=f"Is this safe? {CANARY}", remember_me=True)
    )
    assert created.status_code == 201, created.text
    txn = await _txn(db_session)
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    await db_session.refresh(txn)
    # Positive controls: the canary was live in the order and reached the buyer's own receipt.
    assert txn.state == "paid" and txn.buyer_note == f"Is this safe? {CANARY}"
    assert any(CANARY in m["text"] for m in sent if m["to"] == "buyer@example.com")

    jobs = (await db_session.execute(select(EmailMirrorJob))).scalars().all()
    consents = (await db_session.execute(select(EmailConsent))).scalars().all()
    assert jobs and consents and delivered == [jobs[0].id]
    for row in [*jobs, *consents]:
        assert CANARY not in _blob(row), type(row).__name__
    audit = (await db_session.execute(select(AuditLog))).scalars().all()
    assert {a.action for a in audit} >= {"order.created"}
    for a in audit:
        assert CANARY not in json.dumps(a.detail, default=str), a.action
    # `aiosqlite` is the SQLite TEST driver tracing every statement with its parameters at DEBUG;
    # an instance runs asyncpg, which logs no statements. Every other logger is held to it.
    for record in (r for r in caplog.records if r.name != "aiosqlite"):
        assert CANARY not in record.getMessage(), record.name
        assert CANARY not in repr(record.args), record.name
    for res in (created, paid):
        assert CANARY not in res.text
    for url in ("/recognition", "/storefront", "/sellables"):
        public = await anon_client.get(f"/api/modules/ecom{url}")
        assert public.status_code < 500, (url, public.text)
        assert CANARY not in public.text and "buyer_note" not in public.text, url


async def test_an_author_never_reads_a_note(
    db_session: AsyncSession, anon_client: AsyncClient
) -> None:
    row = await _noted(db_session, CANARY, at=_at("2026-09-20"), ship=ANN)
    author = await make_role_client(
        db_session, role="author", email=f"author-{uuid.uuid4().hex[:8]}@test.example"
    )
    for url in (f"{ORDERS}?has_note=1", f"{ORDERS}/{row.id}", f"{BOOKS_CSV}?has_note=1"):
        res = await author.get(url)
        assert res.status_code == 403 and CANARY not in res.text, url
