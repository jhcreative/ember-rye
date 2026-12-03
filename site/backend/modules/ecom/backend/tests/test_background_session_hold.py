"""No payment-path background job runs while its request still holds a pool connection.

Orly, 2026-09-24 (BACKLOG-0243 AC-3 items 3 and 4). On the installed FastAPI, a `yield`
dependency's teardown — `get_session`'s commit — runs AFTER the response's background tasks. So a
job that opens its own session (the receipt, the ESP mirror) overlaps whatever transaction the
request left open. Two connections per request is the hold-and-wait that deadlocked the pool in
0236 and 0243. These tests record, at the moment each job starts, whether any request session is
still in a transaction. `False` everywhere means the route committed last and touched nothing
after, which is what makes the job safe today without the framework-wide fix.
"""

from __future__ import annotations

import uuid
from typing import cast

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import authnet, esp_capture, payments
from modules.ecom.backend.routes import payment as ecom_payment
from modules.ecom.backend.tests.test_coupons import CHECKOUT, _body, _coupon, _good, _shop, _tiers
from modules.ecom.backend.tests.test_payment import (
    WEBHOOK,
    _paid_up_cart,
    _signed,
    configured_keys,  # noqa: F401 — fixture re-export
    inline_keys,  # noqa: F401 — fixture re-export
)
from tests.conftest import (  # noqa: F401 — fixture re-export
    recorded_sessions,  # core tests/ resolves only in the vendored layout
)


def _probe_jobs(
    monkeypatch: pytest.MonkeyPatch, recorded: list[AsyncSession]
) -> dict[str, list[bool]]:
    """Replace the two background jobs with probes that record the request sessions' state."""
    held: dict[str, list[bool]] = {"receipt": [], "mirror": []}

    async def _receipt(_transaction_id: uuid.UUID) -> None:
        held["receipt"] += [s.in_transaction() for s in recorded]

    async def _mirror(_job_id: uuid.UUID) -> None:
        held["mirror"] += [s.in_transaction() for s in recorded]

    # Patched where they are LOOKED UP (BACKLOG-0233 moved them out of router.py).
    monkeypatch.setattr(ecom_payment, "send_receipt_job", _receipt)
    monkeypatch.setattr(esp_capture, "deliver_mirror_job", _mirror)  # BACKLOG-0337: at settle
    return held


async def test_a_free_checkout_releases_its_connection_before_its_jobs(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _shop(db_session)
    await _tiers(db_session, 700, 1200, 1800)
    await _coupon(db_session, code="FREEBIE", kind="percent", value=10_000, free_shipping=True)
    good = await _good(db_session)
    held = _probe_jobs(monkeypatch, recorded_sessions)

    res = await anon_client.post(CHECKOUT, json=_body(good, 1, "freebie"))

    assert res.status_code == 201, res.text
    assert res.json()["state"] == "paid"
    assert held["receipt"] and not any(held["receipt"])
    assert held["mirror"] and not any(held["mirror"])


async def test_a_card_charge_releases_its_connection_before_the_receipt(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _paid_up_cart(db_session, anon_client)

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True,
            provider_ref="60000000009",
            amount_cents=cast(int, kwargs["amount_cents"]),
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    held = _probe_jobs(monkeypatch, recorded_sessions)

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )

    assert res.status_code == 200, res.text
    assert held["receipt"] and not any(held["receipt"])


@pytest.mark.parametrize("path", ["webhook", "confirm"])
async def test_a_settle_releases_its_connection_before_the_receipt(
    path: str,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _paid_up_cart(db_session, anon_client)

    async def _details(transaction_id: str) -> dict[str, object]:
        return {
            "transactionStatus": "capturedPendingSettlement",
            "settleAmount": "25.00",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    held = _probe_jobs(monkeypatch, recorded_sessions)

    if path == "webhook":
        raw, sig = _signed(
            {"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}}, configured_keys
        )
        res = await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
        assert res.status_code == 204, res.text
    else:
        res = await anon_client.post(
            f"/api/modules/ecom/transactions/{txn.id}/confirm",
            params={"provider_transaction_id": "60000000001"},
        )
        assert res.status_code == 200, res.text
        assert res.json()["state"] == "paid"

    assert held["receipt"] and not any(held["receipt"])
