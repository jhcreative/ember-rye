"""Coupons (ecom08).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import (
    EcomCoupon,
)
from ..schemas import (
    CouponRead,
    CouponsRead,
    CouponsWrite,
)
from ._common import _EDITOR_DEP, _SESSION_DEP, _TENANT

router = APIRouter()

# ── Coupons (ecom08) ─────────────────────────────────────────────────────────────────────

# ── Coupons (ecom08) ─────────────────────────────────────────────────────────────────────


async def _coupon_rows(session: AsyncSession) -> list[EcomCoupon]:
    return list(
        (
            await session.execute(
                select(EcomCoupon)
                .where(EcomCoupon.tenant_id == _TENANT)
                # Newest first (ADR-0105 canon rule 5). created_at survives an edit: the save
                # upserts on `code`, so only a NEW code (or a renamed one) is new.
                .order_by(EcomCoupon.created_at.desc(), EcomCoupon.code)
            )
        )
        .scalars()
        .all()
    )


def _coupons_read(rows: list[EcomCoupon]) -> CouponsRead:
    return CouponsRead(
        coupons=[
            CouponRead(
                code=r.code,
                kind=r.kind,  # type: ignore[arg-type]  # CHECK constraint holds kind to the Literal
                value=r.value,
                free_shipping=r.free_shipping,
                active_from=r.active_from,
                active_to=r.active_to,
                max_uses=r.max_uses,
                enabled=r.enabled,
                uses=r.uses,
            )
            for r in rows
        ]
    )


@router.get("/coupons", response_model=CouponsRead)
async def read_coupons(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> CouponsRead:
    """Every code the shop has, with its settled-use count. Editor-only: the list is not a
    public resource, and publishing it would be handing out every discount at once."""
    return _coupons_read(await _coupon_rows(session))


@router.put("/coupons", response_model=CouponsRead)
async def write_coupons(
    payload: CouponsWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> CouponsRead:
    """Replace the code list, keyed on `code`.

    A code that is present in both the stored set and the payload is UPDATED in place so its
    `uses` count survives — the count is history, and a merchant editing an expiry date must
    not reset it. A code absent from the payload is deleted; a new one is inserted at zero.
    """
    existing = {r.code: r for r in await _coupon_rows(session)}
    wanted = {c.code: c for c in payload.coupons}
    for code, row in existing.items():
        if code not in wanted:
            await session.delete(row)
    for code, c in wanted.items():
        target = existing.get(code)
        if target is None:
            target = EcomCoupon(tenant_id=_TENANT, code=code)
            session.add(target)
        row = target
        row.kind = c.kind
        row.value = c.value
        row.free_shipping = c.free_shipping
        row.active_from = c.active_from
        row.active_to = c.active_to
        row.max_uses = c.max_uses
        row.enabled = c.enabled
    await session.commit()
    return _coupons_read(await _coupon_rows(session))
