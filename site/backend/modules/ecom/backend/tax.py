"""Sales tax resolution — one seam, deliberately small (ecom06).

John's concept, 2026-08-03: one rate per state the merchant FILES IN; a destination outside
that list is not taxed; services are never taxed; the whole thing can be switched off for a
shop quoting tax-inclusive prices. Physical goods and events each carry their own rate, and an
event is taxed where the merchant is because nothing ships for a ticket.

`resolve_tax` is the only entry point and mirrors `payments.get_provider()` in intent: a flat
per-state rate today and a rate service later is a swapped implementation behind this signature,
not a rewrite of the checkout. Everything below is pure arithmetic over rows this module owns —
no HTTP, no third party, nothing that can be slow or flaky inside a payment path.

THIS IS ENGINEERING, NOT TAX ADVICE. Which states the merchant files in is their declaration,
made by adding a row; registration and remittance are theirs. Nothing here determines nexus and
no message it produces may suggest it does.

────────────────────────────────────────────────────────────────────────────────────────────
WHY EVERY NUMBER HERE IS AN INTEGER

Rates are stored as thousandths of a percent (5750 = 5.750%) and the arithmetic never leaves
integer space. `0.0575 * 1999` is 114.94249999999998 in IEEE 754, and the direction it rounds
depends on values nobody is thinking about at the call site. A tax that is a cent light on some
orders and a cent heavy on others reconciles against nothing at filing time, and the error is
invisible until an accountant finds it a year later.

THE ROUNDING RULE IS STATED, NOT INHERITED: half up, per group, at the last step.

    tax = (base * rate_millipercent + 50_000) // 100_000

The `+ 50_000` is half of the 100_000 divisor, which is what makes `//` round half up instead
of truncating toward zero. Groups round INDEPENDENTLY and then sum, because a per-jurisdiction
filing reconciles per jurisdiction — rounding the sum of two states' bases would produce a total
that neither state's return can account for.

────────────────────────────────────────────────────────────────────────────────────────────
THE THREE EMPTY ANSWERS, AND WHY ONLY ONE OF THEM IS AN ERROR

  1. TAX IS OFF          → `TaxOutcome.none()`. No computation, no line, no field. This is also
                           the complete answer for tax-inclusive pricing; there is no second
                           mode to configure.
  2. DESTINATION NOT FILED → `TaxOutcome.none()`. Deliberate, per the concept: the merchant
                           declared the states they collect in, and this is not one. The caller
                           renders NO tax line — never `$0.00`, which reads as "no tax is due
                           here", a statement about someone else's tax position that we have not
                           earned the right to make.
  3. AN EVENT THAT NAMES NO STATE → `TaxUnconfigured`, and the checkout refuses.

Case 3 is the only refusal because it is the only case where we do not KNOW the answer. The
other two are answers. A shop that cannot price what it is selling is not finished being set
up, and discovering that after taking money is worse than a clear refusal before — the same
judgment the checkout already makes about a shop with no customer list.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import EcomTaxConfig, EcomTaxRate

# The two taxable facets, each with its own rate column. `service` is deliberately absent
# rather than present with a zero rate: zero is a merchant's declaration that a taxable
# category is charged nothing today, and a service is not in a taxable category at all.
_RATE_COLUMN: dict[str, str] = {
    "physical_good": "physical_rate_millipercent",
    "event": "event_rate_millipercent",
}

# 100_000 thousandths of a percent = 100%. The divisor for the rate arithmetic.
_SCALE = 100_000


class TaxUnconfigured(Exception):
    """Tax is on and something in this cart cannot be priced.

    Raised only for case 3 above. The router turns it into the refusal; it is a distinct
    exception rather than an `AppError` so this module stays free of the web layer and can be
    unit-tested without one.
    """


@dataclass(frozen=True)
class TaxableLine:
    """One priced line, reduced to the facts tax cares about.

    The caller builds these from what it has already computed. Passing the line total rather
    than (unit price × quantity) keeps ONE multiplication of money in the system — the
    checkout's — so tax can never disagree with the subtotal it is taken on.

    `event_state` is the state an EVENT is held in, and it is set only for events. It is per
    line rather than per shop because a shop can run events in more than one state (Florida in
    the winter, Michigan in the summer), so two tickets in one basket can answer to two
    different jurisdictions.
    """

    sellable_kind: str
    line_total_cents: int
    event_state: str | None = None


@dataclass(frozen=True)
class TaxGroup:
    """What was charged for one (jurisdiction, kind), and everything needed to defend it.

    Stored on the transaction as of the sale. Rate rows are editable and rates DO change —
    a state adjusts, or the merchant corrects a typo — and without this a stored order would
    silently restate what it charged.
    """

    state: str
    kind: str
    rate_millipercent: int
    base_cents: int
    tax_cents: int
    shipping_included: bool

    def as_record(self) -> dict[str, Any]:
        return {
            "state": self.state,
            "kind": self.kind,
            "rate_millipercent": self.rate_millipercent,
            "base_cents": self.base_cents,
            "tax_cents": self.tax_cents,
            "shipping_included": self.shipping_included,
        }


@dataclass(frozen=True)
class TaxOutcome:
    """The total, and how it was reached."""

    tax_cents: int
    groups: tuple[TaxGroup, ...]

    @classmethod
    def none(cls) -> TaxOutcome:
        return cls(tax_cents=0, groups=())

    @property
    def breakdown(self) -> list[dict[str, Any]] | None:
        """The JSON stored on the transaction — NULL when nothing was computed.

        Not `[]`: an empty list asserts that the computation ran and found nothing, and for an
        untaxed order it never ran at all. The column is nullable to preserve that difference.
        """
        if not self.groups:
            return None
        return [group.as_record() for group in self.groups]


def tax_for(base_cents: int, rate_millipercent: int) -> int:
    """Half-up integer rounding. Exposed so the rule can be tested directly."""
    if base_cents <= 0 or rate_millipercent <= 0:
        return 0
    return (base_cents * rate_millipercent + _SCALE // 2) // _SCALE


def _normalize_state(value: str | None) -> str | None:
    """Two uppercase letters, or nothing.

    A buyer types their state; `'oh'`, `' OH '` and `'Oh'` are all the same jurisdiction, and
    failing to match a rate row on whitespace would silently untax a taxable order. Anything
    that is not two letters is not a state code we can match, and returning None routes it to
    the honest "not a filed destination" answer rather than a guess.
    """
    if not value:
        return None
    candidate = value.strip().upper()
    if len(candidate) != 2 or not candidate.isalpha():
        return None
    return candidate


async def resolve_tax(
    session: AsyncSession,
    *,
    tenant_id: str,
    lines: list[TaxableLine],
    shipping_cents: int,
    ship_region: str | None,
) -> TaxOutcome:
    """Resolve the tax for one checkout.

    Grouping:
      * `physical_good` lines → the SHIPPING DESTINATION's rate.
      * `event` lines        → THE STATE THAT EVENT IS HELD IN, carried on the line. Two
                               tickets in one basket can be held in two states and are taxed
                               in both.
      * `service` lines      → never taxed, never in any base.

    Shipping joins the physical group's base only where that state says it is taxable. Events
    never carry shipping, so it is never added twice.

    Raises:
        TaxUnconfigured: tax is on and an event is being priced with no state of its own.
    """
    config = (
        await session.execute(select(EcomTaxConfig).where(EcomTaxConfig.tenant_id == tenant_id))
    ).scalar_one_or_none()
    if config is None or not config.enabled:
        return TaxOutcome.none()

    # A category switched off is not taxed at all — and an event whose category is off needs no
    # state, so the refusal below cannot fire for a shop that has said "we do not tax events".
    kinds = {
        kind
        for kind, on in (
            ("physical_good", config.goods_enabled),
            ("event", config.events_enabled),
        )
        if on
    }

    destination = _normalize_state(ship_region)

    # ONE BASE PER (JURISDICTION, KIND), summed BEFORE any rounding — so each jurisdiction is
    # charged on one base and rounds once. Rounding per line and summing would drift by up to
    # half a cent per line against the merchant's own return, which is the kind of difference
    # that only surfaces at filing time.
    #
    # Goods answer to the SHIPPING DESTINATION; an event answers to the state it is HELD in,
    # which it carries itself. `service` is in neither base.
    base: dict[tuple[str, str], int] = {}
    for line in lines:
        if line.sellable_kind not in _RATE_COLUMN or line.sellable_kind not in kinds:
            # `service`; a facet added later that nobody has taxed yet; or a category this
            # shop has switched off.
            continue
        if line.sellable_kind == "event":
            state = _normalize_state(line.event_state)
            if state is None:
                # WE DO NOT KNOW WHERE THIS IS TAXED. That is not the same as knowing it is
                # untaxed, and charging zero would be a claim we have not earned. A shop with
                # tax OFF never reaches this line, which is why an untaxed shop can still sell
                # a ticket that names no state.
                raise TaxUnconfigured(
                    "This shop charges tax but one of these events has no state set."
                )
        else:
            state = destination
            if state is None:
                continue  # No destination at all — nothing to match a rate row against.
        key = (state, line.sellable_kind)
        base[key] = base.get(key, 0) + line.line_total_cents

    if not base:
        return TaxOutcome.none()

    wanted = {state for state, _kind in base}
    rows = (
        (
            await session.execute(
                select(EcomTaxRate).where(
                    EcomTaxRate.tenant_id == tenant_id,
                    EcomTaxRate.state.in_(sorted(wanted)),
                )
            )
        )
        .scalars()
        .all()
    )
    rates = {row.state: row for row in rows}

    groups: list[TaxGroup] = []
    # Sorted for a stable breakdown: the stored JSON is evidence, and evidence that reorders
    # itself between two identical carts is harder to diff than it needs to be.
    for state, kind in sorted(base):
        rate_row = rates.get(state)
        if rate_row is None:
            # NOT AN ERROR. The merchant declared where they collect, and this is not one of
            # those places. The caller renders no tax line rather than a zero.
            continue

        amount = base[(state, kind)]
        # Shipping rides with the goods, never with a ticket, and only where the state says so.
        include_shipping = (
            kind == "physical_good" and rate_row.shipping_taxable and shipping_cents > 0
        )
        if include_shipping:
            amount += shipping_cents
        if amount <= 0:
            continue

        rate = getattr(rate_row, _RATE_COLUMN[kind])
        groups.append(
            TaxGroup(
                state=state,
                kind=kind,
                rate_millipercent=rate,
                base_cents=amount,
                tax_cents=tax_for(amount, rate),
                shipping_included=include_shipping,
            )
        )

    return TaxOutcome(tax_cents=sum(group.tax_cents for group in groups), groups=tuple(groups))
