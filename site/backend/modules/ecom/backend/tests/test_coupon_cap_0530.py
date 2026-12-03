"""A coupon's `max_uses` is a promise to the merchant about money (BACKLOG-0530).

THE INVARIANTS.
1. Checkouts in flight together never hold more of a capped code than the cap allows: of five
   concurrent checkouts with a one-use code, exactly one is created and four are refused by
   name (409 COUPON_INVALID). The cap check and the hold it counts must be one atomic act.
2. A settlement that takes a code past its cap (a lapsed hold paid late, after its slot was
   taken) still counts the use, because the money has moved and `uses` counts paid orders; it
   is never silent: one `coupon.over_cap` audit row names the order.

The concurrent test needs Postgres: the SQLite test engine has one shared connection, so its
requests take turns and nothing can race (`postgres_only`, tools/postgres-suite/check.sh). The
window between the cap check and the checkout's commit is widened by a slow tax lookup, the
way test_settle_once.py widens the processor round trip, so the result does not hang on timing.
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from models import AuditLog, Page
from modules.ecom.backend import authnet
from modules.ecom.backend.models import EcomCoupon, EcomTransaction, SellableExt
from modules.ecom.backend.routes import checkout as ecom_checkout
from modules.ecom.backend.tax import resolve_tax as real_resolve_tax
from modules.ecom.backend.tests.test_payment import (
    CHECKOUT,
    SHIPPING,
    configured_keys,  # noqa: F401 — fixture re-export
)
from modules.email.backend.models import EmailConfig

CODE = "ONCEONLY"


async def _shop_with_code(db_session: AsyncSession, *, max_uses: int) -> Page:
    """A shop that can sell, a plentiful good, and a capped code never used."""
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
            max_uses=max_uses,
        )
    )
    page = Page(slug=f"cap-{uuid.uuid4().hex[:8]}", title="Capped", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=2500,
            currency="USD",
            inventory_units=50,
        )
    )
    await db_session.commit()
    return page


def _checkout_body(page: Page, n: int) -> dict[str, Any]:
    return {
        "email": f"buyer{n}@example.com",
        "lines": [{"page_id": str(page.id), "quantity": 1}],
        "shipping": SHIPPING,
        "coupon_code": CODE,
    }


async def test_five_checkouts_with_a_one_use_code_create_one_concurrent(
    postgres_only: None,
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = await _shop_with_code(db_session, max_uses=1)

    async def _slow_tax(*args: Any, **kwargs: Any) -> Any:
        await asyncio.sleep(0.2)  # the span between the cap check and the commit
        return await real_resolve_tax(*args, **kwargs)

    monkeypatch.setattr(ecom_checkout, "resolve_tax", _slow_tax)

    results = await asyncio.gather(
        *(anon_client.post(CHECKOUT, json=_checkout_body(page, n)) for n in range(5))
    )

    codes = sorted(r.status_code for r in results)
    assert codes == [201, 409, 409, 409, 409], [r.text for r in results]
    refused = [r.json()["error"]["code"] for r in results if r.status_code == 409]
    assert refused == ["COUPON_INVALID"] * 4
    async with _session_factory() as s:
        carrying = (
            await s.execute(
                select(func.count())
                .select_from(EcomTransaction)
                .where(EcomTransaction.coupon_code == CODE)
            )
        ).scalar_one()
    assert carrying == 1


async def test_a_settlement_past_the_cap_counts_and_is_audited(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    _session_factory: async_sessionmaker[AsyncSession],
    configured_keys: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    page = await _shop_with_code(db_session, max_uses=1)
    res = await anon_client.post(CHECKOUT, json=_checkout_body(page, 0))
    assert res.status_code == 201, res.text
    txn_id = uuid.UUID(res.json()["transaction_id"])

    # The slot is spent elsewhere before this order pays (its hold lapsed and another order
    # took and settled the code): the cap is already met when this settlement lands.
    async with _session_factory() as s:
        coupon = (await s.execute(select(EcomCoupon).where(EcomCoupon.code == CODE))).scalar_one()
        coupon.uses = 1
        txn = await s.get(EcomTransaction, txn_id)
        assert txn is not None
        amount = txn.amount_cents
        await s.commit()

    async def _details(_ref: str) -> dict[str, object]:
        return {
            "transactionStatus": "capturedPendingSettlement",
            "settleAmount": f"{amount / 100:.2f}",
            "order": {"invoiceNumber": txn_id.hex[:20]},
        }

    monkeypatch.setattr(authnet, "get_transaction_details", _details)
    confirm = await anon_client.post(
        f"/api/modules/ecom/transactions/{txn_id}/confirm",
        params={"provider_transaction_id": "60000000001"},
    )
    assert confirm.status_code == 200, confirm.text
    assert confirm.json() == {"state": "paid"}

    async with _session_factory() as s:
        uses = (
            await s.execute(select(EcomCoupon.uses).where(EcomCoupon.code == CODE))
        ).scalar_one()
        over = (
            (
                await s.execute(
                    select(AuditLog).where(
                        AuditLog.action == "coupon.over_cap",
                        AuditLog.target_id == str(txn_id),
                    )
                )
            )
            .scalars()
            .all()
        )
    assert uses == 2  # the paid order is counted: `uses` never under-reports money taken
    assert len(over) == 1
    assert over[0].detail is not None
    assert over[0].detail["code"] == CODE
    assert over[0].detail["uses"] == 2
    assert over[0].detail["max_uses"] == 1
