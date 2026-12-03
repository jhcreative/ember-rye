"""The buyer reaches the ESP when they PAY, never when they start a checkout (BACKLOG-0337).

THE DEFECT. `create_checkout` enqueued the buyer into the shop's checkout form inside the write
that records an UNPAID transaction, and pushed it to the provider after the response. A buyer
who typed an email, saw the total and walked away was added to Kit's checkout form, and Kit's
double-opt-in email ("join our VIP customer list") arrived for an order that never existed.
John received one on rockstarblends.com, 2026-10-03. The capture now rides `_mark_paid`'s claim:
only the request that moves the row to `paid` enqueues, so a webhook and a confirm for the same
order still make one capture, and an order nobody paid for makes none.

The seam is counted two ways: the consent + job rows (what would reach Kit) and the scheduled
`deliver_mirror_job` pushes (patched wherever an ecom module looks it up), so neither a silent
enqueue nor a stray push can pass.
"""

from __future__ import annotations

import sys
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import authnet, payments
from modules.ecom.backend.models import EcomConfig, EcomTransaction
from modules.ecom.backend.routes import payment as ecom_payment
from modules.ecom.backend.tests import test_payment as payment_tests
from modules.ecom.backend.tests.test_buyer_note_0324 import _checkout, _shop
from modules.ecom.backend.tests.test_payment import CHECKOUT, WEBHOOK, _signed
from modules.email.backend.models import EmailConsent, EmailMirrorJob

# test_payment's fake credential sets, as fixtures here too (the 0325 pattern; no re-export noqa).
configured_keys = payment_tests.configured_keys
inline_keys = payment_tests.inline_keys

RECIPIENT = {
    "name": "Margaret Lee",
    "line1": "4 Willow Bend",
    "city": "Naples",
    "region": "FL",
    "postal_code": "34102",
    "country": "US",
}


@pytest.fixture
def pushes(monkeypatch: pytest.MonkeyPatch) -> list[uuid.UUID]:
    """Every ESP push scheduled, wherever an ecom module looks `deliver_mirror_job` up."""
    scheduled: list[uuid.UUID] = []

    async def _deliver(job_id: uuid.UUID) -> None:
        scheduled.append(job_id)

    for name, mod in list(sys.modules.items()):
        if name.startswith("modules.ecom.backend") and hasattr(mod, "deliver_mirror_job"):
            monkeypatch.setattr(mod, "deliver_mirror_job", _deliver)

    async def _receipt(_transaction_id: uuid.UUID) -> None:
        return None

    monkeypatch.setattr(ecom_payment, "send_receipt_job", _receipt)
    return scheduled


async def _captures(db: AsyncSession) -> tuple[int, int]:
    jobs = (await db.execute(select(func.count()).select_from(EmailMirrorJob))).scalar_one()
    consents = (await db.execute(select(func.count()).select_from(EmailConsent))).scalar_one()
    return jobs, consents


async def _pending(db: AsyncSession, client: AsyncClient, **over: Any) -> EcomTransaction:
    page = await _shop(db)
    res = await client.post(CHECKOUT, json=_checkout(page, **over))
    assert res.status_code == 201, res.text
    assert res.json()["state"] == "pending_payment"
    return (await db.execute(select(EcomTransaction))).scalars().one()


def _processor(monkeypatch: pytest.MonkeyPatch, txn: EcomTransaction, status: str) -> None:
    async def _details(_ref: str) -> dict[str, object]:
        return {
            "transactionStatus": status,
            "settleAmount": f"{txn.amount_cents / 100:.2f}",
            "order": {"invoiceNumber": txn.id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)


async def test_starting_a_checkout_sends_nobody_to_the_esp(
    anon_client: AsyncClient, db_session: AsyncSession, pushes: list[uuid.UUID]
) -> None:
    """John's report: the order is unpaid, so there is no customer and no list email."""
    await _pending(db_session, anon_client)
    assert await _captures(db_session) == (0, 0)
    assert pushes == []


async def test_a_never_paid_checkout_sends_nobody_even_after_a_declined_confirm(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _pending(db_session, anon_client)
    _processor(monkeypatch, txn, "declined")
    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/confirm",
        params={"provider_transaction_id": "60000000001"},
    )
    assert res.status_code == 200, res.text
    assert res.json()["state"] == "pending_payment"
    assert await _captures(db_session) == (0, 0)
    assert pushes == []


async def test_a_webhook_and_a_confirm_for_one_payment_capture_the_buyer_once(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _pending(db_session, anon_client)
    assert await _captures(db_session) == (0, 0), "captured before payment"
    _processor(monkeypatch, txn, "capturedPendingSettlement")

    raw, sig = _signed(
        {"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}}, configured_keys
    )
    hook = await anon_client.post(WEBHOOK, content=raw, headers={"X-ANET-Signature": sig})
    assert hook.status_code == 204, hook.text
    confirm = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/confirm",
        params={"provider_transaction_id": "60000000001"},
    )
    assert confirm.json() == {"state": "paid"}

    assert await _captures(db_session) == (1, 1)
    job = (await db_session.execute(select(EmailMirrorJob))).scalars().one()
    assert pushes == [job.id]
    assert job.normalized_email == "buyer@example.com"
    assert job.list_ref == "list-1"
    consent = (await db_session.execute(select(EmailConsent))).scalars().one()
    assert consent.source_surface == "checkout"
    assert consent.consent_version == "checkout-v2"  # ecom22: the version the page rendered


async def test_an_in_page_charge_captures_the_buyer_once(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _pending(db_session, anon_client)

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    assert await _captures(db_session) == (0, 0), "captured before payment"
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    assert await _captures(db_session) == (1, 1)
    job = (await db_session.execute(select(EmailMirrorJob))).scalars().one()
    assert pushes == [job.id]
    assert job.attrs == {"name": "Ann Lee"}  # BACKLOG-0130: the buyer's own name, kept


async def test_a_gift_captures_the_buyer_never_the_recipient(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = await _shop(db_session)
    db_session.add(EcomConfig(tenant_id="default", gift_enabled=True))
    await db_session.commit()
    res = await anon_client.post(
        CHECKOUT,
        json=_checkout(
            page, email="ann@example.com", shipping=RECIPIENT, gift={"message": "Love, Ann"}
        ),
    )
    assert res.status_code == 201, res.text
    txn = (await db_session.execute(select(EcomTransaction))).scalars().one()
    assert await _captures(db_session) == (0, 0), "captured before payment"

    async def _charge(**kw: Any) -> payments.ChargeOutcome:
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000010", amount_cents=int(kw["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    paid = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )
    assert paid.status_code == 200, paid.text
    job = (await db_session.execute(select(EmailMirrorJob))).scalars().one()
    assert job.normalized_email == "ann@example.com"
    assert job.attrs == {}  # BACKLOG-0325: the recipient is not our customer
    consent = (await db_session.execute(select(EmailConsent))).scalars().one()
    assert "margaret" not in consent.email.lower()


async def test_a_buyer_goes_to_the_checkout_form_when_the_site_has_one(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    pushes: list[uuid.UUID],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """EMAIL-F3 kept: the destination is resolved at settle, checkout form first."""
    from modules.email.backend.models import EmailConfig

    txn = await _pending(db_session, anon_client)
    cfg = (await db_session.execute(select(EmailConfig))).scalars().one()
    cfg.checkout_list_ref = "list-2"
    await db_session.commit()
    _processor(monkeypatch, txn, "capturedPendingSettlement")
    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/confirm",
        params={"provider_transaction_id": "60000000001"},
    )
    assert res.json() == {"state": "paid"}
    job = (await db_session.execute(select(EmailMirrorJob))).scalars().one()
    assert (job.provider, job.list_ref) == ("kit", "list-2")
