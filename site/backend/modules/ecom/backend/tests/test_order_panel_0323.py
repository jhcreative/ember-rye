"""BACKLOG-0323, John's 2026-10-03 amendment — the order's side panel reads everything stored.

"side panel should also show note & gift info - improve data and feature now." Two facts the
transaction already holds and `OrderRead` never carried:

- `payment_ref`: the processor's transaction id (`provider_ref`, ecom18). A refund is executed in
  the processor's portal, and this is the number the owner searches it by.
- `tax_lines`: how the tax was reached, from `tax_breakdown` as of the sale (state, rate), so the
  panel and Copy order read "Tax (OH 7.25%)" from what was charged, never from today's rate rows.

Nothing new is collected at checkout. Vendored-instance context, like every module test.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend.models import EcomTransaction, EcomTransactionLine

ORDERS = "/api/modules/ecom/orders"
AT = datetime(2026, 9, 30, 18, 50, tzinfo=UTC)


async def _order(
    db: AsyncSession,
    *,
    provider_ref: str | None = None,
    tax_breakdown: list[dict[str, Any]] | None = None,
    tax_cents: int = 0,
) -> EcomTransaction:
    row = EcomTransaction(
        id=uuid.uuid4(),
        tenant_id="default",
        contact_ref="buyer@example.com",
        buyer_email="buyer@example.com",
        normalized_email="buyer@example.com",
        currency="USD",
        subtotal_cents=3200,
        tax_cents=tax_cents,
        tax_breakdown=tax_breakdown,
        amount_cents=3200 + tax_cents,
        provider_ref=provider_ref,
        state="paid",
        expires_at=AT + timedelta(minutes=30),
        created_at=AT,
        updated_at=AT,
    )
    db.add(row)
    await db.flush()
    db.add(
        EcomTransactionLine(
            transaction_id=row.id,
            tenant_id="default",
            page_id=uuid.uuid4(),
            title="Calm Tea",
            slug="calm-tea",
            sellable_kind="physical_good",
            quantity=2,
            unit_price_cents=1600,
            currency="USD",
            sku="CT-S",
            created_at=AT,
        )
    )
    await db.commit()
    return row


def _group(state: str, kind: str, rate: int, tax: int) -> dict[str, Any]:
    return {
        "state": state,
        "kind": kind,
        "rate_millipercent": rate,
        "base_cents": 3200,
        "tax_cents": tax,
        "shipping_included": False,
    }


async def test_the_order_carries_the_processors_transaction_id(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    settled = await _order(db_session, provider_ref="60212345678")
    free = await _order(db_session)

    got = (await editor_client.get(f"{ORDERS}/{settled.id}")).json()
    assert got["payment_ref"] == "60212345678"
    assert (await editor_client.get(f"{ORDERS}/{free.id}")).json()["payment_ref"] is None

    # The list reads the same record: the panel opened from a row needs no second fetch.
    page = (await editor_client.get(ORDERS, params={"state": "paid"})).json()
    by_id = {o["id"]: o for o in page["items"]}
    assert by_id[str(settled.id)]["payment_ref"] == "60212345678"


async def test_the_tax_reads_as_charged_state_and_rate_from_the_breakdown(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    taxed = await _order(
        db_session,
        tax_cents=232 + 50,
        tax_breakdown=[
            _group("OH", "physical_good", 7250, 232),
            _group("OH", "service", 7250, 50),
            _group("KY", "physical_good", 6000, 0),
        ],
    )
    untaxed = await _order(db_session)

    lines = (await editor_client.get(f"{ORDERS}/{taxed.id}")).json()["tax_lines"]
    assert lines == [
        {"state": "OH", "rate_percent": "7.25", "tax_cents": 282},
        {"state": "KY", "rate_percent": "6", "tax_cents": 0},
    ]
    # NULL breakdown — no tax was computed — is an empty list, never an invented zero-rate row.
    assert (await editor_client.get(f"{ORDERS}/{untaxed.id}")).json()["tax_lines"] == []
