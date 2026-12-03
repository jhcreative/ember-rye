"""One payment settles exactly once (BACKLOG-0306), and the processor call holds no connection
it does not need (BACKLOG-0307). ADR-0110.

THE DEFECT, MEASURED (Orly, 2026-10-01, Postgres 16). The webhook and the confirm each decided
to settle with a plain read — `state == "pending_payment"` — then waited on Authorize.net, then
wrote `paid`. Two requests for one order inside that wait both passed the read, and on Postgres
the second UPDATE waited for the first to commit and applied anyway. Stock 5 → 3 for a
webhook + confirm, → 0 for five confirms; one `payment.settled` row per request.

THE FIX THESE PROVE. `_mark_paid` claims the row with ONE conditional write —
`UPDATE … SET state = 'paid' WHERE id = :id AND state = 'pending_payment'` — and only the
request whose UPDATE matched a row consumes stock, counts the coupon, writes `payment.settled`
and queues the receipt. Every other request finds the order already settled and answers as an
already-settled repeat always has (204 for the webhook, the current state for confirm).

TWO KINDS OF PROOF, BECAUSE SQLITE CANNOT SHOW A RACE.
- The `_concurrent` tests fire the requests together with `asyncio.gather`, as Orly's probe did.
  They need Postgres: the SQLite test engine has ONE shared connection (StaticPool), so its
  requests take turns and the race never opens. They skip on SQLite and run in
  `tools/postgres-suite/check.sh`.
- The `interleaved` test runs on BOTH backends. It does not rely on timing: the processor stub
  for the first request performs the second request to completion inside the first one's wait —
  the exact interleaving the race produces, made deterministic.

DOD-3 M-1 AND M-2 (Cesar · Orly's review of v1.0.0) close the file: a second, DISTINCT charge
for a settled order is audited instead of dropped, and `/pay` refuses at once instead of parking
on the charge's row lock with a pooled connection. Each section opens with its own why.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator
from typing import Any, cast

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from sqlalchemy.pool import QueuePool

from models import AuditLog, Page
from modules.ecom.backend import authnet, payments
from modules.ecom.backend.models import EcomCoupon, EcomTransaction, SellableExt
from modules.ecom.backend.routes import payment as ecom_payment
from modules.ecom.backend.tests.test_payment import (
    CHECKOUT,
    SHIPPING,
    WEBHOOK,
    _signed,
    configured_keys,  # noqa: F401 — fixture re-export
    inline_keys,  # noqa: F401 — fixture re-export
)
from modules.email.backend.models import EmailConfig
from tests.conftest import (  # noqa: F401 — fixture re-export
    recorded_sessions,  # core tests/ resolves only in the vendored layout
)

STOCK = 5
CODE = "FAMILY"


# `postgres_only` lives in conftest.py: test_hold_release_0369.py needs it too.


@pytest.fixture
async def fresh(
    _session_factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """A factory for read-back sessions that never saw the setup's pending objects."""
    yield _session_factory


async def _coupon_cart(db_session: AsyncSession, anon_client: AsyncClient) -> EcomTransaction:
    """One unit of a stock-5 good, bought with a 10% code that has never been used."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="l"))
    db_session.add(
        EcomCoupon(
            tenant_id="default",
            code=CODE,
            kind="percent",
            value=1000,
            free_shipping=False,
            enabled=True,
            uses=0,
        )
    )
    page = Page(slug=f"once-{uuid.uuid4().hex[:8]}", title="Once", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=2500,
            currency="USD",
            inventory_units=STOCK,
        )
    )
    await db_session.commit()

    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(page.id), "quantity": 1}],
            "shipping": SHIPPING,
            "coupon_code": CODE,
            "consent_version": "checkout-v2",  # ecom22: the page showed the general consent
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["state"] == "pending_payment"
    row = await db_session.get(EcomTransaction, uuid.UUID(body["transaction_id"]))
    assert row is not None
    await db_session.commit()
    return row


def _approved(txn: EcomTransaction) -> dict[str, object]:
    """The processor's real answer for THIS order's payment."""
    return {
        "transactionStatus": "capturedPendingSettlement",
        "settleAmount": f"{txn.amount_cents / 100:.2f}",
        "order": {"invoiceNumber": txn.id.hex[:20]},
    }


def _receipts(monkeypatch: pytest.MonkeyPatch) -> list[uuid.UUID]:
    """Count the receipt jobs queued (patched where `_mark_paid` looks it up)."""
    queued: list[uuid.UUID] = []

    async def _job(transaction_id: uuid.UUID) -> None:
        queued.append(transaction_id)

    monkeypatch.setattr(ecom_payment, "send_receipt_job", _job)
    return queued


def _webhook(txn: EcomTransaction, key: str) -> tuple[bytes, dict[str, str]]:
    raw, sig = _signed({"payload": {"id": "60000000001", "invoiceNumber": txn.id.hex[:20]}}, key)
    return raw, {"X-ANET-Signature": sig}


def _confirm_url(txn: EcomTransaction) -> str:
    return f"/api/modules/ecom/transactions/{txn.id}/confirm"


async def _settled_once(
    fresh: async_sessionmaker[AsyncSession], txn: EcomTransaction, queued: list[uuid.UUID]
) -> dict[str, Any]:
    """Read back everything a settlement touches, from a session that saw none of it."""
    async with fresh() as s:
        row = await s.get(EcomTransaction, txn.id)
        stock = (await s.execute(select(SellableExt.inventory_units))).scalar_one()
        uses = (
            await s.execute(select(EcomCoupon.uses).where(EcomCoupon.code == CODE))
        ).scalar_one()
        settled = (
            await s.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.action.in_(("payment.settled", "payment.charged")),
                    AuditLog.target_id == str(txn.id),
                )
            )
        ).scalar_one()
        # DOD-3 M-1: the same charge reported twice is the normal case, never a duplicate —
        # a loser that read before the winner's audit row landed must still stay silent.
        duplicates = (
            await s.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(
                    AuditLog.action == "payment.duplicate_charge",
                    AuditLog.target_id == str(txn.id),
                )
            )
        ).scalar_one()
        assert row is not None
        return {
            "state": row.state,
            "stock": stock,
            "coupon_uses": uses,
            "settled_rows": settled,
            "receipts": len(queued),
            "duplicates": duplicates,
        }


ONCE = {
    "state": "paid",
    "stock": STOCK - 1,
    "coupon_uses": 1,
    "settled_rows": 1,
    "receipts": 1,
    "duplicates": 0,
}


# ── the race, on Postgres (Orly's three measured cases) ──────────────────────────────


async def test_a_webhook_and_a_confirm_together_settle_once_concurrent(
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The ordinary accident: the buyer's browser confirms as Authorize.net's webhook lands.
    Measured on the old code: stock 5 → 3, two `payment.settled` rows."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)

    async def _details(_ref: str) -> dict[str, object]:
        await asyncio.sleep(0.2)  # the processor round trip the race lives inside
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    raw, headers = _webhook(txn, configured_keys)

    hook, confirm = await asyncio.gather(
        anon_client.post(WEBHOOK, content=raw, headers=headers),
        anon_client.post(_confirm_url(txn), params={"provider_transaction_id": "60000000001"}),
    )

    assert hook.status_code == 204, hook.text
    assert confirm.status_code == 200, confirm.text
    assert confirm.json() == {"state": "paid"}
    assert await _settled_once(fresh, txn, queued) == ONCE


@pytest.mark.parametrize("n", [2, 5])
async def test_n_confirms_together_settle_once_concurrent(
    n: int,
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The deliberate case: a buyer fires parallel confirms on their own order to drain stock,
    exhaust a `max_uses` code or mail the merchant ten receipts. Measured on the old code:
    2 confirms → stock 3 and 2 rows; 5 confirms → stock 0 and 5 rows. Every loser still
    answers 200 with the settled state — the buyer sees no error."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)

    async def _details(_ref: str) -> dict[str, object]:
        await asyncio.sleep(0.2)
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    results = await asyncio.gather(
        *(
            anon_client.post(_confirm_url(txn), params={"provider_transaction_id": "60000000001"})
            for _ in range(n)
        )
    )

    assert [r.status_code for r in results] == [200] * n, [r.text for r in results]
    assert [r.json() for r in results] == [{"state": "paid"}] * n
    assert await _settled_once(fresh, txn, queued) == ONCE


async def test_two_charges_together_charge_once_concurrent(
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-P8 / AC-M5.03, on the engine where it can fail: two `/pay` calls at once reach the
    processor ONCE. This is the row lock `pay_transaction` keeps across the charge on purpose
    (ADR-0110 §3) — the one place 0307's "end the read before you wait" does not apply."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    charges: list[str] = []

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        charges.append(cast(str, kwargs["token"]))
        await asyncio.sleep(0.2)
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=cast(int, kwargs["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    url = f"/api/modules/ecom/transactions/{txn.id}/pay"

    first, second = await asyncio.gather(
        anon_client.post(url, json={"token": "desc|one"}),
        anon_client.post(url, json={"token": "desc|two"}),
    )

    assert sorted([first.status_code, second.status_code]) == [200, 409]
    assert len(charges) == 1, "two concurrent /pay calls reached the processor twice"
    assert await _settled_once(fresh, txn, queued) == ONCE


# ── the same interleaving, made deterministic (both backends) ───────────────────────


async def test_a_confirm_inside_the_webhook_s_wait_settles_once_interleaved(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The webhook has read `pending_payment` and is waiting on Authorize.net when the buyer's
    confirm arrives and settles the order. When the webhook's answer comes back it must find
    the order already claimed and do nothing — no second stock decrement, coupon use, audit row
    or receipt."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    inner: list[int] = []

    async def _details(_ref: str) -> dict[str, object]:
        if not inner:
            inner.append(0)
            res = await anon_client.post(
                _confirm_url(txn), params={"provider_transaction_id": "60000000001"}
            )
            inner[0] = res.status_code
            assert res.json() == {"state": "paid"}
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    raw, headers = _webhook(txn, configured_keys)

    hook = await anon_client.post(WEBHOOK, content=raw, headers=headers)

    assert inner == [200]
    assert hook.status_code == 204, hook.text
    assert await _settled_once(fresh, txn, queued) == ONCE


async def test_a_lost_claim_on_a_stale_row_changes_nothing(
    db_session: AsyncSession,
    anon_client: AsyncClient,
    fresh: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`_mark_paid` itself, handed a row object that still SAYS pending after another request
    settled it — the in-memory state is not the authority, the conditional write is."""
    from fastapi import BackgroundTasks
    from starlette.requests import Request

    txn = await _coupon_cart(db_session, anon_client)
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1), "state": {}})
    jobs = [BackgroundTasks(), BackgroundTasks()]

    async with fresh() as first, fresh() as second:
        mine = await first.get(EcomTransaction, txn.id)
        theirs = await second.get(EcomTransaction, txn.id)
        assert mine is not None and theirs is not None
        await first.commit()
        await second.commit()
        assert mine.state == theirs.state == "pending_payment"

        won = await ecom_payment._mark_paid(
            first, request, mine, action="payment.settled", provider_ref="a", background=jobs[0]
        )
        lost = await ecom_payment._mark_paid(
            second, request, theirs, action="payment.settled", provider_ref="b", background=jobs[1]
        )

    assert (won, lost) == (True, False)
    assert theirs.state == "paid", "the loser's row must be reloaded, not left saying pending"
    # The winner queues the receipt AND the buyer's ESP push (BACKLOG-0337); count each once.
    receipts = [t for bg in jobs for t in bg.tasks if t.func is ecom_payment.send_receipt_job]
    pushes = [t for bg in jobs for t in bg.tasks if t.func.__name__ == "deliver_mirror_job"]
    assert len(pushes) == 1, "the buyer reaches the ESP once, from the claim's winner"
    assert await _settled_once(fresh, txn, cast(list[uuid.UUID], receipts)) == ONCE


# ── BACKLOG-0307: no connection is held across the processor call ───────────────────


def _holding(recorded: list[AsyncSession]) -> bool:
    return any(s.in_transaction() for s in recorded)


@pytest.mark.parametrize("path", ["webhook", "confirm"])
async def test_a_settle_holds_no_connection_while_it_asks_the_processor(
    path: str,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The processor's timeout is 30 s and the pool is 15. A request that waits on Authorize.net
    with its read still open turns a processor brownout into a site outage (0307)."""
    txn = await _coupon_cart(db_session, anon_client)
    _receipts(monkeypatch)
    held: list[bool] = []

    async def _details(_ref: str) -> dict[str, object]:
        held.append(_holding(recorded_sessions))
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)

    if path == "webhook":
        raw, headers = _webhook(txn, configured_keys)
        res = await anon_client.post(WEBHOOK, content=raw, headers=headers)
        assert res.status_code == 204, res.text
    else:
        res = await anon_client.post(
            _confirm_url(txn), params={"provider_transaction_id": "60000000001"}
        )
        assert res.status_code == 200, res.text
        assert res.json() == {"state": "paid"}

    assert held == [False], "the request still held its connection during the processor call"


async def test_a_payment_token_holds_no_connection_while_it_asks_the_processor(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    configured_keys: str,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """0307 AC-1: the row's amount, currency and expiry are read, the read ends, THEN the
    processor is asked for a form token."""
    monkeypatch.setenv("PUBLIC_SITE_DOMAIN", "emberandrye.example.com")
    txn = await _coupon_cart(db_session, anon_client)
    held: list[bool] = []
    amounts: list[object] = []

    async def _token(**kwargs: object) -> str:
        held.append(_holding(recorded_sessions))
        amounts.append(kwargs["amount_cents"])
        return "opaque-form-token"

    monkeypatch.setattr(authnet, "get_hosted_payment_token", _token)

    res = await anon_client.post(f"/api/modules/ecom/transactions/{txn.id}/payment-token")

    assert res.status_code == 200, res.text
    assert held == [False], "the request still held its connection during the processor call"
    assert amounts == [txn.amount_cents], "the token must still bind the STORED amount"


async def test_a_charge_keeps_its_row_lock_across_the_processor_call(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The recorded exception (ADR-0110 §3, 0307 AC-3). `pay_transaction` holds its
    `FOR UPDATE` across the charge because that lock IS T-P8's one-token-one-charge control.
    This test pins the choice so a later "end the read" sweep cannot remove it unnoticed."""
    txn = await _coupon_cart(db_session, anon_client)
    _receipts(monkeypatch)
    held: list[bool] = []

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        held.append(_holding(recorded_sessions))
        return payments.ChargeOutcome(
            ok=True, provider_ref="60000000009", amount_cents=cast(int, kwargs["amount_cents"])
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))

    res = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn.id}/pay", json={"token": "desc|value"}
    )

    assert res.status_code == 200, res.text
    assert held == [True], "the charge must run under the row lock (T-P8)"


# ── DOD-3 M-1: a second, distinct charge is evidence, not noise (ADR-0110 §4) ────────────
#
# THE DEFECT (Cesar · Orly, DOD-3 review of v1.0.0). `create_payment_token` can be called again
# while an order is pending, so a buyer with two tabs gets two hosted forms, pays both, and
# Authorize.net holds two captured transactions carrying the same `invoiceNumber`. One settles the
# order. The other either lost the claim in `_mark_paid` (whose result `_settle` ignored) or met the
# webhook's "not pending any more" early exit, and in both cases returned with no audit row and no
# log line. The buyer was charged twice and the operator had nothing to find.
#
# WHAT THESE PIN.
# - A second charge with a DIFFERENT processor id, verified with the processor as a captured
#   payment for THIS order, writes exactly one `payment.duplicate_charge` row (order id, both
#   processor ids, the amount — no card data) and logs at ERROR, whichever path it arrives by:
#   the webhook's early exit, a confirm on a paid order, or a lost claim.
# - The first settlement is untouched: one `payment.settled` row, one stock unit, one coupon use,
#   one receipt, and the order still names the processor id it settled under.
# - The SAME processor id arriving twice (a webhook and a confirm for one charge, or Authorize.net
#   redelivering its webhook) is the normal case and stays silent — no row, no log, and no second
#   processor call.
# - A redelivery of the duplicate's own webhook does not write a second row.


FIRST = "60000000001"
SECOND = "60000000002"
# The first settlement exactly as `ONCE` describes it — stock, coupon, `payment.settled` row,
# receipt — and, beside it, the one duplicate row these tests are about.
SETTLED_ONCE_PLUS_ONE_DUPLICATE = {**ONCE, "duplicates": 1}


def _hook(txn: EcomTransaction, provider_id: str, key: str) -> tuple[bytes, dict[str, str]]:
    raw, sig = _signed({"payload": {"id": provider_id, "invoiceNumber": txn.id.hex[:20]}}, key)
    return raw, {"X-ANET-Signature": sig}


async def _duplicates(
    fresh: async_sessionmaker[AsyncSession], txn: EcomTransaction
) -> list[dict[str, Any]]:
    async with fresh() as s:
        rows = (
            (
                await s.execute(
                    select(AuditLog).where(
                        AuditLog.action == "payment.duplicate_charge",
                        AuditLog.target_id == str(txn.id),
                    )
                )
            )
            .scalars()
            .all()
        )
        return [dict(r.detail or {}) for r in rows]


async def _settled_ref(fresh: async_sessionmaker[AsyncSession], txn: EcomTransaction) -> str | None:
    async with fresh() as s:
        row = await s.get(EcomTransaction, txn.id)
        assert row is not None
        return row.provider_ref


def _processor(monkeypatch: pytest.MonkeyPatch, txn: EcomTransaction) -> list[str]:
    """Both charges are real, captured, and name this order — record which ids were asked."""
    asked: list[str] = []

    async def _details(ref: str) -> dict[str, object]:
        asked.append(ref)
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    return asked


def _error_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    """The ecom module's own ERROR lines (the email mirror logs its own, unrelated, failures)."""
    return [
        r.getMessage()
        for r in caplog.records
        if r.levelno >= logging.ERROR and r.name.startswith("modules.ecom")
    ]


async def test_a_second_charge_s_webhook_after_settlement_is_audited_once(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Two tabs, two hosted forms, two payments. The first confirm settles the order; the
    second charge's webhook meets a paid order. Before the fix: 204, nothing written, nothing
    logged. Its redelivery must not write a second row."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    _processor(monkeypatch, txn)

    res = await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": FIRST})
    assert res.json() == {"state": "paid"}

    caplog.set_level(logging.ERROR)
    raw, headers = _hook(txn, SECOND, configured_keys)
    for _ in range(2):  # the delivery and Authorize.net's retry
        hook = await anon_client.post(WEBHOOK, content=raw, headers=headers)
        assert hook.status_code == 204, hook.text

    dupes = await _duplicates(fresh, txn)
    assert len(dupes) == 1, dupes
    assert dupes[0]["provider_ref"] == SECOND
    assert dupes[0]["settled_ref"] == FIRST
    assert dupes[0]["amount_cents"] == txn.amount_cents
    assert dupes[0]["path"] == "webhook"
    assert await _settled_once(fresh, txn, queued) == SETTLED_ONCE_PLUS_ONE_DUPLICATE
    assert await _settled_ref(fresh, txn) == FIRST
    errors = _error_lines(caplog)
    assert len(errors) == 1 and SECOND in errors[0] and FIRST in errors[0], errors
    assert "buyer@example.com" not in errors[0], "an ERROR line carries no buyer PII"


async def test_a_second_charge_s_confirm_on_a_paid_order_is_audited(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The second tab's own confirm arrives after the first settled — and the webhook for the
    same second charge follows it. One row between them, not two."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    _processor(monkeypatch, txn)

    await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": FIRST})
    second = await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": SECOND})
    assert second.status_code == 200 and second.json() == {"state": "paid"}
    raw, headers = _hook(txn, SECOND, configured_keys)
    assert (await anon_client.post(WEBHOOK, content=raw, headers=headers)).status_code == 204

    dupes = await _duplicates(fresh, txn)
    assert [(d["provider_ref"], d["settled_ref"], d["path"]) for d in dupes] == [
        (SECOND, FIRST, "confirm")
    ]
    assert await _settled_once(fresh, txn, queued) == SETTLED_ONCE_PLUS_ONE_DUPLICATE


async def test_a_second_charge_that_loses_the_claim_is_audited_interleaved(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The concurrent case, made deterministic: the second charge's webhook has read
    `pending_payment` and is waiting on Authorize.net when the first charge's confirm settles
    the order. The webhook then loses the claim — `_settle` used to ignore that result."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    inner: list[int] = []

    async def _details(ref: str) -> dict[str, object]:
        if ref == SECOND and not inner:
            res = await anon_client.post(
                _confirm_url(txn), params={"provider_transaction_id": FIRST}
            )
            inner.append(res.status_code)
        return _approved(txn)

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    caplog.set_level(logging.ERROR)
    raw, headers = _hook(txn, SECOND, configured_keys)

    hook = await anon_client.post(WEBHOOK, content=raw, headers=headers)

    assert inner == [200] and hook.status_code == 204
    dupes = await _duplicates(fresh, txn)
    assert [(d["provider_ref"], d["settled_ref"], d["path"]) for d in dupes] == [
        (SECOND, FIRST, "webhook")
    ]
    assert await _settled_once(fresh, txn, queued) == SETTLED_ONCE_PLUS_ONE_DUPLICATE
    assert await _settled_ref(fresh, txn) == FIRST
    assert len(_error_lines(caplog)) == 1


@pytest.mark.parametrize("second_path", ["webhook", "confirm"])
async def test_the_same_charge_twice_stays_silent(
    second_path: str,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The normal case: one charge, reported by the confirm AND the webhook (or the webhook
    redelivered). No row, no log line, and the repeat does not even ask the processor."""
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    asked = _processor(monkeypatch, txn)

    await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": FIRST})
    caplog.set_level(logging.ERROR)
    if second_path == "webhook":
        raw, headers = _hook(txn, FIRST, configured_keys)
        assert (await anon_client.post(WEBHOOK, content=raw, headers=headers)).status_code == 204
    else:
        res = await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": FIRST})
        assert res.json() == {"state": "paid"}

    assert await _duplicates(fresh, txn) == []
    assert _error_lines(caplog) == []
    assert asked == [FIRST], "the repeat of a settled charge must not call the processor"
    assert await _settled_once(fresh, txn, queued) == ONCE


async def test_an_id_the_processor_does_not_vouch_for_writes_nothing(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The confirm route is public: a junk id on a paid order, or a real charge for some other
    order, or a refund's own transaction, is not a duplicate of THIS order's payment."""
    txn = await _coupon_cart(db_session, anon_client)
    _receipts(monkeypatch)

    async def _details(ref: str) -> dict[str, object]:
        if ref == FIRST:
            return _approved(txn)
        if ref == "60000000003":
            return {**_approved(txn), "order": {"invoiceNumber": uuid.uuid4().hex[:20]}}
        if ref == "60000000004":
            return {**_approved(txn), "transactionStatus": "refundSettledSuccessfully"}
        return {}

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": FIRST})
    for junk in ("60000000003", "60000000004", "not-a-charge"):
        res = await anon_client.post(_confirm_url(txn), params={"provider_transaction_id": junk})
        assert res.json() == {"state": "paid"}

    assert await _duplicates(fresh, txn) == []


# ── DOD-3 M-2: /pay waits on nothing ──────────────────────────────────────────────────────
#
# A second charge attempt on a locked order is refused at once (ADR-0110 §3).
#
# THE DEFECT (Cesar · Orly, DOD-3 review of v1.0.0). `pay_transaction` holds `SELECT … FOR UPDATE`
# across `provider.charge` on purpose — that lock is T-P8's one-token-one-charge control. But every
# request that arrived behind it PARKED on the lock, and a parked `SELECT … FOR UPDATE` holds a
# pooled connection for as long as the charges ahead of it take. `checkout_limiter` allows 15 `/pay`
# calls a minute per IP: one charging plus fourteen parked is the whole 15-connection pool, for
# fourteen sequential processor round trips (30 s each in a brownout). A down shop, from one IP.
#
# THE FIX THIS PROVES. `FOR UPDATE NOWAIT`: a request that cannot take the lock is answered 409
# `PAYMENT_IN_PROGRESS` immediately, its transaction rolled back and its connection returned. The
# first charge is unaffected and still reaches the processor exactly once.
#
# POSTGRES ONLY, AND SAID SO. On SQLite `FOR UPDATE` is not emitted at all and the test engine has
# one shared connection, so there is no lock to contend for — the same reason the `_concurrent`
# tests above skip there (the same `postgres_only` fixture). The SQLite suite still runs the
# one-request path through the changed query, in this file and in test_payment.py.


# The processor's round trip for the FIRST charge. The second request must be answered in a
# small fraction of it — before the fix it was answered only after it.
CHARGE_SECONDS = 2.0


async def test_a_pay_behind_a_charging_pay_is_refused_at_once_concurrent(
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    fresh: async_sessionmaker[AsyncSession],
    _session_factory: async_sessionmaker[AsyncSession],
    inline_keys: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    txn = await _coupon_cart(db_session, anon_client)
    queued = _receipts(monkeypatch)
    charging = asyncio.Event()
    charges: list[str] = []

    async def _charge(**kwargs: object) -> payments.ChargeOutcome:
        charges.append(cast(str, kwargs["token"]))
        charging.set()
        await asyncio.sleep(CHARGE_SECONDS)
        return payments.ChargeOutcome(
            ok=True,
            provider_ref="60000000009",
            amount_cents=cast(int, kwargs["amount_cents"]),
        )

    monkeypatch.setattr(authnet.AuthnetProvider, "charge", staticmethod(_charge))
    url = f"/api/modules/ecom/transactions/{txn.id}/pay"
    engine = cast(AsyncEngine, _session_factory.kw["bind"])
    pool = cast(QueuePool, engine.sync_engine.pool)

    idle = pool.checkedout()  # whatever the fixtures hold; the requests add to this
    first = asyncio.create_task(anon_client.post(url, json={"token": "desc|one"}))
    await asyncio.wait_for(charging.wait(), timeout=10)  # the first holds the lock now

    loop = asyncio.get_running_loop()
    started = loop.time()
    second = await anon_client.post(url, json={"token": "desc|two"})
    elapsed = loop.time() - started
    # Read while the first charge is still in flight: only IT may hold a connection now.
    held_after_refusal = pool.checkedout()
    first_still_charging = not first.done()

    assert elapsed < CHARGE_SECONDS / 4, (
        f"the second /pay waited {elapsed:.2f}s on the first one's lock "
        f"(the charge takes {CHARGE_SECONDS}s) — a parked request holds a pooled connection"
    )
    assert first_still_charging
    assert second.status_code == 409, second.text
    assert second.json()["error"]["code"] == "PAYMENT_IN_PROGRESS"
    assert "in progress" in second.json()["error"]["message"]
    assert held_after_refusal - idle == 1, (
        f"{held_after_refusal - idle} request connections checked out while one charge runs — "
        "the refused request kept its connection"
    )

    done = await first
    assert done.status_code == 200, done.text
    assert done.json()["state"] == "paid"
    assert charges == ["desc|one"], "the refused request must never reach the processor"
    assert await _settled_once(fresh, txn, queued) == ONCE
