"""Sales tax resolution (ecom06).

Vendored-instance context, like every module test — these run from a scaffolded
`--module email --module ecom` tree, not the Tailor repo.

WHAT THIS FILE IS FOR. Every number a buyer is charged in tax comes out of `resolve_tax`, and
the ways it can be wrong are quiet: a cent of rounding drift that only reconciles badly at
filing time, a `$0.00` line that states someone else's tax position, a ticket taxed at the
shirt's rate. None of those raise. They are all asserted here.

The rounding cases are hand-computed in the test names and comments rather than derived from
the implementation, because a test that recomputes the thing it is testing proves only that the
code is self-consistent.
"""

from __future__ import annotations

import uuid

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.models import (
    EcomShippingTier,
    EcomTaxConfig,
    EcomTaxRate,
    EcomTransaction,
    SellableExt,
)
from modules.ecom.backend.tax import (
    TaxableLine,
    TaxUnconfigured,
    resolve_tax,
    tax_for,
)
from modules.email.backend.models import EmailConfig

_TENANT = "default"


async def _configure(session: AsyncSession, *, enabled: bool = True) -> None:
    session.add(EcomTaxConfig(id=uuid.uuid4(), tenant_id=_TENANT, enabled=enabled))
    await session.flush()


async def _rate(
    session: AsyncSession,
    state: str,
    *,
    physical: int,
    event: int = 0,
    shipping_taxable: bool = False,
) -> None:
    session.add(
        EcomTaxRate(
            id=uuid.uuid4(),
            tenant_id=_TENANT,
            state=state,
            physical_rate_millipercent=physical,
            event_rate_millipercent=event,
            shipping_taxable=shipping_taxable,
        )
    )
    await session.flush()


def _goods(cents: int) -> TaxableLine:
    return TaxableLine(sellable_kind="physical_good", line_total_cents=cents)


def _ticket(cents: int, state: str | None = "OH") -> TaxableLine:
    """A ticket carries the state it is HELD in — two in one basket can differ."""
    return TaxableLine(sellable_kind="event", line_total_cents=cents, event_state=state)


def _service(cents: int) -> TaxableLine:
    return TaxableLine(sellable_kind="service", line_total_cents=cents)


# ── The rounding rule, stated and pinned ────────────────────────────────────────────────
#
# Every expected value below is computed by hand. `tax_for` is a pure function precisely so
# this can be checked without a database in the way.


class TestRounding:
    def test_the_documented_example(self) -> None:
        # 5.750% of $19.99 = 114.9425 cents. Half up → 115.
        assert tax_for(1999, 5750) == 115

    def test_rounds_half_UP_not_toward_zero(self) -> None:
        # 5.000% of $1.00 = 5 cents exactly; 5.000% of $1.10 = 5.5 → 6, not 5.
        assert tax_for(100, 5000) == 5
        assert tax_for(110, 5000) == 6

    def test_exact_half_goes_up(self) -> None:
        # 10.000% of 5 cents = 0.5 cents. The boundary case the `+ SCALE//2` exists for:
        # truncation would give 0 and quietly under-collect on every small line.
        assert tax_for(5, 10_000) == 1

    def test_a_four_place_rate_is_exact(self) -> None:
        # 8.875% of $100.00 = 887.5 cents → 888. A float rate would land on 887.4999...
        assert tax_for(10_000, 8875) == 888

    def test_zero_rate_and_zero_base_are_zero_not_errors(self) -> None:
        assert tax_for(10_000, 0) == 0
        assert tax_for(0, 5750) == 0

    def test_a_negative_base_cannot_produce_a_credit(self) -> None:
        # Nothing should ever hand this a negative, and if something does, a NEGATIVE TAX is
        # money flowing the wrong way. Refuse to invent it.
        assert tax_for(-100, 5750) == 0


# ── The three empty answers ─────────────────────────────────────────────────────────────


class TestNothingIsCharged:
    async def test_tax_disabled_computes_nothing(self, db_session: AsyncSession) -> None:
        await _configure(db_session, enabled=False)
        await _rate(db_session, "OH", physical=5750)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region="OH",
        )

        assert outcome.tax_cents == 0
        # NULL, not []. An untaxed order never ran the computation, and the stored breakdown
        # must not claim it did.
        assert outcome.breakdown is None

    async def test_no_config_row_at_all_is_off(self, db_session: AsyncSession) -> None:
        # A shop that has never opened the tax panel. Absence reads as off, not as an error.
        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region="OH",
        )
        assert outcome.tax_cents == 0
        assert outcome.breakdown is None

    async def test_an_unfiled_destination_is_NOT_taxed_and_leaves_no_group(
        self, db_session: AsyncSession
    ) -> None:
        # The merchant files in OH. This buyer is in CA. Per the concept that is not taxed —
        # and the caller must be able to tell "no tax line" from "$0.00 of tax", which is why
        # the breakdown is None rather than a zero-valued group.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region="CA",
        )

        assert outcome.tax_cents == 0
        assert outcome.breakdown is None

    async def test_a_cart_of_services_is_never_taxed(self, db_session: AsyncSession) -> None:
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, event=8000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_service(50_000)],
            shipping_cents=0,
            ship_region="OH",
        )

        assert outcome.tax_cents == 0
        assert outcome.breakdown is None

    async def test_a_service_is_excluded_from_a_taxed_cart_s_BASE(
        self, db_session: AsyncSession
    ) -> None:
        # The one that would be silent: a taxed order whose total is right but whose base
        # quietly includes a consultation fee.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000), _service(90_000)],
            shipping_cents=0,
            ship_region="OH",
        )

        # 10.000% of the GOODS only = 1000 cents. Including the service would give 10_000.
        assert outcome.tax_cents == 1000
        assert outcome.breakdown is not None
        assert outcome.breakdown[0]["base_cents"] == 10_000


# ── The one refusal ─────────────────────────────────────────────────────────────────────


class TestTheRefusal:
    async def test_an_event_that_names_no_state_REFUSES(self, db_session: AsyncSession) -> None:
        # We cannot say where this ticket is taxed. That is not the same as knowing it is
        # untaxed, and charging zero would be a claim we have not earned.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, event=8000)

        with pytest.raises(TaxUnconfigured):
            await resolve_tax(
                db_session,
                tenant_id=_TENANT,
                lines=[_ticket(5000, None)],
                shipping_cents=0,
                ship_region=None,
            )

    async def test_it_refuses_even_when_no_rate_row_would_have_matched(
        self, db_session: AsyncSession
    ) -> None:
        # The distinction the ordering in `resolve_tax` protects: "we cannot tell you WHERE
        # this is taxed" is a different failure from "that state is not one we file in", and
        # only the first is an error. A stateless event never reaches the second question.
        await _configure(db_session, enabled=True)

        with pytest.raises(TaxUnconfigured):
            await resolve_tax(
                db_session,
                tenant_id=_TENANT,
                lines=[_ticket(5000, None)],
                shipping_cents=0,
                ship_region=None,
            )

    async def test_goods_alone_never_trip_the_event_refusal(self, db_session: AsyncSession) -> None:
        # No home state, no events — nothing to refuse.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region="OH",
        )
        assert outcome.tax_cents == 575


# ── Shipping, per state ─────────────────────────────────────────────────────────────────


class TestShipping:
    async def test_shipping_joins_the_base_where_the_state_says_so(
        self, db_session: AsyncSession
    ) -> None:
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000, shipping_taxable=True)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=900,
            ship_region="OH",
        )

        # 10.000% of ($100.00 + $9.00) = 1090 cents.
        assert outcome.tax_cents == 1090
        assert outcome.breakdown is not None
        assert outcome.breakdown[0]["shipping_included"] is True
        assert outcome.breakdown[0]["base_cents"] == 10_900

    async def test_shipping_stays_out_where_the_state_says_so(
        self, db_session: AsyncSession
    ) -> None:
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000, shipping_taxable=False)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=900,
            ship_region="OH",
        )

        assert outcome.tax_cents == 1000
        assert outcome.breakdown is not None
        assert outcome.breakdown[0]["shipping_included"] is False
        assert outcome.breakdown[0]["base_cents"] == 10_000

    async def test_shipping_is_never_added_to_an_event_group(
        self, db_session: AsyncSession
    ) -> None:
        # Tickets do not ship. If shipping ever rode along with the event group it would be
        # taxed twice in a mixed cart — once with the goods, once with the tickets.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000, event=10_000, shipping_taxable=True)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000), _ticket(10_000)],
            shipping_cents=900,
            ship_region="OH",
        )

        by_kind = {group["kind"]: group for group in outcome.breakdown or []}
        assert by_kind["physical_good"]["base_cents"] == 10_900
        assert by_kind["event"]["base_cents"] == 10_000
        assert by_kind["event"]["shipping_included"] is False


# ── Two rates, two jurisdictions ────────────────────────────────────────────────────────


class TestMixedBasket:
    async def test_goods_and_a_ticket_tax_at_their_OWN_rates(
        self, db_session: AsyncSession
    ) -> None:
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, event=8000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000), _ticket(10_000)],
            shipping_cents=0,
            ship_region="OH",
        )

        # 5.750% of $100 = 575; 8.000% of $100 = 800. One rate for both would give 1150 or
        # 1600 — both wrong, and both plausible enough to ship unnoticed.
        assert outcome.tax_cents == 1375
        by_kind = {group["kind"]: group for group in outcome.breakdown or []}
        assert by_kind["physical_good"]["rate_millipercent"] == 5750
        assert by_kind["event"]["rate_millipercent"] == 8000

    async def test_the_ticket_taxes_where_it_is_HELD_and_the_shirt_where_it_SHIPS(
        self, db_session: AsyncSession
    ) -> None:
        # The whole reason an event carries its own state. The buyer is in CA; the event is
        # held in OH.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, event=8000)
        await _rate(db_session, "CA", physical=7250, event=1000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000), _ticket(10_000)],
            shipping_cents=0,
            ship_region="CA",
        )

        by_kind = {group["kind"]: group for group in outcome.breakdown or []}
        assert by_kind["physical_good"]["state"] == "CA"
        assert by_kind["physical_good"]["rate_millipercent"] == 7250
        assert by_kind["event"]["state"] == "OH"
        assert by_kind["event"]["rate_millipercent"] == 8000
        # 725 + 800.
        assert outcome.tax_cents == 1525

    async def test_two_events_in_TWO_STATES_are_taxed_in_BOTH(
        self, db_session: AsyncSession
    ) -> None:
        """John's case: Florida in the winter, Michigan in the summer, licensed in both.

        This is the reason an event carries its own state rather than the shop carrying one.
        Under a single shop-wide home state these two tickets would BOTH tax at whichever
        state was named — right for half the calendar and wrong for the other half, with
        nothing on screen to say so.
        """
        await _configure(db_session, enabled=True)
        await _rate(db_session, "FL", physical=0, event=6000)
        await _rate(db_session, "MI", physical=0, event=6000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_ticket(10_000, "FL"), _ticket(20_000, "MI")],
            shipping_cents=0,
            ship_region=None,
        )

        by_state = {group["state"]: group for group in outcome.breakdown or []}
        assert by_state["FL"]["base_cents"] == 10_000
        assert by_state["MI"]["base_cents"] == 20_000
        # 6% of $100 + 6% of $200.
        assert outcome.tax_cents == 600 + 1200

    async def test_two_events_in_ONE_state_pool_into_one_base(
        self, db_session: AsyncSession
    ) -> None:
        # Same jurisdiction, one base, one rounding — the merchant's return is computed on the
        # jurisdiction's total, so that is the number this has to match.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "FL", physical=0, event=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_ticket(5, "FL"), _ticket(5, "FL")],
            shipping_cents=0,
            ship_region=None,
        )
        # 10% of 10 cents = 1, not two separately-rounded 1s.
        assert outcome.tax_cents == 1

    async def test_an_event_in_an_UNFILED_state_is_simply_untaxed(
        self, db_session: AsyncSession
    ) -> None:
        # A one-off booking in a state the merchant does not file in. Not an error and not a
        # zero row — the same answer a shirt shipped there would get.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "FL", physical=0, event=6000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_ticket(10_000, "TX")],
            shipping_cents=0,
            ship_region=None,
        )
        assert outcome.tax_cents == 0
        assert outcome.breakdown is None

    async def test_each_jurisdiction_rounds_INDEPENDENTLY(self, db_session: AsyncSession) -> None:
        # 10.000% of 5 cents rounds to 1 in each group, so two groups owe 2. Pooling the bases
        # first would give 10.000% of 10 cents = 1, which reconciles against neither return.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000, event=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(5), _ticket(5)],
            shipping_cents=0,
            ship_region="OH",
        )
        assert outcome.tax_cents == 2

    async def test_lines_of_the_same_kind_are_pooled_before_rounding(
        self, db_session: AsyncSession
    ) -> None:
        # The other direction, and the reason the base is summed per kind first: three
        # separately-rounded 5-cent lines would owe 3, but one 15-cent base owes 2 (1.5 → 2).
        # The merchant's return is computed on the jurisdiction's total, so that is the one
        # this has to match.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(5), _goods(5), _goods(5)],
            shipping_cents=0,
            ship_region="OH",
        )
        assert outcome.tax_cents == 2


# ── The destination string, as a human typed it ─────────────────────────────────────────


class TestDestinationNormalisation:
    @pytest.mark.parametrize("typed", ["oh", " OH ", "Oh", "oH"])
    async def test_case_and_whitespace_do_not_untax_an_order(
        self, db_session: AsyncSession, typed: str
    ) -> None:
        # The quiet failure this prevents: a buyer types "oh", no rate row matches, and the
        # order ships untaxed with nothing in any log to say why.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region=typed,
        )
        assert outcome.tax_cents == 1000

    @pytest.mark.parametrize("typed", ["Ohio", "", "O", "O1", None])
    async def test_anything_that_is_not_a_two_letter_code_is_simply_untaxed(
        self, db_session: AsyncSession, typed: str | None
    ) -> None:
        # Not an error: we cannot match it to a filed jurisdiction, and inventing one is worse
        # than charging nothing. (The checkout schema is what keeps real orders well-formed.)
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region=typed,
        )
        assert outcome.tax_cents == 0
        assert outcome.breakdown is None


# ── The breakdown is evidence ───────────────────────────────────────────────────────────


class TestBreakdown:
    async def test_it_records_everything_needed_to_defend_the_number(
        self, db_session: AsyncSession
    ) -> None:
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, shipping_taxable=True)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=900,
            ship_region="OH",
        )

        assert outcome.breakdown == [
            {
                "state": "OH",
                "kind": "physical_good",
                "rate_millipercent": 5750,
                "base_cents": 10_900,
                "tax_cents": 627,  # 5.750% of $109.00 = 626.75 → 627
                "shipping_included": True,
            }
        ]

    async def test_a_zero_rate_jurisdiction_is_still_recorded(
        self, db_session: AsyncSession
    ) -> None:
        # "We file in OR and charged 0%" is a fact. It is NOT the same as the untaxed-
        # destination case above, where the merchant never claimed the jurisdiction at all —
        # and the breakdown is what tells those two apart a year later.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OR", physical=0)

        outcome = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(10_000)],
            shipping_cents=0,
            ship_region="OR",
        )

        assert outcome.tax_cents == 0
        assert outcome.breakdown is not None
        assert outcome.breakdown[0]["state"] == "OR"
        assert outcome.breakdown[0]["rate_millipercent"] == 0

    async def test_group_order_is_stable(self, db_session: AsyncSession) -> None:
        # The stored JSON is evidence; evidence that reorders itself between two identical
        # carts is harder to diff than it needs to be.
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=5750, event=8000)

        first = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_ticket(100), _goods(100)],
            shipping_cents=0,
            ship_region="OH",
        )
        second = await resolve_tax(
            db_session,
            tenant_id=_TENANT,
            lines=[_goods(100), _ticket(100)],
            shipping_cents=0,
            ship_region="OH",
        )
        assert first.breakdown == second.breakdown


# ════════════════════════════════════════════════════════════════════════════════════════
# THE CHECKOUT ROUTE
#
# The resolver above is arithmetic; these are the wiring. Every failure this section catches
# is one where the maths was right and the money still would not have been: tax computed and
# not added to the total, added to the total and not stored, or stored and not charged.
# ════════════════════════════════════════════════════════════════════════════════════════

CHECKOUT = "/api/modules/ecom/checkout"

_SHIP_OH = {
    "name": "John Hiemstra",
    "line1": "84 Bellows Street",
    "city": "Columbus",
    "region": "OH",
    "postal_code": "43004",
    "country": "US",
}


async def _shop(db_session: AsyncSession) -> None:
    """A shop that can record its customer — otherwise checkout refuses before tax runs."""
    db_session.add(EmailConfig(tenant_id="default", provider="kit", default_list_ref="list-1"))
    await db_session.commit()


async def _good(db_session: AsyncSession, *, price_cents: int) -> Page:
    page = Page(slug=f"tee-{uuid.uuid4().hex[:8]}", title="Ember & Rye tee", status="published")
    db_session.add(page)
    await db_session.flush()
    db_session.add(
        SellableExt(
            page_id=page.id,
            sellable_kind="physical_good",
            price_cents=price_cents,
            currency="USD",
            inventory_units=50,
        )
    )
    await db_session.commit()
    return page


async def _set_tiers(db_session: AsyncSession, *cents: int) -> None:
    """Replace the shop's per-order shipping tiers (ecom08).

    `cents` are the amounts for consecutive bands 1–2, 3–6, 7+ when three are given; a
    single value is one open-ended tier. The conftest seeds a free open-ended tier for
    every DB test, so a test that wants a charge must say so here.
    """
    for row in (await db_session.execute(select(EcomShippingTier))).scalars().all():
        await db_session.delete(row)
    await db_session.flush()
    bands = [(1, 2), (3, 6), (7, None)] if len(cents) == 3 else [(1, None)]
    for (lo, hi), amount in zip(bands, cents, strict=True):
        db_session.add(
            EcomShippingTier(tenant_id="default", min_items=lo, max_items=hi, cents=amount)
        )
    await db_session.commit()


class TestCheckoutChargesTax:
    async def test_the_total_INCLUDES_the_tax_and_the_row_records_it(
        self, anon_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        await _shop(db_session)
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)
        await db_session.commit()
        page = await _good(db_session, price_cents=10_000)

        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [{"page_id": str(page.id), "quantity": 1}],
                "shipping": _SHIP_OH,
            },
        )
        assert res.status_code == 201, res.text
        body = res.json()

        assert body["subtotal_cents"] == 10_000
        assert body["tax_cents"] == 1000
        assert body["tax_display"] == "$10.00"
        # THE ONE THAT MATTERS: the number the buyer is asked to pay.
        assert body["total_cents"] == 11_000

        # And the same number is what the shop will charge against, not just what it rendered.
        row = (
            await db_session.execute(
                select(EcomTransaction).where(
                    EcomTransaction.id == uuid.UUID(body["transaction_id"])
                )
            )
        ).scalar_one()
        assert row.tax_cents == 1000
        assert row.amount_cents == 11_000
        assert row.tax_breakdown is not None
        assert row.tax_breakdown[0]["state"] == "OH"
        assert row.tax_breakdown[0]["rate_millipercent"] == 10_000

    async def test_an_untaxed_destination_sends_NO_tax_display(
        self, anon_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # The honest-empty case, end to end: the client renders a tax row only when
        # `tax_display` is present, so this null is what keeps "$0.00" off the screen.
        await _shop(db_session)
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000)
        await db_session.commit()
        page = await _good(db_session, price_cents=10_000)

        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [{"page_id": str(page.id), "quantity": 1}],
                "shipping": {**_SHIP_OH, "region": "CA", "city": "Oakland"},
            },
        )
        assert res.status_code == 201, res.text
        assert res.json()["tax_cents"] == 0
        assert res.json()["tax_display"] is None
        assert res.json()["total_cents"] == 10_000

    async def test_tax_off_leaves_the_total_exactly_as_it_was(
        self, anon_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # The regression guard for every existing shop: installing ecom06 must not move a
        # single number until a merchant turns tax on.
        await _shop(db_session)
        await _configure(db_session, enabled=False)
        await _rate(db_session, "OH", physical=10_000)
        await db_session.commit()
        await _set_tiers(db_session, 900)
        page = await _good(db_session, price_cents=10_000)

        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [{"page_id": str(page.id), "quantity": 1}],
                "shipping": _SHIP_OH,
            },
        )
        assert res.status_code == 201, res.text
        assert res.json()["tax_cents"] == 0
        assert res.json()["total_cents"] == 10_900

    async def test_shipping_is_taxed_through_the_ROUTE_where_the_state_says_so(
        self, anon_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        # Proves the route hands the resolver the shipping it actually charged, rather than
        # zero or a number computed twice.
        await _shop(db_session)
        await _configure(db_session, enabled=True)
        await _rate(db_session, "OH", physical=10_000, shipping_taxable=True)
        await db_session.commit()
        await _set_tiers(db_session, 900)
        page = await _good(db_session, price_cents=10_000)

        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [{"page_id": str(page.id), "quantity": 1}],
                "shipping": _SHIP_OH,
            },
        )
        assert res.status_code == 201, res.text
        body = res.json()
        assert body["shipping_cents"] == 900
        assert body["tax_cents"] == 1090  # 10% of $109.00
        assert body["total_cents"] == 11_990


class TestCheckoutRefusesRatherThanGuessing:
    async def test_an_event_that_names_no_state_is_refused_and_takes_NO_hold(
        self, anon_client: AsyncClient, editor_client: AsyncClient, db_session: AsyncSession
    ) -> None:
        """The refusal happens before `reserve`, so a refused checkout costs nobody a seat.

        If the order were reversed, a shop that had merely forgotten a setting would hold
        stock for thirty minutes on every failed attempt — a configuration mistake turning
        into an inventory outage.
        """
        await _shop(db_session)
        await _configure(db_session, enabled=True)
        await db_session.commit()

        page = Page(slug=f"ev-{uuid.uuid4().hex[:8]}", title="Trio, late set", status="published")
        db_session.add(page)
        await db_session.flush()
        await db_session.commit()
        await editor_client.put(
            f"/api/modules/ecom/sellables/{page.id}",
            json={
                "sellable_kind": "event",
                "price_cents": 3500,
                "currency": "USD",
                "capacity": 40,
                "starts_at": "2099-01-01T19:00:00+00:00",
            },
        )

        res = await anon_client.post(
            CHECKOUT,
            json={
                "email": "buyer@example.com",
                "lines": [{"page_id": str(page.id), "quantity": 1}],
            },
        )
        assert res.status_code == 409, res.text
        assert res.json()["error"]["code"] == "TAX_NOT_CONFIGURED"

        # Nothing was written: no transaction, so no hold.
        rows = (await db_session.execute(select(EcomTransaction))).scalars().all()
        assert rows == []
