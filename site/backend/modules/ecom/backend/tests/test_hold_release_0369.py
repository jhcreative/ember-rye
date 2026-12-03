"""BACKLOG-0369 — "Back" from the card form lets go of the hold, so the buyer's own first hold
never refuses their second try.

Vendored-instance context, like every module test. The lock case needs two connections, so it runs
on Postgres only (tools/postgres-suite/check.sh), the same posture as test_settle_once.py.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from models import AuditLog, Page
from modules.ecom.backend.models import EcomTransaction, SellableExt
from modules.ecom.backend.schemas import stored_instant
from modules.ecom.backend.tests.test_buyer_note_0324 import CHECKOUT, _checkout, _shop


def _release(txn_id: uuid.UUID | str) -> str:
    return f"/api/modules/ecom/transactions/{txn_id}/release"


async def _hold(
    db: AsyncSession, client: AsyncClient, units: int | None = None
) -> tuple[EcomTransaction, Page]:
    page = await _shop(db)
    if units is not None:
        ext = (
            await db.execute(select(SellableExt).where(SellableExt.page_id == page.id))
        ).scalar_one()
        ext.inventory_units = units
        await db.commit()
    res = await client.post(CHECKOUT, json=_checkout(page))
    assert res.status_code == 201, res.text
    rows = (await db.execute(select(EcomTransaction))).scalars().all()
    return rows[-1], page


async def _fresh_row(
    factory: async_sessionmaker[AsyncSession], txn_id: uuid.UUID
) -> EcomTransaction:
    async with factory() as s:
        return (
            await s.execute(select(EcomTransaction).where(EcomTransaction.id == txn_id))
        ).scalar_one()


async def test_release_lapses_a_pending_hold_now_AC3(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
) -> None:
    txn, _page = await _hold(db_session, anon_client)
    before = datetime.now(UTC)
    res = await anon_client.post(_release(txn.id))
    assert res.status_code == 204, res.text
    row = await _fresh_row(_session_factory, txn.id)
    expires = stored_instant(row.expires_at)
    assert expires is not None and expires <= datetime.now(UTC)
    assert expires >= before - timedelta(seconds=5)
    assert row.state == "pending_payment"  # no new state: a lapsed hold is an abandoned checkout


async def test_release_is_idempotent_on_a_lapsed_hold_AC3(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
) -> None:
    txn, _page = await _hold(db_session, anon_client)
    assert (await anon_client.post(_release(txn.id))).status_code == 204
    first = stored_instant((await _fresh_row(_session_factory, txn.id)).expires_at)
    assert (await anon_client.post(_release(txn.id))).status_code == 204
    assert stored_instant((await _fresh_row(_session_factory, txn.id)).expires_at) == first


async def test_release_refuses_a_paid_order_AC3(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    txn, _page = await _hold(db_session, anon_client)
    txn.state = "paid"
    await db_session.commit()
    res = await anon_client.post(_release(txn.id))
    assert res.status_code == 409, res.text
    assert res.json()["error"]["code"] == "TRANSACTION_NOT_PAYABLE"


async def test_release_of_an_unknown_order_is_404_AC3(anon_client: AsyncClient) -> None:
    assert (await anon_client.post(_release(uuid.uuid4()))).status_code == 404
    assert (await anon_client.post(_release("not-a-uuid"))).status_code == 422


async def test_the_last_unit_can_be_bought_on_the_second_try_AC2(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """The defect the release closes: one unit, held by the buyer's own first placement."""
    first, page = await _hold(db_session, anon_client, units=1)
    body = _checkout(page)  # the same cart, placed again
    refused = await anon_client.post(CHECKOUT, json=body)
    assert refused.status_code == 409, "without a release the first hold refuses the buyer"
    assert (await anon_client.post(_release(first.id))).status_code == 204
    again = await anon_client.post(CHECKOUT, json=body)
    assert again.status_code == 201, again.text


async def test_release_during_a_charge_is_refused_at_once_AC3(
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
) -> None:
    txn, _page = await _hold(db_session, anon_client)
    async with _session_factory() as charging:
        await charging.execute(
            select(EcomTransaction).where(EcomTransaction.id == txn.id).with_for_update()
        )
        res = await anon_client.post(_release(txn.id))
        assert res.status_code == 409, res.text
        assert res.json()["error"]["code"] == "PAYMENT_IN_PROGRESS"
        await charging.rollback()
    row = await _fresh_row(_session_factory, txn.id)
    expires = stored_instant(row.expires_at)
    assert expires is not None and expires > datetime.now(UTC), "a refused release changes nothing"


async def test_a_release_that_changes_a_row_is_audited_once(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Orly's F2 (SEC-05): a run of releases against other people's ids must leave a trail."""
    txn, _page = await _hold(db_session, anon_client)
    assert (await anon_client.post(_release(txn.id))).status_code == 204
    assert (await anon_client.post(_release(txn.id))).status_code == 204  # lapsed: nothing written
    async with _session_factory() as s:
        rows = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "hold.released")))
            .scalars()
            .all()
        )
    assert len(rows) == 1
    assert rows[0].target_type == "transaction" and rows[0].target_id == str(txn.id)
    assert rows[0].detail == {"state": "pending_payment"}
