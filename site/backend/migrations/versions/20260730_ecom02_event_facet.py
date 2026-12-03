"""Ecom module — the EVENT facet: capacity + one calendar moment (M2e, ADR-0058 §4).

Revision ID: 20260730_ecom02
Revises: 20260730_ecom01
Create Date: 2026-07-30

An event is "a group class at 7pm tonight" (John, 2026-07-30): ONE occurrence, at ONE
calendar moment, that many people attend. Not a per-customer appointment slot — so there
is no slot grid, no slot generation, and no per-attendee time here. Recurring events are
deliberately not v1; a later story adds a recurrence rule as NEW nullable columns plus a
union arm (ADR-0058 §5 rules 1-2), never by re-meaning `starts_at`.

THIS MIGRATION IS THE FACET-ADDITION RULE'S FIRST REAL USE. Check it against ADR-0058 §5:
it adds only NULLABLE columns, adds one value to the kind CHECK, and widens no existing
column's meaning. In particular `capacity` is its OWN column and does NOT reuse
`inventory_units` — they decrement for different reasons (units of stock leave; seats at
one occurrence are taken), and one column meaning two things is how a later query
silently mixes them.

`starts_at`/`ends_at` are timestamptz — an absolute instant. Rendering the local "7pm"
needs `site_settings.site_timezone`, added in core revision 20260730_0038, which this
migration therefore depends on: without it the render has no way to be honest about the
hour, and a facet whose central value cannot be displayed correctly should not install.

`ends_at` is nullable because "7pm tonight" frequently has no stated end. The CHECK only
constrains it when present — an incoherent event (ending before it starts) is refused at
both layers, here and in the Pydantic union.

Reversibility: downgrade drops the three columns and restores the two-facet kind CHECK.
Any `event` rows would violate the restored CHECK, so the downgrade deletes them FIRST
and says so — a silent constraint failure mid-downgrade is worse than a stated deletion.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260730_ecom02"
down_revision = "20260730_ecom01"
branch_labels = None
# The core revision that adds `site_settings.site_timezone`. An event's stored instant is
# only renderable against a configured zone, so the facet does not install without it.
depends_on = ("20260730_0038",)


def upgrade() -> None:
    op.add_column("sellable_ext", sa.Column("capacity", sa.Integer(), nullable=True))
    op.add_column(
        "sellable_ext", sa.Column("starts_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "sellable_ext", sa.Column("ends_at", sa.DateTime(timezone=True), nullable=True)
    )

    op.create_check_constraint(
        "sellable_ext_capacity_nonneg_check",
        "sellable_ext",
        "capacity IS NULL OR capacity >= 0",
    )
    # Only constrains the pair when BOTH are present — a null end is a legitimate event.
    op.create_check_constraint(
        "sellable_ext_event_window_check",
        "sellable_ext",
        "ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at",
    )

    # Admit the third facet. 'digital_good' stays reserved-not-built (ADR-0058 §6).
    op.drop_constraint("sellable_ext_kind_check", "sellable_ext", type_="check")
    op.create_check_constraint(
        "sellable_ext_kind_check",
        "sellable_ext",
        "sellable_kind IN ('service', 'physical_good', 'event')",
    )


def downgrade() -> None:
    # Event rows cannot survive a narrowed CHECK. Deleting them is a real data loss and
    # is therefore explicit here rather than discovered as a constraint violation.
    op.execute(sa.text("DELETE FROM sellable_ext WHERE sellable_kind = 'event'"))
    op.drop_constraint("sellable_ext_kind_check", "sellable_ext", type_="check")
    op.create_check_constraint(
        "sellable_ext_kind_check",
        "sellable_ext",
        "sellable_kind IN ('service', 'physical_good')",
    )
    op.drop_constraint("sellable_ext_event_window_check", "sellable_ext", type_="check")
    op.drop_constraint("sellable_ext_capacity_nonneg_check", "sellable_ext", type_="check")
    op.drop_column("sellable_ext", "ends_at")
    op.drop_column("sellable_ext", "starts_at")
    op.drop_column("sellable_ext", "capacity")
