"""Coupons (ecom08, ADR-0091 §3).

Vendored-instance context, like every module test.

The truth table AC-M9.03 asks for lives in `TestTruthTable`: {amount, percent, none} ×
free_shipping × {tier 1, tier 3} × {shipping taxable, not}, every total hand-computed in the
parametrize rows rather than derived from the implementation.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.coupons import (
    CouponInvalid,
    allocate_discount,
    check_coupon,
    count_use,
    discount_for,
    normalize_code,
)
from modules.ecom.backend.models import (
    EcomCoupon,
    EcomShippingTier,
    EcomTaxConfig,
    EcomTaxRate,
    EcomTransaction,
    SellableExt,
)
from modules.email.backend.models import EmailConfig

CHECKOUT = "/api/modules/ecom/checkout"
COUPONS = "/api/modules/ecom/coupons"

_SHIP_FL = {
    "name": "Heather",
    "line1": "1 Beach Drive",
    "city": "St. Petersburg",
    "region": "FL",
    "postal_code": "33701",
    "country": "US",
}


# --- pure arithmetic -------------------------------------------------------------------


@pytest.mark.parametrize(
    "subtotal,kind,value,expected",
    [
        (10_000, "amount", 1500, 1500),
        (1000, "amount", 1500, 1000),  # capped at the subtotal, never negative
        (10_000, "percent", 1000, 1000),  # 10.00%
        (1999, "percent", 1000, 200),  # 199.9 → 200, half up
        (1005, "percent", 500, 50),  # 50.25 → 50
        (10_000, "percent", 10_000, 10_000),  # 100% is the ceiling
        (10_000, "none", 0, 0),
        (0, "amount", 500, 0),
    ],
)
def test_discount_for_by_hand(subtotal: int, kind: str, value: int, expected: int) -> None:
    assert discount_for(subtotal, kind, value) == expected


@pytest.mark.parametrize(
    "totals,discount,expected",
    [
        ([1000, 1000], 500, [250, 250]),
        ([1000, 2000], 1000, [333, 667]),  # 333.3 / 666.6 → the remainder goes to the larger
        ([1000, 1000, 1000], 100, [34, 33, 33]),  # ties break to the earlier line
        ([1000], 5000, [1000]),  # capped at the total
        ([1000, 1000], 0, [0, 0]),
    ],
)
def test_allocate_discount_sums_exactly(
    totals: list[int], discount: int, expected: list[int]
) -> None:
    got = allocate_discount(totals, discount)
    assert got == expected
    assert sum(got) == min(discount, sum(totals))


def test_codes_normalise_to_upper() -> None:
    assert normalize_code("  family2025 ") == "FAMILY2025"


def _row(**over: object) -> EcomCoupon:
    base: dict[str, object] = {
        "tenant_id": "default",
        "code": "FAMILY",
        "kind": "percent",
        "value": 1000,
        "free_shipping": False,
        "enabled": True,
        "uses": 0,
    }
    base.update(over)
    return EcomCoupon(**base)


_NOW = datetime(2026, 9, 5, 12, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    "row,reason",
    [
        (None, "unknown"),
        (_row(enabled=False), "disabled"),
        (_row(enabled=False, active_to=_NOW - timedelta(days=1)), "disabled"),  # order matters
        (_row(active_from=_NOW + timedelta(hours=1)), "not_yet_active"),
        (_row(active_to=_NOW - timedelta(seconds=1)), "expired"),
        (_row(max_uses=3, uses=3), "exhausted"),
    ],
)
def test_every_refusal_names_its_reason(row: EcomCoupon | None, reason: str) -> None:
    with pytest.raises(CouponInvalid) as exc:
        check_coupon(row, now=_NOW)
    assert exc.value.reason == reason


def test_a_live_code_passes() -> None:
    check_coupon(
        _row(
            active_from=_NOW - timedelta(days=1),
            active_to=_NOW + timedelta(days=1),
            max_uses=3,
            uses=2,
        ),
        now=_NOW,
    )


# --- fixtures for the DB half ----------------------------------------------------------


async def _shop(db_session: AsyncSession) -> None:
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


async def _tiers(db_session: AsyncSession, *cents: int) -> None:
    for row in (await db_session.execute(select(EcomShippingTier))).scalars().all():
        await db_session.delete(row)
    await db_session.flush()
    bands = [(1, 2), (3, 6), (7, None)] if len(cents) == 3 else [(1, None)]
    for (lo, hi), amount in zip(bands, cents, strict=True):
        db_session.add(
            EcomShippingTier(tenant_id="default", min_items=lo, max_items=hi, cents=amount)
        )
    await db_session.commit()


async def _coupon(db_session: AsyncSession, **over: object) -> EcomCoupon:
    row = _row(**over)
    db_session.add(row)
    await db_session.commit()
    return row


async def _good(db_session: AsyncSession, *, price: int = 10_000) -> Page:
    page = Page(slug=f"g-{uuid.uuid4().hex[:8]}", title="Rockstar Woman", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=price,
            currency="USD",
            inventory_units=50,
        )
    )
    await db_session.commit()
    return page


async def _tax_fl(db_session: AsyncSession, *, shipping_taxable: bool) -> None:
    db_session.add(EcomTaxConfig(tenant_id="default", enabled=True))
    db_session.add(
        EcomTaxRate(
            tenant_id="default",
            state="FL",
            physical_rate_millipercent=7000,  # 7.000%
            event_rate_millipercent=0,
            shipping_taxable=shipping_taxable,
        )
    )
    await db_session.commit()


def _body(page: Page, qty: int, code: str | None) -> dict[str, object]:
    body: dict[str, object] = {
        "email": "buyer@example.com",
        "lines": [{"page_id": str(page.id), "quantity": qty}],
        "shipping": _SHIP_FL,
        "consent_version": "checkout-v2",  # ecom22: the page showed the general consent
    }
    if code is not None:
        body["coupon_code"] = code
    return body


# --- AC-M9.03: the truth table, hand-computed --------------------------------------------
#
# One $100.00 good, FL at 7.000%, tiers 700 / 1200 / 1800.
# Percent code = 10%, amount code = $15.00.


class TestTruthTable:
    @pytest.mark.parametrize(
        "kind,value,free,qty,taxable,expected",
        [
            # kind, value, free_shipping, qty, shipping_taxable → (discount, shipping, tax, total)
            # Tax is 7.000% of the DISCOUNTED goods base (+ shipping where the state taxes it).
            ("amount", 1500, False, 1, False, (1500, 700, 595, 9795)),  # 7% of 8500 = 595
            ("amount", 1500, True, 1, False, (1500, 0, 595, 9095)),
            ("percent", 1000, False, 1, False, (1000, 700, 630, 10_330)),  # 7% of 9000 = 630
            ("percent", 1000, True, 1, False, (1000, 0, 630, 9630)),
            ("none", 0, True, 1, False, (0, 0, 700, 10_700)),  # free-shipping-only code
            ("amount", 1500, False, 3, False, (1500, 1200, 1995, 31_695)),  # 7% of 28500 = 1995
            ("percent", 1000, False, 3, False, (3000, 1200, 1890, 30_090)),  # 7% of 27000 = 1890
            ("percent", 1000, False, 1, True, (1000, 700, 679, 10_379)),  # 7% of 9700 = 679
            ("percent", 1000, True, 1, True, (1000, 0, 630, 9630)),  # waived shipping is not taxed
            ("none", 0, True, 3, True, (0, 0, 2100, 32_100)),
        ],
    )
    async def test_totals_to_the_cent(
        self,
        anon_client: AsyncClient,
        db_session: AsyncSession,
        kind: str,
        value: int,
        free: bool,
        qty: int,
        taxable: bool,
        expected: tuple[int, int, int, int],
    ) -> None:
        await _shop(db_session)
        await _tiers(db_session, 700, 1200, 1800)
        await _tax_fl(db_session, shipping_taxable=taxable)
        await _coupon(db_session, code="CODE", kind=kind, value=value, free_shipping=free)
        good = await _good(db_session)
        res = await anon_client.post(CHECKOUT, json=_body(good, qty, "code"))
        assert res.status_code == 201, res.text
        body = res.json()
        discount, shipping, tax, total = expected
        assert (
            body["discount_cents"],
            body["shipping_cents"],
            body["tax_cents"],
            body["total_cents"],
        ) == (
            discount,
            shipping,
            tax,
            total,
        )
        assert body["coupon_code"] == "CODE"
        assert body["shipping_waived"] is free
        assert body["discount_display"] == (None if discount == 0 else f"${discount / 100:,.2f}")
        row = (
            await db_session.execute(
                select(EcomTransaction).where(
                    EcomTransaction.id == uuid.UUID(body["transaction_id"])
                )
            )
        ).scalar_one()
        assert (row.discount_cents, row.coupon_code, row.shipping_waived, row.amount_cents) == (
            discount,
            "CODE",
            free,
            total,
        )


# --- the refusals, end to end -------------------------------------------------------------


@pytest.mark.parametrize(
    "over,fragment",
    [
        ({"enabled": False}, "no longer active"),
        ({"active_from": _NOW + timedelta(days=365)}, "not active yet"),
        ({"active_to": _NOW - timedelta(days=365)}, "expired"),
        ({"max_uses": 1, "uses": 1}, "as many times as it can"),
    ],
)
async def test_an_unusable_code_is_a_named_409_and_nothing_is_written(
    anon_client: AsyncClient, db_session: AsyncSession, over: dict[str, object], fragment: str
) -> None:
    """AC-M9.04 — never a silent full-price order."""
    await _shop(db_session)
    await _coupon(db_session, code="CODE", **over)
    good = await _good(db_session)
    res = await anon_client.post(CHECKOUT, json=_body(good, 1, "code"))
    assert res.status_code == 409
    err = res.json()["error"]
    assert err["code"] == "COUPON_INVALID"
    assert fragment in err["message"]
    assert (await db_session.execute(select(EcomTransaction))).scalars().all() == []


async def test_an_unknown_code_is_refused_the_same_way(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    good = await _good(db_session)
    res = await anon_client.post(CHECKOUT, json=_body(good, 1, "nope"))
    assert res.status_code == 409
    assert "not one we recognise" in res.json()["error"]["message"]


async def test_no_code_means_no_discount_and_no_display_row(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    good = await _good(db_session)
    res = await anon_client.post(CHECKOUT, json=_body(good, 1, None))
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["discount_cents"] == 0 and body["discount_display"] is None
    assert body["coupon_code"] is None and body["shipping_waived"] is False


# --- AC-M9.05: uses count settled payments, not checkouts ---------------------------------


async def test_a_checkout_does_not_spend_the_code(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _shop(db_session)
    # Cap of 3: two live holds are allowed (holds count toward the cap since Cesar's review)
    # and the assertion is about `uses`, which only a settled payment may move.
    coupon = await _coupon(db_session, code="CODE", max_uses=3)
    good = await _good(db_session)
    for _ in range(2):
        res = await anon_client.post(CHECKOUT, json=_body(good, 1, "code"))
        assert res.status_code == 201, res.text
    await db_session.refresh(coupon)
    assert coupon.uses == 0


async def test_count_use_increments_once_and_tolerates_a_deleted_code(
    db_session: AsyncSession,
) -> None:
    coupon = await _coupon(db_session, code="CODE")
    await count_use(db_session, tenant_id="default", code="CODE")
    await db_session.commit()
    await db_session.refresh(coupon)
    assert coupon.uses == 1
    await count_use(db_session, tenant_id="default", code="GONE")  # no error, nothing to count
    await count_use(db_session, tenant_id="default", code=None)


# --- the editor routes ---------------------------------------------------------------------


async def test_replace_keeps_uses_on_a_surviving_code(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _coupon(db_session, code="KEEP", uses=4)
    await _coupon(db_session, code="DROP")
    res = await editor_client.put(
        COUPONS,
        json={
            "coupons": [
                {"code": "keep", "kind": "percent", "value": 1500, "free_shipping": True},
                {"code": "NEW", "kind": "none", "free_shipping": True},
            ]
        },
    )
    assert res.status_code == 200, res.text
    by_code = {c["code"]: c for c in res.json()["coupons"]}
    assert set(by_code) == {"KEEP", "NEW"}
    assert by_code["KEEP"]["uses"] == 4 and by_code["KEEP"]["value"] == 1500
    assert by_code["NEW"]["uses"] == 0


# ADR-0105 canon rule 5 (John, 2026-10-01: "always make default sort with most recent item first").
# The list reads newest first by created_at, and an edit (an upsert on `code`) does not make an
# old code new: only the code that didn't exist before moves to the top.
async def test_codes_read_newest_first_and_an_edit_keeps_a_codes_place(
    editor_client: AsyncClient, db_session: AsyncSession
) -> None:
    await _coupon(db_session, code="OLDEST", created_at=_NOW - timedelta(days=30))
    await _coupon(db_session, code="MIDDLE", created_at=_NOW - timedelta(days=10))
    await _coupon(db_session, code="NEWEST", created_at=_NOW - timedelta(days=1))
    res = await editor_client.get(COUPONS)
    assert [c["code"] for c in res.json()["coupons"]] == ["NEWEST", "MIDDLE", "OLDEST"]

    res = await editor_client.put(
        COUPONS,
        json={
            "coupons": [
                {"code": "OLDEST", "kind": "percent", "value": 2000},  # edited, still oldest
                {"code": "MIDDLE", "kind": "percent", "value": 1000},
                {"code": "NEWEST", "kind": "percent", "value": 1000},
                {"code": "BRANDNEW", "kind": "amount", "value": 500},
            ]
        },
    )
    assert res.status_code == 200, res.text
    assert [c["code"] for c in res.json()["coupons"]] == ["BRANDNEW", "NEWEST", "MIDDLE", "OLDEST"]


@pytest.mark.parametrize(
    "coupon",
    [
        {"code": "X", "kind": "percent", "value": 10_001},
        {"code": "X", "kind": "none", "value": 5, "free_shipping": True},
        {"code": "X", "kind": "none"},  # does nothing
        {"code": "bad code", "kind": "amount", "value": 100},
    ],
)
async def test_an_incoherent_coupon_is_a_422(
    editor_client: AsyncClient, coupon: dict[str, object]
) -> None:
    res = await editor_client.put(COUPONS, json={"coupons": [coupon]})
    assert res.status_code == 422, res.text


async def test_coupons_are_editor_only(anon_client: AsyncClient) -> None:
    assert (await anon_client.get(COUPONS)).status_code in (401, 403)


async def test_live_holds_count_toward_max_uses(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Cesar's review — two buyers inside the 30-minute hold cannot both pass a one-use cap."""
    await _shop(db_session)
    await _coupon(db_session, code="ONCE", max_uses=1)
    good = await _good(db_session)
    first = await anon_client.post(CHECKOUT, json=_body(good, 1, "once"))
    assert first.status_code == 201, first.text
    second = await anon_client.post(CHECKOUT, json=_body(good, 1, "once"))
    assert second.status_code == 409
    assert "as many times" in second.json()["error"]["message"]


async def test_a_naive_window_edge_is_a_422(editor_client: AsyncClient) -> None:
    res = await editor_client.put(
        COUPONS,
        json={
            "coupons": [
                {
                    "code": "FALL",
                    "kind": "percent",
                    "value": 1000,
                    "active_from": "2026-10-01T00:00:00",
                    "active_to": "2026-11-01T00:00:00Z",
                }
            ]
        },
    )
    assert res.status_code == 422, res.text


async def test_a_free_order_settles_at_checkout(
    anon_client: AsyncClient, db_session: AsyncSession
) -> None:
    """Cesar's review — a 100% code with free shipping leaves nothing to charge; the order is
    paid on the spot through the same path a card takes, never a hold nothing can settle."""
    await _shop(db_session)
    await _tiers(db_session, 700, 1200, 1800)
    await _coupon(db_session, code="FREEBIE", kind="percent", value=10_000, free_shipping=True)
    good = await _good(db_session)
    res = await anon_client.post(CHECKOUT, json=_body(good, 1, "freebie"))
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["total_cents"] == 0 and body["state"] == "paid"
    row = (
        await db_session.execute(
            select(EcomTransaction).where(EcomTransaction.id == uuid.UUID(body["transaction_id"]))
        )
    ).scalar_one()
    assert row.state == "paid"
