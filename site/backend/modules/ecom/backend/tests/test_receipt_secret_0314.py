"""BACKLOG-0314 — a receipt send never stores, returns or logs the sending key.

Vendored-instance context, like every module test. The send runs the REAL `send_email` and the
real httpx path against a loopback listener: h11 refuses a key with a stray newline by quoting
it (`Illegal header value b'Bearer <key>'`), and that text used to land in `receipt_error`, in
the resend route's 502 message and in the Workbench.
"""

from __future__ import annotations

import logging
import socket
import threading
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from types import SimpleNamespace

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from core import email as core_email
from core.config import get_settings
from modules.ecom.backend import orders
from modules.ecom.backend.models import EcomTransaction, EcomTransactionLine
from modules.ecom.backend.routes import checkout as ecom_checkout
from modules.ecom.backend.routes import payment as ecom_payment
from modules.ecom.backend.routes.commerce_words import PAID_LINE_NO_RECEIPT
from modules.ecom.backend.shop_words import PAID_LINE_DEFAULT

from .test_checkout import _body, _configure_list, _sellable

ORDERS = "/api/modules/ecom/orders"
CHECKOUT = "/api/modules/ecom/checkout"
LEAKY_KEY = "re_live_AbC123\nxyz"


@pytest.fixture
def local_endpoint(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(8)
    held: list[socket.socket] = []

    def _accept() -> None:
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            held.append(conn)

    threading.Thread(target=_accept, daemon=True).start()
    url = f"http://127.0.0.1:{server.getsockname()[1]}/emails"
    monkeypatch.setattr(core_email, "_RESEND_ENDPOINT", url)
    monkeypatch.setattr(core_email, "_SEND_TIMEOUT_SECONDS", 2.0)
    yield url
    for conn in held:
        conn.close()
    server.close()


def _with_resend(monkeypatch: pytest.MonkeyPatch, *, key: str, sender: str) -> None:
    patched = get_settings().model_copy(
        update={"RESEND_API_KEY": key, "RESEND_FROM_EMAIL": sender, "ORDER_NOTIFY_EMAIL": ""}
    )
    monkeypatch.setattr(ecom_payment, "get_settings", lambda: patched)
    monkeypatch.setattr(ecom_checkout, "get_settings", lambda: patched)


async def _paid_order(db_session: AsyncSession) -> EcomTransaction:
    row = EcomTransaction(
        id=uuid.uuid4(),
        tenant_id="default",
        contact_ref="b@x.co",
        buyer_email="b@x.co",
        normalized_email="b@x.co",
        currency="USD",
        subtotal_cents=1000,
        amount_cents=1000,
        state="paid",
        expires_at=datetime.now(UTC),
    )
    db_session.add(row)
    await db_session.flush()
    db_session.add(
        EcomTransactionLine(
            transaction_id=row.id,
            tenant_id="default",
            page_id=uuid.uuid4(),
            title="Rockstar Woman",
            slug="rockstar-woman",
            sellable_kind="physical_good",
            quantity=1,
            unit_price_cents=1000,
            currency="USD",
        )
    )
    await db_session.commit()
    return row


def _assert_carries_no_key(message: str) -> None:
    for fragment in LEAKY_KEY.split():
        assert fragment not in message, f"key fragment {fragment!r} leaked into {message!r}"
    assert "Bearer" not in message
    assert "Authorization" not in message


async def test_a_newline_key_is_neither_stored_nor_returned_nor_logged(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    local_endpoint: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """AC-2 (red-first): the stored `receipt_error`, the route's message and the log carry
    none of the key's characters."""
    _with_resend(monkeypatch, key=LEAKY_KEY, sender="noreply@example.test")
    row = await _paid_order(db_session)
    caplog.set_level(logging.INFO)

    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    assert res.status_code == 502, res.text
    _assert_carries_no_key(res.text)

    stored = (await editor_client.get(f"{ORDERS}/{row.id}")).json()
    assert stored["receipt_sent_at"] is None
    assert stored["receipt_error"]
    _assert_carries_no_key(stored["receipt_error"])
    _assert_carries_no_key(caplog.text)


def _no_request(monkeypatch: pytest.MonkeyPatch) -> None:
    def _must_not_run(*_a: object, **_k: object) -> None:  # pragma: no cover - the point
        raise AssertionError("a request to Resend was made with no transport configured")

    monkeypatch.setattr(httpx, "post", _must_not_run)


@pytest.mark.parametrize("key,sender", [("", "noreply@example.test"), ("re_test_key", "")])
async def test_no_key_records_not_configured_and_makes_no_request(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    key: str,
    sender: str,
) -> None:
    """AC-1 + AC-3 (owner): the fixed state is stored, the owner reads the fixed notice on the
    row and in the resend refusal, and nothing went over the wire."""
    _with_resend(monkeypatch, key=key, sender=sender)
    _no_request(monkeypatch)
    row = await _paid_order(db_session)

    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    assert res.status_code == 502, res.text
    assert res.json()["error"]["message"] == orders.RECEIPT_NOT_CONFIGURED_NOTICE

    stored = (await editor_client.get(f"{ORDERS}/{row.id}")).json()
    assert stored["receipt_sent_at"] is None
    assert stored["receipt_error"] == orders.RECEIPT_NOT_CONFIGURED
    assert stored["receipt_notice"] == orders.RECEIPT_NOT_CONFIGURED_NOTICE
    for text in (res.text, stored["receipt_error"]):
        assert "Bearer" not in text and "Authorization" not in text


async def test_a_working_key_still_sends_and_shows_no_notice(
    editor_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-4: a configured key goes through the one call site unchanged."""
    _with_resend(monkeypatch, key="re_test_key", sender="noreply@example.test")
    seen: list[str] = []

    def _accept(url: str, **kw: object) -> object:
        headers = kw["headers"]
        assert isinstance(headers, dict)
        seen.append(headers["Authorization"])
        return SimpleNamespace(status_code=200)

    monkeypatch.setattr(httpx, "post", _accept)
    row = await _paid_order(db_session)
    res = await editor_client.post(f"{ORDERS}/{row.id}/resend-receipt")
    assert res.status_code == 200, res.text
    assert seen == ["Bearer re_test_key"]
    assert res.json()["receipt_sent_at"] is not None
    assert res.json()["receipt_error"] is None and res.json()["receipt_notice"] is None


async def test_the_buyer_is_not_told_a_receipt_was_emailed_when_none_can_be(
    anon_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-3 (buyer): no transport, no "emailed" claim — the merchant's line included, since it
    may say the same; with a transport the paid line is today's."""
    await _configure_list(db_session)
    page = await _sellable(db_session, kind="service")

    _with_resend(monkeypatch, key="", sender="")
    bare = await anon_client.post(CHECKOUT, json=_body(page))
    assert bare.status_code == 201, bare.text
    assert bare.json()["receipt_emailed"] is False
    assert bare.json()["paid_line"] == PAID_LINE_NO_RECEIPT
    assert "email" not in PAID_LINE_NO_RECEIPT.lower()

    _with_resend(monkeypatch, key="re_test_key", sender="noreply@example.test")
    sent = await anon_client.post(CHECKOUT, json=_body(page))
    assert sent.status_code == 201, sent.text
    assert sent.json()["receipt_emailed"] is True
    assert sent.json()["paid_line"] == PAID_LINE_DEFAULT
