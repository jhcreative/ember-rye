"""Shipping tiers (ecom08).

Moved verbatim out of `router.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, status

# THE HARD DEPENDENCY, IN CODE. `module.json` declares `requires.modules: ["email"]`, so
# the scaffold refuses `--module ecom` without it (ADR-0054) and this import cannot fail in
# a real instance. Importing the email module directly is the honest expression of that
# dependency: capturing the buyer into the ESP IS how a customer comes to exist
# (ECOM-FRESH-00 principle 1), so a checkout that could not reach this seam would not be a
# checkout this product wants to ship.
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError

from ..models import (
    EcomConfig,
    EcomShippingTier,
)
from ..schemas import (
    ShippingConfigRead,
    ShippingConfigWrite,
    ShippingTierRead,
)
from ..shipping import (
    InvalidTiers,
    TierSpec,
    validate_tiers,
)
from ._common import _EDITOR_DEP, _SESSION_DEP, _TENANT, _config_row, _return_category, _tier_rows

router = APIRouter()

# ── Shipping tiers (ecom08) ──────────────────────────────────────────────────────────────


def _shipping_read(rows: list[EcomShippingTier], config: EcomConfig | None) -> ShippingConfigRead:
    return ShippingConfigRead(
        tiers=[
            ShippingTierRead(min_items=r.min_items, max_items=r.max_items, cents=r.cents)
            for r in rows
        ],
        free_over_cents=config.free_over_cents if config else None,
        ships_to_country=config.ships_to_country if config else None,
        return_policy_category=_return_category(config),
        return_days=config.return_days if config else None,
        returns_path=config.returns_path if config else None,
        gift_enabled=bool(config and config.gift_enabled),
        gift_placeholder=config.gift_placeholder if config else None,
    )


@router.get("/shipping", response_model=ShippingConfigRead)
async def read_shipping_config(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ShippingConfigRead:
    """The shop's per-order shipping tiers and its free-over line, for the Orders tab."""
    return _shipping_read(await _tier_rows(session), await _config_row(session))


@router.put("/shipping", response_model=ShippingConfigRead)
async def write_shipping_config(
    payload: ShippingConfigWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> ShippingConfigRead:
    """Replace the tier table — validated as a SET before a row is written.

    A gap, an overlap, or a missing open-ended tier is refused with the reason named, so the
    merchant fixes the table rather than discovering at a buyer's checkout that a three-item
    order has no price (see `shipping.validate_tiers`).
    """
    try:
        tiers = validate_tiers([TierSpec(t.min_items, t.max_items, t.cents) for t in payload.tiers])
    except InvalidTiers as exc:
        raise AppError(
            "SHIPPING_TIERS_INVALID", status=status.HTTP_422_UNPROCESSABLE_ENTITY, message=str(exc)
        ) from exc
    for existing in await _tier_rows(session):
        await session.delete(existing)
    await session.flush()
    for tier in tiers:
        session.add(
            EcomShippingTier(
                tenant_id=_TENANT,
                min_items=tier.min_items,
                max_items=tier.max_items,
                cents=tier.cents,
            )
        )
    # The free-over line (BACKLOG-0197) is part of the same statement and is written with the
    # table — every PUT states it (null = none), the way the table itself is a REPLACE.
    config = await _config_row(session)
    if config is None:
        config = EcomConfig(tenant_id=_TENANT)
        session.add(config)
    config.free_over_cents = payload.free_over_cents
    # BACKLOG-0220 — the Offer's shipping-and-returns statement, applied field by field only
    # when the request carries it (an older client's bands-only PUT leaves it as it is).
    sent = payload.model_fields_set
    if "ships_to_country" in sent:
        config.ships_to_country = payload.ships_to_country
    # The window travels WITH its category (the schema checks the pair), so a stored
    # category and a stored window can never disagree.
    if "return_policy_category" in sent:
        config.return_policy_category = payload.return_policy_category
        config.return_days = payload.return_days
    if "returns_path" in sent:
        config.returns_path = payload.returns_path
    # BACKLOG-0325 — the gift offer, the same rule: omitted (or null) is "leave it".
    if payload.gift_enabled is not None:
        config.gift_enabled = payload.gift_enabled
    # BACKLOG-0370 — the card box's placeholder, when sent. Already one clean line or None
    # (`shop_words.GiftPlaceholderIn`); None stores NULL, which reads as the default.
    if "gift_placeholder" in sent:
        config.gift_placeholder = payload.gift_placeholder
    await session.commit()
    return _shipping_read(await _tier_rows(session), config)
