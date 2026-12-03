"""Per-order shipping, tiered by how many things are in the box (ecom08, ADR-0091 §2).

John's ruling, 2026-09-05: shipping is flat PER ORDER, and the flat amount steps with the
total number of physical items — one fee for 1–2 items, another for 3–6, another for 7 or
more. Those are Rockstar Blends' tiers; the table is the merchant's to shape, and a shop
with one open-ended tier at $0 ships free exactly as before.

This REPLACES per-item shipping (`sellable_ext.shipping_flat_cents`, John's 2026-07-30
first cut). Two models for one number is how a checkout comes to disagree with itself, so
the column is gone rather than kept as an override (PQ-4).

`resolve_shipping` is the only entry point and mirrors `tax.resolve_tax` in intent: a tier
table today; a carrier rate later would be a swapped implementation behind this signature,
not a rewrite of the checkout. Pure arithmetic over rows this module owns — nothing here can
be slow or flaky inside a payment path.

────────────────────────────────────────────────────────────────────────────────────────────
THE SHAPE OF A VALID TIER TABLE, AND WHY IT IS VALIDATED ON WRITE

A tier is `[min_items, max_items]` inclusive, `max_items = NULL` meaning open-ended. The
set must be CONTIGUOUS from 1 with NO OVERLAP and EXACTLY ONE open-ended tier. Every one of
those words closes a real failure:

  * a gap (1–2, 4–6, 7+) means a three-item order has NO fee — not "free", but "no answer",
    and the checkout would have to guess;
  * an overlap (1–3, 3–6) means a three-item order has TWO fees, and which one wins depends
    on row order;
  * no open-ended tier means an order larger than the last tier has no answer;
  * two open-ended tiers is the overlap case wearing a different hat.

Validated in `validate_tiers` on every write and re-checked on read, so a table that fails
the rule can never be the reason a checkout silently charges the wrong thing.

THE COUNT IS PHYSICAL GOODS ONLY. A service and an event contribute nothing to the box: a
planning fee bought with two t-shirts is a two-item shipment. Same rule the address step
already applies — only a physical good needs an address, so only a physical good counts.

THE EMPTY TABLE IS A REFUSAL, NOT FREE SHIPPING. A shop with no tier rows and a physical
good in the cart cannot price the order, and `ShippingUnconfigured` says so — the same
judgment the checkout already makes about a shop with no customer list or an event with
no state. The migration seeds a single $0 open-ended tier on any instance that had no
per-item shipping configured, so a shop that shipped free keeps shipping free; a shop that
HAD per-item amounts is deliberately not given an invented per-order number and must set
its tiers before it sells again (ecom08's docstring records the choice).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import EcomShippingTier


class ShippingUnconfigured(Exception):
    """A physical good is in the cart and the shop has no tier that prices it.

    Distinct from `AppError` so this module stays free of the web layer; the router turns
    it into the 409 refusal.
    """


class InvalidTiers(ValueError):
    """The tier set breaks the contiguity rule. Carries the merchant-facing reason."""


@dataclass(frozen=True)
class TierSpec:
    """One tier as written or read — the shape the validator and the resolver share."""

    min_items: int
    max_items: int | None
    cents: int


@dataclass(frozen=True)
class ShippingOutcome:
    """What was charged, and the tier that decided it — frozen onto the transaction.

    Tier rows are editable and WILL change; a stored order must not restate what it
    charged when they do. The record names the tier's bounds and the count it matched, the
    same reasoning as the tax breakdown.
    """

    cents: int
    physical_items: int
    tier: TierSpec | None

    @classmethod
    def none(cls) -> ShippingOutcome:
        return cls(cents=0, physical_items=0, tier=None)

    def as_record(self) -> dict[str, Any] | None:
        if self.tier is None:
            return None
        return {
            "physical_items": self.physical_items,
            "min_items": self.tier.min_items,
            "max_items": self.tier.max_items,
            "cents": self.tier.cents,
        }


def threshold_waives(free_over_cents: int | None, shippable_cents: int) -> bool:
    """BACKLOG-0197 — is shipping waived by the shop's free-over line?

    `shippable_cents` is the DISCOUNTED value of the physical goods in the cart — what the
    buyer actually pays for the things that ship — never the whole subtotal (a $500 planning
    fee bought with one tee does not make the tee ship free) and never the pre-discount
    figure (a 10%-off code cannot carry a $145 cart over a $150 line). `None` is no
    threshold; `0` is "always free", which is a threshold a shop may honestly set.
    Pure so the rule is unit-tested without a session, like `tier_for`.
    """
    if free_over_cents is None:
        return False
    return shippable_cents >= free_over_cents


def validate_tiers(tiers: list[TierSpec]) -> list[TierSpec]:
    """Return the tiers sorted, or raise `InvalidTiers` with the merchant-facing reason.

    An EMPTY list is valid here — it is the "not configured yet" state, and a shop that has
    no physical goods never needs a tier. The refusal for an empty table lives in
    `resolve_shipping`, where a physical good is actually in the cart.
    """
    if not tiers:
        return []
    ordered = sorted(tiers, key=lambda t: t.min_items)
    for tier in ordered:
        if tier.min_items < 1:
            raise InvalidTiers("A tier must start at 1 item or more.")
        if tier.cents < 0:
            raise InvalidTiers("A shipping amount cannot be negative.")
        if tier.max_items is not None and tier.max_items < tier.min_items:
            raise InvalidTiers(
                f"The tier starting at {tier.min_items} ends before it begins ({tier.max_items})."
            )
    if ordered[0].min_items != 1:
        raise InvalidTiers("The first tier must start at 1 item.")
    for earlier, later in zip(ordered, ordered[1:], strict=False):
        if earlier.max_items is None:
            raise InvalidTiers(
                f"The tier starting at {earlier.min_items} is open-ended, so nothing can "
                f"follow it — only the last tier may have no upper bound."
            )
        expected = earlier.max_items + 1
        if later.min_items < expected:
            raise InvalidTiers(
                f"Tiers overlap: {earlier.min_items}–{earlier.max_items} and "
                f"{later.min_items}–{later.max_items or 'up'} both cover "
                f"{later.min_items} items."
            )
        if later.min_items > expected:
            raise InvalidTiers(f"There is a gap: nothing prices an order of {expected} items.")
    if ordered[-1].max_items is not None:
        raise InvalidTiers(
            f"The last tier must be open-ended — an order of "
            f"{ordered[-1].max_items + 1} items has no shipping amount."
        )
    return ordered


def tier_for(tiers: list[TierSpec], physical_items: int) -> TierSpec | None:
    """The tier that covers this count, or None when the table cannot answer.

    Exposed so the rule can be unit-tested without a session. `tiers` must already be
    valid; the resolver validates on read so a hand-edited table cannot slip past.
    """
    if physical_items < 1:
        return None
    for tier in tiers:
        if tier.min_items <= physical_items and (
            tier.max_items is None or physical_items <= tier.max_items
        ):
            return tier
    return None


async def load_tiers(session: AsyncSession, *, tenant_id: str) -> list[TierSpec]:
    rows = (
        (
            await session.execute(
                select(EcomShippingTier)
                .where(EcomShippingTier.tenant_id == tenant_id)
                .order_by(EcomShippingTier.min_items)
            )
        )
        .scalars()
        .all()
    )
    return [TierSpec(r.min_items, r.max_items, r.cents) for r in rows]


async def resolve_shipping(
    session: AsyncSession, *, tenant_id: str, physical_items: int
) -> ShippingOutcome:
    """The shipping for one checkout.

    Zero physical items → nothing to ship, no tier consulted, no record written. Otherwise
    the matching tier's amount; a table that cannot answer — empty, or broken in a way the
    write validation should have refused — raises `ShippingUnconfigured` and the checkout
    refuses rather than guessing a number the buyer was never shown.
    """
    if physical_items < 1:
        return ShippingOutcome.none()
    try:
        tiers = validate_tiers(await load_tiers(session, tenant_id=tenant_id))
    except InvalidTiers as exc:
        raise ShippingUnconfigured(str(exc)) from exc
    tier = tier_for(tiers, physical_items)
    if tier is None:
        raise ShippingUnconfigured("This shop has not set its shipping rates yet.")
    return ShippingOutcome(cents=tier.cents, physical_items=physical_items, tier=tier)
