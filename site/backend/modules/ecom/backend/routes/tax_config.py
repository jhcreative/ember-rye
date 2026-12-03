"""Sales tax configuration, the editor surface (ecom06).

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
    EcomTaxConfig,
    EcomTaxRate,
)
from ..schemas import (
    TaxConfigRead,
    TaxConfigWrite,
    TaxRateRead,
)
from ._common import _EDITOR_DEP, _SESSION_DEP, _TENANT

router = APIRouter()

# ── Sales tax configuration, the editor surface (ecom06) ──────────────────────────────
#
# EDITOR-ONLY, BOTH WAYS. There is no public read: the tax on an order is computed
# server-side and arrives with the recorded transaction, and publishing the rate table would
# invite a client-side "estimate" that disagrees with the charge. `require_editor` is what
# keeps that true rather than a convention.
#
# THE WHOLE CONFIGURATION IS ONE DOCUMENT. A partial write cannot express REMOVING a state,
# and a merchant who stops filing in a jurisdiction must be able to say so.

# ── Sales tax configuration, the editor surface (ecom06) ──────────────────────────────
#
# EDITOR-ONLY, BOTH WAYS. There is no public read: the tax on an order is computed
# server-side and arrives with the recorded transaction, and publishing the rate table would
# invite a client-side "estimate" that disagrees with the charge. `require_editor` is what
# keeps that true rather than a convention.
#
# THE WHOLE CONFIGURATION IS ONE DOCUMENT. A partial write cannot express REMOVING a state,
# and a merchant who stops filing in a jurisdiction must be able to say so.


async def _tax_config_row(session: AsyncSession) -> EcomTaxConfig | None:
    return (
        await session.execute(select(EcomTaxConfig).where(EcomTaxConfig.tenant_id == _TENANT))
    ).scalar_one_or_none()


async def _tax_rate_rows(session: AsyncSession) -> list[EcomTaxRate]:
    return list(
        (
            await session.execute(
                select(EcomTaxRate)
                .where(EcomTaxRate.tenant_id == _TENANT)
                # Alphabetical, so the editor's list does not reshuffle between saves.
                .order_by(EcomTaxRate.state)
            )
        )
        .scalars()
        .all()
    )


def _tax_read(config: EcomTaxConfig | None, rates: list[EcomTaxRate]) -> TaxConfigRead:
    return TaxConfigRead(
        # A shop that has never opened this panel is OFF, and says so plainly. There is no
        # third "unconfigured" state to render: off is what it does.
        enabled=bool(config and config.enabled),
        # A shop with no config row at all reads as "collects on everything, but tax is off" —
        # so switching tax on behaves the way a merchant expects rather than silently
        # collecting nothing.
        goods_enabled=config.goods_enabled if config else True,
        events_enabled=config.events_enabled if config else True,
        rates=[
            TaxRateRead(
                state=row.state,
                physical_rate_millipercent=row.physical_rate_millipercent,
                event_rate_millipercent=row.event_rate_millipercent,
                shipping_taxable=row.shipping_taxable,
            )
            for row in rates
        ],
    )


@router.get("/tax", response_model=TaxConfigRead)
async def read_tax_config(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> TaxConfigRead:
    """The shop's sales-tax configuration, for the Commerce tab."""
    return _tax_read(await _tax_config_row(session), await _tax_rate_rows(session))


@router.put("/tax", response_model=TaxConfigRead)
async def write_tax_config(
    payload: TaxConfigWrite,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> TaxConfigRead:
    """Replace the whole configuration: the switch, the home state, and the filed states.

    A REPLACE, not a merge, and the delete is scoped to this tenant's rows — so removing a
    state from the list is how a merchant says "I no longer file there", which per-row routes
    could not express without a second endpoint and a second half-applied state to worry about.
    """
    config = await _tax_config_row(session)
    if config is None:
        config = EcomTaxConfig(tenant_id=_TENANT)
        session.add(config)
    config.enabled = payload.enabled
    config.goods_enabled = payload.goods_enabled
    config.events_enabled = payload.events_enabled

    # Replace the set. Deleting first and re-adding keeps this one statement of intent rather
    # than a diff whose failure modes are "added but not removed" and its mirror.
    for existing in await _tax_rate_rows(session):
        await session.delete(existing)
    await session.flush()

    for rate in payload.rates:
        session.add(
            EcomTaxRate(
                tenant_id=_TENANT,
                state=rate.state,
                physical_rate_millipercent=rate.physical_rate_millipercent,
                event_rate_millipercent=rate.event_rate_millipercent,
                shipping_taxable=rate.shipping_taxable,
            )
        )

    await session.commit()
    return _tax_read(await _tax_config_row(session), await _tax_rate_rows(session))
