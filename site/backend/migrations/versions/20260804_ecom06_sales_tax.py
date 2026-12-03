"""Ecom module — sales tax: the merchant's filed states, and what each order was charged.

Revision ID: 20260804_ecom06
Revises: 20260803_ecom05
Create Date: 2026-08-04

A transaction has carried `subtotal_cents` + `shipping_cents` and nothing else since M3b, and
the total was the sum of exactly those two. A shop that takes real money in the US and remits
no sales tax is a liability for the merchant it is built for.

John's concept (2026-08-03): ONE RATE PER STATE THE MERCHANT FILES IN. A destination outside
that list is not taxed — deliberately, not as a gap. Services are never taxed. The whole thing
can be switched off for a shop quoting tax-inclusive prices.

Three shapes worth understanding before adding to this file:

  1. RATES ARE INTEGER THOUSANDTHS OF A PERCENT. `5750` is 5.750%. Not a float, because this
     number multiplies money: 8.875% is exact as `8875` and inexact as a double, and a tax
     total that disagrees with the merchant's filing by a cent per order is a real problem
     eighteen months later. Not "basis points" either, which the planning note first called
     them — a basis point is 0.01%, so 5750bp would be 57.5%, off by a factor of ten from what
     it was labelled. The column name states its unit so nobody has to remember.

  2. TWO RATES PER STATE, because physical goods and events are taxed differently and John
     asked for each to carry its own. A basket holding a t-shirt and a ticket therefore taxes
     at two rates and sums — the case the resolver is built for from the start rather than
     retrofitted into later.

  3. `shipping_taxable` IS PER STATE, not global. Whether separately-stated shipping joins the
     taxable base genuinely varies by jurisdiction, and one global flag would be wrong in half
     the country whichever way it was set.

WHY AN EVENT CARRIES ITS OWN STATE. A ticket has no shipping address — nothing ships — but it
is still taxable, and it is taxable where the event is HELD. A shop can hold events in more than
one state (John, 2026-08-04: Florida in the winter, Michigan in the summer, licensed in both),
so one shop-wide "home state" would be wrong for half the year. `sellable_ext.event_state` is
therefore per event. NULL means nobody has said where it is held — a different thing from "no
tax is due" — and if tax is on, the checkout REFUSES such a ticket rather than guessing a
jurisdiction, the same way it already refuses a shop with no customer list.

WHY THE TRANSACTION KEEPS A BREAKDOWN. `tax_cents` alone is a number nobody can defend. The
rate rows are editable and a rate WILL change — a state adjusts, or the merchant fixes a typo —
and a stored order must not silently restate what it charged when that happens. The breakdown
records what was applied at the moment of sale: the jurisdiction, the kind, the rate, the base
it was taken on, and whether shipping was in that base. Same reasoning as M6a's export: a total
that cannot be explained a year later is not evidence of anything.

NEXUS IS THE MERCHANT'S DECLARATION, not a determination made here. Adding a state row IS the
declaration. Which states they file in, registration and remittance are theirs — as the SAQ
level is — and nothing in this schema or its UI may imply otherwise.

Reversibility (DOD-1): downgrade drops both tables and both columns. What is lost is the rate
configuration and the per-order breakdown; the orders themselves, their totals and their line
items are untouched, because `amount_cents` is what was charged and it is not computed here.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260804_ecom06"
down_revision = "20260803_ecom05"
branch_labels = None
depends_on = None

# A US state or territory code as stored: exactly two uppercase letters. The check is shape
# only, deliberately — a closed list of the fifty states would have to be migrated the first
# time a merchant needed DC or PR, and the rate table's job is not to be an atlas.
_STATE_SHAPE = "~ '^[A-Z]{2}$'"

# 100.000%. An upper bound rather than a plausible one: the real ceiling in the US is under 12%
# combined, but pinning the constraint to today's highest rate would refuse a legitimate future
# one. What this catches is the fat-finger that means it — 57500 typed for 5.75%.
_MAX_RATE = 100_000


def upgrade() -> None:
    # ── The switch, and the one jurisdiction that has no address to read ──────────────
    op.create_table(
        "mod_ecom_tax_config",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        # OFF by default. A shop that has not configured tax must not invent one, and this is
        # also the whole of the "prices are tax-inclusive" answer — there is no second mode.
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        # WHICH CATEGORIES THIS SHOP COLLECTS ON. A merchant can sell taxable goods and run
        # untaxed events, or the reverse — the two are separate registrations in practice, and
        # one switch for both would force a shop to overcharge one category to charge the other.
        #
        # DEFAULT TRUE, so turning tax on collects on everything the merchant has rated. False
        # is the deliberate act of saying "not this category", never a state a shop falls into
        # by not having noticed a setting.
        sa.Column("goods_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("events_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        # Singleton per tenant. Two config rows would mean two answers to "is tax on?".
        sa.UniqueConstraint("tenant_id", name="mod_ecom_tax_config_tenant_key"),
    )

    # ── One row per state the merchant files in ───────────────────────────────────────
    op.create_table(
        "mod_ecom_tax_rate",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("state", sa.String(), nullable=False),
        # Thousandths of a percent. 5750 = 5.750%. See the module docstring.
        sa.Column("physical_rate_millipercent", sa.Integer(), nullable=False),
        sa.Column("event_rate_millipercent", sa.Integer(), nullable=False),
        sa.Column("shipping_taxable", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        # One rate per state. A second row for the same state would make "the rate for OH"
        # depend on row order, which is how a shop charges two customers differently.
        sa.UniqueConstraint("tenant_id", "state", name="mod_ecom_tax_rate_state_key"),
        sa.CheckConstraint(f"state {_STATE_SHAPE}", name="mod_ecom_tax_rate_state_check"),
        # Zero IS meaningful and must stay legal: a merchant filing in a state with no sales
        # tax on their category (or with a holiday) declares it as a rate of zero, which is a
        # different fact from having no row at all.
        sa.CheckConstraint(
            f"physical_rate_millipercent >= 0 AND physical_rate_millipercent <= {_MAX_RATE}",
            name="mod_ecom_tax_rate_physical_range_check",
        ),
        sa.CheckConstraint(
            f"event_rate_millipercent >= 0 AND event_rate_millipercent <= {_MAX_RATE}",
            name="mod_ecom_tax_rate_event_range_check",
        ),
    )
    op.create_index("ix_mod_ecom_tax_rate_tenant_id", "mod_ecom_tax_rate", ["tenant_id"])

    # ── WHERE AN EVENT IS HELD ────────────────────────────────────────────────────────
    #
    # An event is taxed where it HAPPENS, and a shop can hold events in more than one place —
    # John's case is Florida in the winter and Michigan in the summer, licensed in both. So the
    # jurisdiction is a property of the EVENT, not of the shop: a single shop-wide "home state"
    # would have to be wrong for half the calendar.
    #
    # NULLABLE, following the facet convention (ADR-0058 §3): the DB cannot express "NOT NULL
    # only when sellable_kind = 'event'". NULL on a non-event row is an honest absence; NULL on
    # an event means nobody has said where it is held, and a shop that CHARGES TAX refuses to
    # sell that ticket rather than guessing a state. A shop with tax off sells it unchanged,
    # which is why this is not required at the schema layer.
    op.add_column("sellable_ext", sa.Column("event_state", sa.String(), nullable=True))
    op.create_check_constraint(
        "sellable_ext_event_state_check",
        "sellable_ext",
        f"event_state IS NULL OR event_state {_STATE_SHAPE}",
    )

    # ── What each order was actually charged ──────────────────────────────────────────
    #
    # NOT NULL with a zero default so every existing order reads honestly: those orders were
    # charged no tax, and `amount_cents` already proves it. A nullable column here would leave
    # "we did not tax this" indistinguishable from "we do not know", and the second is not true.
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("tax_cents", sa.Integer(), nullable=False, server_default="0"),
    )
    # NULLABLE, and the asymmetry is deliberate: an untaxed order has no breakdown to record,
    # and an empty array would assert a computation that never ran.
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("tax_breakdown", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_check_constraint(
        "mod_ecom_transaction_tax_cents_check", "mod_ecom_transaction", "tax_cents >= 0"
    )


def downgrade() -> None:
    op.drop_constraint("sellable_ext_event_state_check", "sellable_ext", type_="check")
    op.drop_column("sellable_ext", "event_state")
    op.drop_constraint(
        "mod_ecom_transaction_tax_cents_check", "mod_ecom_transaction", type_="check"
    )
    op.drop_column("mod_ecom_transaction", "tax_breakdown")
    op.drop_column("mod_ecom_transaction", "tax_cents")
    op.drop_index("ix_mod_ecom_tax_rate_tenant_id", table_name="mod_ecom_tax_rate")
    op.drop_table("mod_ecom_tax_rate")
    op.drop_table("mod_ecom_tax_config")
