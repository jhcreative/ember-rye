"""The payment path's strict limits (BACKLOG-0239, threat model T-D8).

Vendored-instance context, same as the rest of this package.

WHAT THESE DEFEND. The webhook and the confirm route are the two unauthenticated doors on the
payment path, and each REJECTED call there writes an `audit_log` row: a bad webhook signature,
or (since v0.9.95's replay fix) a confirm naming another order's payment. That evidence is
right to keep, and without a limit it is an anonymous, unbounded write into a table that is
never purged. These tests pin three things: a flood stops at a stated budget with an honest
`Retry-After`; the flood leaves ONE row per window, not one per refused request; and a genuine,
correctly signed Authorize.net delivery is never refused by the flood budget.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.rate_limit import payment_confirm_limiter, payment_webhook_limiter
from models import AuditLog

WEBHOOK = "/api/modules/ecom/payments/webhook"
SIGNATURE_KEY = "0123456789ABCDEF"
ATTACKER = {"X-Forwarded-For": "203.0.113.66"}


@pytest.fixture
def signature_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", SIGNATURE_KEY)


async def _rows(session: AsyncSession, action: str) -> list[AuditLog]:
    result = await session.execute(select(AuditLog).where(AuditLog.action == action))
    return list(result.scalars().all())


def _signed(body: dict[str, object]) -> tuple[bytes, str]:
    raw = json.dumps(body).encode()
    mac = hmac.new(SIGNATURE_KEY.encode(), raw, hashlib.sha512).hexdigest()
    return raw, f"sha512={mac}"


async def _forged(client: AsyncClient, headers: dict[str, str]) -> int:
    res = await client.post(
        WEBHOOK, content=b'{"payload":{}}', headers={"X-ANET-Signature": "sha512=00", **headers}
    )
    return res.status_code


async def test_a_forged_webhook_flood_stops_at_the_budget_with_an_honest_retry_after(
    anon_client: AsyncClient, db_session: AsyncSession, signature_key: None
) -> None:
    budget = payment_webhook_limiter._max_requests
    for _ in range(budget):
        assert await _forged(anon_client, ATTACKER) == 401

    res = await anon_client.post(
        WEBHOOK, content=b"{}", headers={"X-ANET-Signature": "sha512=00", **ATTACKER}
    )
    assert res.status_code == 429
    assert res.json()["error"]["code"] == "RATE_LIMITED"
    assert res.headers["Retry-After"] == str(int(payment_webhook_limiter.window_seconds))

    assert len(await _rows(db_session, "payment.webhook_rejected")) == budget


async def test_a_flood_leaves_one_row_per_window_not_one_per_refusal(
    anon_client: AsyncClient, db_session: AsyncSession, signature_key: None
) -> None:
    budget = payment_webhook_limiter._max_requests
    for _ in range(budget + 25):
        await _forged(anon_client, ATTACKER)

    notices = await _rows(db_session, "payment.rate_limited")
    assert len(notices) == 1, "the refusal must not itself become the unbounded write"
    assert (notices[0].detail or {}) == {"route": "webhook"}
    assert notices[0].actor_ip == "203.0.113.66"
    assert len(await _rows(db_session, "payment.webhook_rejected")) == budget


async def test_a_genuine_signed_webhook_is_never_refused_by_the_flood_budget(
    anon_client: AsyncClient, db_session: AsyncSession, signature_key: None
) -> None:
    """Authorize.net's own deliveries share whatever address the flood came from as far as we
    can tell; only calls that FAIL their signature spend the budget, so a real settlement still
    lands after the budget is gone."""
    for _ in range(payment_webhook_limiter._max_requests + 3):
        await _forged(anon_client, ATTACKER)

    raw, sig = _signed({"payload": {"id": "600", "invoiceNumber": "0" * 20}})
    res = await anon_client.post(
        WEBHOOK, content=raw, headers={"X-ANET-Signature": sig, **ATTACKER}
    )
    assert res.status_code == 204


async def test_confirm_is_limited_per_visitor_before_any_lookup(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    budget = payment_confirm_limiter._max_requests
    url = f"/api/modules/ecom/transactions/{uuid.uuid4()}/confirm"
    params = {"provider_transaction_id": "1"}
    for _ in range(budget):
        res = await anon_client.post(url, params=params, headers=ATTACKER)
        assert res.status_code == 404

    res = await anon_client.post(url, params=params, headers=ATTACKER)
    assert res.status_code == 429
    assert res.headers["Retry-After"] == str(int(payment_confirm_limiter.window_seconds))
    notices = await _rows(db_session, "payment.rate_limited")
    assert [(n.detail or {}).get("route") for n in notices] == ["confirm"]

    other = await anon_client.post(url, params=params, headers={"X-Forwarded-For": "198.51.100.7"})
    assert other.status_code == 404, "another visitor has their own budget"


async def test_ipv6_rotation_inside_one_64_shares_the_confirm_budget(
    anon_client: AsyncClient,
) -> None:
    url = f"/api/modules/ecom/transactions/{uuid.uuid4()}/confirm"
    params = {"provider_transaction_id": "1"}
    for i in range(payment_confirm_limiter._max_requests):
        await anon_client.post(
            url, params=params, headers={"X-Forwarded-For": f"2001:db8::{i + 1}"}
        )

    res = await anon_client.post(
        url, params=params, headers={"X-Forwarded-For": "2001:db8::ffff:1"}
    )
    assert res.status_code == 429
