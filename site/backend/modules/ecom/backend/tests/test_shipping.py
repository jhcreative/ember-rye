"""Per-order tiered shipping (ecom08, ADR-0091 §2).

Vendored-instance context, like every module test.

WHAT THIS FILE IS FOR. The tier table is the merchant's declaration of what a box costs to
send, and the ways it can go wrong are quiet: a gap that leaves a three-item order with no
price, an overlap that charges whichever row came first, a service that moved the tier by
being in the cart. None of those raise on their own. They are all asserted here, and the
boundary cases are hand-listed in the test names rather than derived from the code.
"""

from __future__ import annotations

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import EcomShippingTier, EcomTransaction, SellableExt
from modules.ecom.backend.shipping import (
    InvalidTiers,
    ShippingUnconfigured,
    TierSpec,
    resolve_shipping,
    tier_for,
    validate_tiers,
)
from modules.email.backend.models import EmailConfig

CHECKOUT = "/api/modules/ecom/checkout"
SHIPPING = "/api/modules/ecom/shipping"

RSB = [TierSpec(1, 2, 700), TierSpec(3, 6, 1200), TierSpec(7, None, 1800)]

_SHIP = {
    "name": "Heather",
    "line1": "1 Beach Drive",
    "city": "St. Petersburg",
    "region": "FL",
    "postal_code": "33701",
    "country": "US",
}


# --- the validator, hand-listed --------------------------------------------------------


def test_a_valid_table_comes_back_sorted() -> None:
    assert validate_tiers(list(reversed(RSB))) == RSB


def test_empty_is_valid_here_and_refused_only_at_checkout() -> None:
    assert validate_tiers([]) == []


@pytest.mark.parametrize(
    "tiers,fragment",
    [
        ([TierSpec(2, None, 100)], "first tier must start at 1"),
        ([TierSpec(1, 2, 100), TierSpec(4, None, 200)], "gap"),
        ([TierSpec(1, 3, 100), TierSpec(3, None, 200)], "overlap"),
        ([TierSpec(1, 2, 100), TierSpec(3, 6, 200)], "last tier must be open-ended"),
        ([TierSpec(1, None, 100), TierSpec(2, None, 200)], "open-ended, so nothing can follow"),
        ([TierSpec(1, 2, -1)], "cannot be negative"),
        ([TierSpec(3, 2, 100)], "ends before it begins"),
    ],
)
def test_every_broken_shape_is_refused_by_name(tiers: list[TierSpec], fragment: str) -> None:
    with pytest.raises(InvalidTiers) as exc:
        validate_tiers(tiers)
    assert fragment in str(exc.value)


@pytest.mark.parametrize(
    "count,expected",
    [(1, 700), (2, 700), (3, 1200), (6, 1200), (7, 1800), (20, 1800)],
)
def test_boundaries_land_on_the_right_tier(count: int, expected: int) -> None:
    """AC-M9.01 — at, below and above each edge, by hand."""
    tier = tier_for(RSB, count)
    assert tier is not None and tier.cents == expected


def test_zero_items_has_no_tier() -> None:
    assert tier_for(RSB, 0) is None


# --- the resolver against rows -----------------------------------------------------------


async def _set(db_session: AsyncSession, tiers: list[TierSpec]) -> None:
    for row in (await db_session.execute(select(EcomShippingTier))).scalars().all():
        await db_session.delete(row)
    await db_session.flush()
    for t in tiers:
        db_session.add(
            EcomShippingTier(
                tenant_id="default", min_items=t.min_items, max_items=t.max_items, cents=t.cents
            )
        )
    await db_session.commit()


async def test_no_physical_items_means_nothing_to_ship_and_no_record(
    db_session: AsyncSession,
) -> None:
    await _set(db_session, [])
    out = await resolve_shipping(db_session, tenant_id="default", physical_items=0)
    assert out.cents == 0 and out.tier is None and out.as_record() is None


async def test_an_empty_table_refuses_a_physical_item(db_session: AsyncSession) -> None:
    await _set(db_session, [])
    with pytest.raises(ShippingUnconfigured):
        await resolve_shipping(db_session, tenant_id="default", physical_items=1)


async def test_the_record_names_the_tier_that_priced_the_box(db_session: AsyncSession) -> None:
    await _set(db_session, RSB)
    out = await resolve_shipping(db_session, tenant_id="default", physical_items=4)
    assert out.cents == 1200
    assert out.as_record() == {"physical_items": 4, "min_items": 3, "max_items": 6, "cents": 1200}


# --- the routes --------------------------------------------------------------------------


async def test_editor_writes_the_table_and_reads_it_back_sorted(
    editor_client: AsyncClient,
) -> None:
    res = await editor_client.put(
        SHIPPING,
        json={
            "tiers": [
                {"min_items": 7, "max_items": None, "cents": 1800},
                {"min_items": 1, "max_items": 2, "cents": 700},
                {"min_items": 3, "max_items": 6, "cents": 1200},
            ]
        },
    )
    assert res.status_code == 200, res.text
    assert [t["min_items"] for t in res.json()["tiers"]] == [1, 3, 7]
    again = await editor_client.get(SHIPPING)
    assert again.json() == res.json()


async def test_a_gap_is_refused_with_the_reason(editor_client: AsyncClient) -> None:
    """AC-M9.02 — the merchant fixes the table, not a buyer at checkout."""
    res = await editor_client.put(
        SHIPPING,
        json={
            "tiers": [
                {"min_items": 1, "max_items": 2, "cents": 700},
                {"min_items": 4, "cents": 900},
            ]
        },
    )
    assert res.status_code == 422
    body = res.json()["error"]
    assert body["code"] == "SHIPPING_TIERS_INVALID"
    assert "gap" in body["message"]


async def test_the_table_is_editor_only(anon_client: AsyncClient) -> None:
    assert (await anon_client.get(SHIPPING)).status_code in (401, 403)
    assert (await anon_client.put(SHIPPING, json={"tiers": []})).status_code in (401, 403)


# --- checkout uses it ---------------------------------------------------------------------


async def _shop(db_session: AsyncSession) -> None:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


async def _sellable(
    db_session: AsyncSession, *, kind: str = "physical_good", price: int = 1000
) -> Page:
    page = Page(slug=f"s-{uuid.uuid4().hex[:8]}", title="Rockstar Woman", status="published")
    db_session.add(page)
    await db_session.flush()
    extra: dict[str, object] = (
        {"inventory_units": 50} if kind == "physical_good" else {"bookable": "offered"}
    )
    db_session.add(
        SellableExt(page_id=page.id, sellable_kind=kind, price_cents=price, currency="USD", **extra)
    )
    await db_session.commit()
    return page


async def test_checkout_counts_physical_items_only(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Two tees and a planning fee is a two-item box — the service never moves the tier."""
    await _shop(db_session)
    await _set(db_session, RSB)
    tee = await _sellable(db_session)
    fee = await _sellable(db_session, kind="service", price=50_000)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [
                {"page_id": str(tee.id), "quantity": 2},
                {"page_id": str(fee.id), "quantity": 1},
            ],
            "shipping": _SHIP,
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["shipping_cents"] == 700
    assert body["total_cents"] == 2000 + 50_000 + 700
    row = (
        await db_session.execute(
            select(EcomTransaction).where(EcomTransaction.id == uuid.UUID(body["transaction_id"]))
        )
    ).scalar_one()
    assert row.shipping_breakdown == {
        "physical_items": 2,
        "min_items": 1,
        "max_items": 2,
        "cents": 700,
    }


async def test_seven_items_across_two_lines_reach_the_top_tier(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    await _set(db_session, RSB)
    a = await _sellable(db_session)
    b = await _sellable(db_session)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(a.id), "quantity": 4}, {"page_id": str(b.id), "quantity": 3}],
            "shipping": _SHIP,
        },
    )
    assert res.status_code == 201, res.text
    assert res.json()["shipping_cents"] == 1800


async def test_a_shop_with_no_tiers_refuses_rather_than_guessing(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    await _set(db_session, [])
    tee = await _sellable(db_session)
    res = await anon_client.post(
        CHECKOUT,
        json={
            "email": "buyer@example.com",
            "lines": [{"page_id": str(tee.id), "quantity": 1}],
            "shipping": _SHIP,
        },
    )
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "SHIPPING_NOT_CONFIGURED"
    # Nothing was written: a refused checkout takes no hold on anyone's stock.
    assert (await db_session.execute(select(EcomTransaction))).scalars().all() == []


async def test_a_service_only_cart_never_consults_the_table(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    await _set(db_session, [])  # would refuse a physical good
    fee = await _sellable(db_session, kind="service", price=50_000)
    res = await anon_client.post(
        CHECKOUT,
        json={"email": "buyer@example.com", "lines": [{"page_id": str(fee.id), "quantity": 1}]},
    )
    assert res.status_code == 201, res.text
    assert res.json()["shipping_cents"] == 0
