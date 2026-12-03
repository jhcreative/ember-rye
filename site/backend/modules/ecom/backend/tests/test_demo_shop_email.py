"""A demo shop's email, end to end (John, 2026-12-01): the sandbox list and the buyer receipt.

Checkout still requires a customer list (EMAIL_LIST_NOT_CONFIGURED stays). A demo meets that rule
with the SANDBOX list, chosen by explicit deploy configuration, which records the paid buyer on
the site and calls nothing. ECOM_BUYER_RECEIPT=false keeps the visitor's typed address unmailed
while the merchant's copy still goes; every page that would promise a receipt reads the same
answer, `orders.buyer_receipt_on`.
"""

from __future__ import annotations

import socket
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.config
from core.config import get_settings
from models import Page
from modules.ecom.backend import authnet, orders, payments
from modules.ecom.backend.models import EcomTransaction, SellableExt
from modules.ecom.backend.routes import inpage_payment as ecom_inpage
from modules.ecom.backend.tests import test_esp_on_settle_0337 as settle_tests
from modules.ecom.backend.tests.test_orders import _paid_with_lines
from modules.email.backend import registry
from modules.email.backend.models import EmailConfig, EmailMirrorJob
from modules.email.backend.sandbox import SANDBOX_LIST, SANDBOX_REF

CHECKOUT = "/api/modules/ecom/checkout"
inline_keys = settle_tests.inline_keys
pushes = settle_tests.pushes


def _settings(**update: object) -> Any:
    return get_settings().model_copy(update=update)


# --- ECOM_BUYER_RECEIPT -----------------------------------------------------------------------


def _sent_to(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    to: list[str] = []
    monkeypatch.setattr(orders, "send_email", lambda _s, **kw: to.append(str(kw["to"])))
    return to


@pytest.mark.parametrize(
    ("on", "expected_to", "sent", "error"),
    [
        (True, ["b@x.co", "owner@example.test"], True, None),
        (False, ["owner@example.test"], False, orders.RECEIPT_OFF),
    ],
)
def test_the_buyer_receipt_follows_the_setting_and_the_merchant_copy_always_goes(
    monkeypatch: pytest.MonkeyPatch, on: bool, expected_to: list[str], sent: bool, error: str | None
) -> None:
    to = _sent_to(monkeypatch)
    row, lines = _paid_with_lines()
    outcome = orders.send_receipt(
        _settings(ECOM_BUYER_RECEIPT=on),
        row=row,
        lines=lines,
        site_name="Ember & Rye",
        merchant_to="owner@example.test",
        order_url="https://example.test/workbench/orders/1",
    )
    assert to == expected_to
    assert (outcome.sent, outcome.error, outcome.merchant_error) == (sent, error, None)


def test_the_default_keeps_client_sites_unchanged() -> None:
    assert get_settings().ECOM_BUYER_RECEIPT is True


def test_no_page_promises_a_receipt_the_shop_will_not_send() -> None:
    keyed = {"RESEND_API_KEY": "re_test", "RESEND_FROM_EMAIL": "shop@example.test"}
    assert orders.buyer_receipt_on(_settings(ECOM_BUYER_RECEIPT=True, **keyed)) is True
    assert orders.buyer_receipt_on(_settings(ECOM_BUYER_RECEIPT=False, **keyed)) is False
    assert orders.buyer_receipt_on(_settings(ECOM_BUYER_RECEIPT=True, RESEND_API_KEY="")) is False


async def test_the_payment_config_tells_the_email_step(
    anon_client: AsyncClient, inline_keys: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    keyed = {"RESEND_API_KEY": "re_test", "RESEND_FROM_EMAIL": "shop@example.test"}
    for on in (True, False):
        monkeypatch.setattr(
            ecom_inpage, "get_settings", lambda on=on: _settings(ECOM_BUYER_RECEIPT=on, **keyed)
        )
        res = await anon_client.get("/api/modules/ecom/payments/config")
        assert res.status_code == 200, res.text
        assert res.json()["receipt_emailed"] is on


# --- the SANDBOX list ------------------------------------------------------------------------


@pytest.fixture
def sandbox_on(monkeypatch: pytest.MonkeyPatch) -> None:
    on = _settings(EMAIL_LIST_PROVIDER="sandbox")
    monkeypatch.setattr(core.config, "get_settings", lambda: on)


async def _sandbox_shop(db: AsyncSession) -> Page:
    db.add(EmailConfig(tenant_id="default", provider="sandbox", default_list_ref=SANDBOX_LIST))
    page = Page(slug=f"night-{uuid.uuid4().hex[:8]}", title="A night", status="published")
    db.add(page)
    await db.flush()
    db.add(
        SellableExt(
            page_id=page.id, sellable_kind="service", price_cents=3500, currency="USD",
            bookable="offered",
        )
    )
    await db.commit()
    return page


async def test_checkout_passes_and_the_paid_buyer_is_recorded_here_with_nothing_sent(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    sandbox_on: None,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = await _sandbox_shop(db_session)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "visitor@example.test",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "consent_version": "checkout-sandbox-v2",  # what the sandbox shop's page shows
        },
    )
    assert res.status_code == 201, res.text  # the list rule holds, and the sandbox meets it
    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text

    job = (await db_session.execute(select(EmailMirrorJob))).scalars().one()
    assert (job.provider, job.list_ref, job.normalized_email) == (
        "sandbox", SANDBOX_LIST, "visitor@example.test",
    )
    assert pushes == [job.id]

    # The push itself, with every socket refused: recorded on the site, nothing out.
    def _refuse(*_a: object, **_k: object) -> None:
        raise AssertionError("the sandbox opened a network socket")

    monkeypatch.setattr(socket, "socket", _refuse)
    monkeypatch.setattr(socket, "create_connection", _refuse)
    done = await registry.run_job(db_session, job)
    assert (done.state, done.provider_ref) == ("sent", SANDBOX_REF)

