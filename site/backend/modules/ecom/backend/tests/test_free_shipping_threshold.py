"""BACKLOG-0197 — free shipping over $N: one number the merchant sets once, that the checkout
enforces, the storefront quotes and the export carries.

The rule (ADR-0091 §3, amended): subtotal → discount → SHIPPABLE subtotal (the discounted
value of the physical goods) → tier → waived if the threshold is met OR the coupon says so →
tax. The threshold is judged AFTER the discount, on the goods that ship. Every total below is
hand-computed; the ticket's seven acceptance criteria are the section headings.
"""

from __future__ import annotations

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import (
    EcomConfig,
    EcomCoupon,
    EcomShippingTier,
    EcomTaxConfig,
    EcomTaxRate,
    EcomTransaction,
    SellableExt,
)
from modules.ecom.backend.portability import export_module
from modules.ecom.backend.shipping import threshold_waives
from modules.email.backend.models import EmailConfig

CHECKOUT = "/api/modules/ecom/checkout"
SHIPPING = "/api/modules/ecom/shipping"
STOREFRONT = "/api/modules/ecom/storefront"

_SHIP = {
    "name": "Heather",
    "line1": "1 Beach Drive",
    "city": "St. Petersburg",
    "region": "FL",
    "postal_code": "33701",
    "country": "US",
}


# --- the rule, without a session --------------------------------------------------------


@pytest.mark.parametrize(
    "threshold,shippable,waived",
    [
        (None, 1_000_000, False),  # no threshold: never
        (15_000, 15_000, True),  # at the line
        (15_000, 14_999, False),  # a cent under
        (0, 0, True),  # "always free" is a threshold a shop may set
    ],
)
def test_threshold_waives_by_hand(threshold: int | None, shippable: int, waived: bool) -> None:
    assert threshold_waives(threshold, shippable) is waived


# --- fixtures ---------------------------------------------------------------------------


async def _shop(db_session: AsyncSession, *, free_over: int | None) -> None:
    """A shop that charges $5 to ship (the conftest seeds a free tier — replaced here) and
    carries the threshold under test on its config row."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    for row in (await db_session.execute(select(EcomShippingTier))).scalars().all():
        await db_session.delete(row)
    for cfg in (await db_session.execute(select(EcomConfig))).scalars().all():
        await db_session.delete(cfg)
    await db_session.flush()
    db_session.add(EcomShippingTier(tenant_id="default", min_items=1, max_items=None, cents=500))
    db_session.add(EcomConfig(tenant_id="default", free_over_cents=free_over))
    await db_session.commit()


async def _sellable(
    db_session: AsyncSession, *, kind: str = "physical_good", price: int = 10_000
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


async def _coupon(
    db_session: AsyncSession, *, kind: str, value: int, free_shipping: bool = False
) -> None:
    db_session.add(
        EcomCoupon(
            tenant_id="default",
            code="CODE",
            kind=kind,
            value=value,
            free_shipping=free_shipping,
            enabled=True,
            uses=0,
        )
    )
    await db_session.commit()


async def _checkout(
    client: AsyncClient, lines: list[tuple[Page, int]], *, code: str | None = None
) -> dict[str, object]:
    body: dict[str, object] = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(p.id), "quantity": q} for p, q in lines],
        "shipping": _SHIP,
    }
    if code:
        body["coupon_code"] = code
    res = await client.post(CHECKOUT, json=body)
    assert res.status_code == 201, res.text
    return dict(res.json())


async def _stored(db_session: AsyncSession, body: dict[str, object]) -> EcomTransaction:
    return (
        await db_session.execute(
            select(EcomTransaction).where(
                EcomTransaction.id == uuid.UUID(str(body["transaction_id"]))
            )
        )
    ).scalar_one()


# --- AC-1: at the line, waived with the reason; a cent under, charged ---------------------


async def test_ac1_at_the_line_waived_as_threshold(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=15_000)
    tee = await _sellable(db_session, price=7_500)
    body = await _checkout(anon_client, [(tee, 2)])  # $150.00 exactly
    assert body["shipping_cents"] == 0
    assert body["shipping_waived"] is True
    assert body["shipping_waived_reason"] == "threshold"
    assert body["total_cents"] == 15_000
    row = await _stored(db_session, body)
    assert row.shipping_waived is True and row.shipping_waived_reason == "threshold"
    # The tier that WOULD have priced the box is still recorded — the waiver is a fact
    # about this order, not an erasure of the table.
    assert row.shipping_breakdown == {
        "physical_items": 2,
        "min_items": 1,
        "max_items": None,
        "cents": 500,
    }


async def test_ac1_a_cent_under_is_charged(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=15_000)
    tee = await _sellable(db_session, price=14_999)
    body = await _checkout(anon_client, [(tee, 1)])
    assert body["shipping_cents"] == 500
    assert body["shipping_waived"] is False
    assert body["shipping_waived_reason"] is None
    assert body["total_cents"] == 14_999 + 500


# --- AC-2: judged AFTER the discount ------------------------------------------------------


async def test_ac2_a_percent_code_can_drop_a_cart_under_the_line(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """$160 − 10% = $144 < $150 → shipping charged. The code cannot carry the cart over."""
    await _shop(db_session, free_over=15_000)
    await _coupon(db_session, kind="percent", value=1000)
    tee = await _sellable(db_session, price=16_000)
    body = await _checkout(anon_client, [(tee, 1)], code="CODE")
    assert body["discount_cents"] == 1_600
    assert body["shipping_cents"] == 500
    assert body["shipping_waived_reason"] is None
    assert body["total_cents"] == 16_000 - 1_600 + 500


async def test_ac2_an_amount_code_that_keeps_the_cart_over_the_line_is_waived(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """$160 − $5 = $155 ≥ $150 → waived, and the reason is the threshold (the code said
    nothing about shipping)."""
    await _shop(db_session, free_over=15_000)
    await _coupon(db_session, kind="amount", value=500)
    tee = await _sellable(db_session, price=16_000)
    body = await _checkout(anon_client, [(tee, 1)], code="CODE")
    assert body["shipping_cents"] == 0
    assert body["shipping_waived_reason"] == "threshold"
    assert body["total_cents"] == 16_000 - 500


# --- AC-3: coupon AND threshold → the coupon wins the label --------------------------------


async def test_ac3_a_free_shipping_code_over_the_line_is_labelled_coupon(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=15_000)
    await _coupon(db_session, kind="none", value=0, free_shipping=True)
    tee = await _sellable(db_session, price=20_000)
    body = await _checkout(anon_client, [(tee, 1)], code="CODE")
    assert body["shipping_cents"] == 0
    assert body["shipping_waived_reason"] == "coupon"
    assert (await _stored(db_session, body)).shipping_waived_reason == "coupon"


# --- AC-4: only the goods that ship count -------------------------------------------------


async def test_ac4_a_service_only_cart_never_meets_the_threshold(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=15_000)
    fee = await _sellable(db_session, kind="service", price=50_000)
    res = await anon_client.post(
        CHECKOUT,
        json={"email": "b@example.com", "lines": [{"page_id": str(fee.id), "quantity": 1}]},
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["shipping_cents"] == 0
    assert body["shipping_waived"] is False
    assert body["shipping_waived_reason"] is None


async def test_ac4_a_service_in_the_cart_does_not_carry_the_tee_over_the_line(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """A $500 planning fee + a $20 tee: the SHIPPABLE subtotal is $20. Shipping is charged."""
    await _shop(db_session, free_over=15_000)
    fee = await _sellable(db_session, kind="service", price=50_000)
    tee = await _sellable(db_session, price=2_000)
    body = await _checkout(anon_client, [(fee, 1), (tee, 1)])
    assert body["shipping_cents"] == 500
    assert body["shipping_waived_reason"] is None
    assert body["total_cents"] == 52_000 + 500


# --- AC-5: no threshold → v0.9.89 behaviour, byte for byte ---------------------------------


async def test_ac5_no_threshold_charges_the_tier(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=None)
    tee = await _sellable(db_session, price=100_000)
    body = await _checkout(anon_client, [(tee, 3)])
    assert body["shipping_cents"] == 500
    assert body["shipping_waived"] is False
    assert body["shipping_waived_reason"] is None


# --- AC-6: the public read and the export -------------------------------------------------


async def test_ac6_the_storefront_quotes_the_line_and_the_export_carries_it(
    editor_client: AsyncClient, anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    assert (await anon_client.get(STOREFRONT)).json()["free_shipping_over_display"] is None
    one_tier = [{"min_items": 1, "max_items": None, "cents": 500}]
    r = await editor_client.put(SHIPPING, json={"tiers": one_tier, "free_over_cents": 15_000})
    assert r.status_code == 200, r.text
    assert r.json()["free_over_cents"] == 15_000
    assert (await editor_client.get(SHIPPING)).json()["free_over_cents"] == 15_000
    assert (await anon_client.get(STOREFRONT)).json()["free_shipping_over_display"] == "$150"
    # Cents show only when they are not zero — the same formatter as every price on the site.
    await editor_client.put(SHIPPING, json={"tiers": one_tier, "free_over_cents": 123_450})
    assert (await anon_client.get(STOREFRONT)).json()["free_shipping_over_display"] == "$1234.50"
    data = await export_module(db_session)
    assert [c["free_over_cents"] for c in data["config"]] == [123_450]
    # A PUT that omits the line clears it — the table and the line are ONE statement.
    await editor_client.put(SHIPPING, json={"tiers": one_tier})
    assert (await editor_client.get(SHIPPING)).json()["free_over_cents"] is None
    assert (await anon_client.get(STOREFRONT)).json()["free_shipping_over_display"] is None
    # Negative is refused at the edge; anonymous cannot write it.
    bad = await editor_client.put(SHIPPING, json={"tiers": [], "free_over_cents": -1})
    assert bad.status_code == 422
    anon = await anon_client.put(SHIPPING, json={"tiers": [], "free_over_cents": 0})
    assert anon.status_code == 401


# --- AC-7: a waived line is taxed at $0 where shipping is taxable --------------------------


async def test_ac7_a_waived_line_carries_no_shipping_tax(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session, free_over=15_000)
    db_session.add(EcomTaxConfig(tenant_id="default", enabled=True))
    db_session.add(
        EcomTaxRate(
            tenant_id="default",
            state="FL",
            physical_rate_millipercent=7000,
            event_rate_millipercent=0,
            shipping_taxable=True,
        )
    )
    await db_session.commit()
    tee = await _sellable(db_session, price=20_000)
    body = await _checkout(anon_client, [(tee, 1)])
    assert body["shipping_cents"] == 0
    assert body["shipping_waived_reason"] == "threshold"
    assert body["tax_cents"] == 1_400  # 7% of $200, and 7% of $0 shipping
    assert body["total_cents"] == 20_000 + 1_400
