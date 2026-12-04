"""The demo forgets what its visitors typed (BACKLOG-0576, John 2026-12-02).

Each roll-forward deletes every sandbox sign-up, every order (its lines and holds) and every
recognition token older than the roll, and reports the counts. A shop that is not a demo (a real
list, or a real card processor, or a deploy without the sandbox) is refused and keeps everything.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import core.config
from models import AuditLog, Page
from modules.ecom.backend import authnet, payments
from modules.ecom.backend.models import (
    EcomRecognition,
    EcomTransaction,
    EcomTransactionLine,
    SellableExt,
)
from modules.ecom.backend.tests import test_esp_on_settle_0337 as settle_tests
from modules.email.backend.models import EmailConfig, EmailConsent, EmailMirrorJob
from tests.conftest import make_role_client

PURGE = "/api/modules/ecom/demo/purge"
CHECKOUT = "/api/modules/ecom/checkout"
PURGED = (EcomTransaction, EcomTransactionLine, EmailMirrorJob, EmailConsent, EcomRecognition)
inline_keys = settle_tests.inline_keys
pushes = settle_tests.pushes


def _deploy(monkeypatch: pytest.MonkeyPatch, *, sandbox_list: bool, authnet_env: str) -> None:
    on = core.config.get_settings().model_copy(
        update={"EMAIL_LIST_PROVIDER": "sandbox" if sandbox_list else ""}
    )
    monkeypatch.setattr(core.config, "get_settings", lambda: on)
    if authnet_env:
        monkeypatch.setenv("AUTHNET_ENV", authnet_env)
    else:
        monkeypatch.delenv("AUTHNET_ENV", raising=False)


async def _shop(db: AsyncSession, provider: str) -> Page:
    db.add(EmailConfig(tenant_id="default", provider=provider, default_list_ref=provider))
    page = Page(slug=f"night-{uuid.uuid4().hex[:8]}", title="A night", status="published")
    db.add(page)
    await db.flush()
    db.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="service",
            price_cents=3500,
            currency="USD",
            bookable="offered",
        )
    )
    await db.commit()
    return page


async def _order(client: AsyncClient, page: Page, email: str, version: str | None) -> str:
    body: dict[str, Any] = {
        "email": email,
        "lines": [{"page_id": str(page.id), "quantity": 1}],
    }
    if version:
        body["consent_version"] = version
    res = await client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    return str(res.json()["transaction_id"])


async def _count(db: AsyncSession, model: Any) -> int:
    return int((await db.execute(select(func.count()).select_from(model))).scalar_one())


async def test_the_roll_deletes_every_signup_order_and_hold_and_says_how_many(
    anon_client: AsyncClient,
    admin_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    page = await _shop(db_session, "sandbox")
    paid_id = await _order(anon_client, page, "paid@example.test", "checkout-sandbox-v2")
    await _order(anon_client, page, "holding@example.test", "checkout-sandbox-v2")  # a live hold

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{paid_id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    db_session.add(
        EcomRecognition(
            token_hash=uuid.uuid4().hex,
            tenant_id="default",
            expires_at=datetime.now(UTC) + timedelta(days=30),
        )
    )
    await db_session.commit()
    seeded = {
        m.__name__: await _count(db_session, m)
        for m in PURGED
    }
    assert seeded == {
        "EcomTransaction": 2,
        "EcomTransactionLine": 2,
        "EmailMirrorJob": 1,
        "EmailConsent": 1,
        "EcomRecognition": 1,
    }

    res = await admin_client.post(PURGE)
    assert res.status_code == 200, res.text
    body = res.json()
    assert (body["sandbox_signups"], body["orders"], body["recognitions"]) == (1, 2, 1)
    for model in PURGED:
        assert await _count(db_session, model) == 0, model.__name__
    audit = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "ecom.demo_purge"))
    ).scalar_one()
    assert audit.detail == {"sandbox_signups": 1, "sandbox_jobs": 1, "orders": 2, "recognitions": 1}
    # The page sells again: nothing the purge touched was the catalogue.
    assert await _count(db_session, SellableExt) == 1


@pytest.mark.parametrize(
    ("sandbox_list", "provider", "authnet_env"),
    [
        (False, "kit", "sandbox"),  # a client shop: no sandbox on the deploy
        (True, "kit", "sandbox"),  # the deploy allows it, the site chose a real list
        (True, "sandbox", "production"),  # a real card processor
        (True, "sandbox", ""),  # the mode unstated: refused, never assumed
    ],
)
async def test_a_shop_that_is_not_a_demo_keeps_its_orders(
    anon_client: AsyncClient,
    admin_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    sandbox_list: bool,
    provider: str,
    authnet_env: str,
) -> None:
    _deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    page = await _shop(db_session, provider)
    version = "checkout-sandbox-v2" if provider == "sandbox" else "checkout-v2"
    await _order(anon_client, page, "real@example.test", version)
    _deploy(monkeypatch, sandbox_list=sandbox_list, authnet_env=authnet_env)

    res = await admin_client.post(PURGE)
    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "NOT_A_DEMO_SHOP"
    assert await _count(db_session, EcomTransaction) == 1
    assert await _count(db_session, EcomTransactionLine) == 1


async def test_an_editor_may_not_purge(
    anon_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    await _shop(db_session, "sandbox")
    editor = await make_role_client(db_session, "editor", "editor-0576@example.test")
    res = await editor.post(PURGE)
    assert res.status_code == 403, res.text


async def test_the_purge_counts_the_consent_rows_and_the_jobs_apart(
    anon_client: AsyncClient,
    admin_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BACKLOG-0587: a sign-up is the consent row; its job is the handoff. A consent with no job
    (a retried or dropped handoff) is still a sign-up deleted, so the two are counted apart, in
    the response and the audit row."""
    _deploy(monkeypatch, sandbox_list=True, authnet_env="sandbox")
    page = await _shop(db_session, "sandbox")
    paid_id = await _order(anon_client, page, "one@example.test", "checkout-sandbox-v2")

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000010", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    paid = await anon_client.post(  # the paid order records a consent and its job
        f"/api/modules/ecom/transactions/{paid_id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    now = datetime.now(UTC)
    db_session.add(
        EmailConsent(
            tenant_id="default",
            contact_ref="sandbox:two",
            email="two@example.test",
            normalized_email="two@example.test",
            consent=True,
            consent_text="Send me the nights.",
            consent_version="checkout-sandbox-v2",
            provider="sandbox",
            list_ref="sandbox",
            source_surface="signup",
            occurred_at=now - timedelta(minutes=1),
            created_at=now - timedelta(minutes=1),
        )
    )
    await db_session.commit()
    seeded = (await _count(db_session, EmailConsent), await _count(db_session, EmailMirrorJob))
    assert seeded == (2, 1)

    res = await admin_client.post(PURGE)
    assert res.status_code == 200, res.text
    body = res.json()
    assert (body["sandbox_signups"], body["sandbox_jobs"]) == (2, 1)
    audit = (
        await db_session.execute(select(AuditLog).where(AuditLog.action == "ecom.demo_purge"))
    ).scalar_one()
    assert audit.detail is not None
    assert audit.detail["sandbox_signups"] == 2
    assert audit.detail["sandbox_jobs"] == 1
