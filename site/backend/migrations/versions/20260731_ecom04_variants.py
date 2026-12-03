"""Ecom module — sellable variants: two option sets, keys and values the author's (M2g).

Revision ID: 20260731_ecom04
Revises: 20260731_ecom03
Create Date: 2026-07-31

John's ruling (2026-07-31): variants are 100% configurable key and value, **two option sets
maximum per item**, with price AND stock per variant, across all three facets.

The cap is why this is a table of columns rather than a JSON blob. The widest row is two
key/value pairs, so "what was this priced and counted as" is queryable without a migration —
the same posture ADR-0057 takes for the transaction log.

Three shapes worth checking before adding to this file:

  1. `count_available` is THE authority when a sellable has variants (AC-M2g.11). The
     extension's own `inventory_units`/`capacity` remain for the no-variant case. One rule
     for both: the countable resource lives on the row that is BOUGHT, so M3c's advisory
     lock never branches on facet.

  2. `price_cents` is NULLABLE and NULL means "inherit the sellable's price" (AC-M2g.09).
     An author with one price for every combination types it once.

  3. A transaction line does NOT get a foreign key here. It copies the pair as text
     (ADR-0057), so renaming an option value or deleting the sellable leaves an existing
     order still saying exactly what was sold.

The UNIQUE constraint is on the combination, not on the row: one sellable cannot offer
"Small/Red" twice. `option_2_value` is NULL for a single-set matrix, and Postgres treats
NULLs as distinct in a unique index — so `NULLS NOT DISTINCT` is required, or a one-set
sellable could hold "Small" twice and the storefront would render a duplicate option.

Reversibility: downgrade drops the table. A sellable reverts to its extension-level price
and count, which is exactly what it had before its variants were authored.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260731_ecom04"
down_revision = "20260731_ecom03"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "mod_ecom_sellable_variant",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "page_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("sellable_ext.page_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("option_1_key", sa.String(), nullable=False),
        sa.Column("option_1_value", sa.String(), nullable=False),
        sa.Column("option_2_key", sa.String(), nullable=True),
        sa.Column("option_2_value", sa.String(), nullable=True),
        sa.Column("price_cents", sa.Integer(), nullable=True),
        sa.Column("count_available", sa.Integer(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        # Both halves of the second set, or neither — a key with no value is a
        # half-recorded option, the kind of row that reads as data and means nothing.
        sa.CheckConstraint(
            "(option_2_key IS NULL) = (option_2_value IS NULL)",
            name="mod_ecom_variant_option2_pair_check",
        ),
        sa.CheckConstraint(
            "price_cents IS NULL OR price_cents >= 0",
            name="mod_ecom_variant_price_nonneg_check",
        ),
        sa.CheckConstraint(
            "count_available IS NULL OR count_available >= 0",
            name="mod_ecom_variant_count_nonneg_check",
        ),
    )
    op.create_index(
        "ix_mod_ecom_sellable_variant_page_id", "mod_ecom_sellable_variant", ["page_id"]
    )
    op.create_index(
        "ix_mod_ecom_sellable_variant_tenant_id", "mod_ecom_sellable_variant", ["tenant_id"]
    )
    # NULLS NOT DISTINCT — see the module docstring. Without it a single-option-set sellable
    # could hold the same value twice, because every row's `option_2_value` is NULL and
    # Postgres would call each of those pairs unique.
    op.create_index(
        "uq_mod_ecom_variant_combination",
        "mod_ecom_sellable_variant",
        ["page_id", "option_1_value", "option_2_value"],
        unique=True,
        postgresql_nulls_not_distinct=True,
    )


def downgrade() -> None:
    op.drop_index("uq_mod_ecom_variant_combination", table_name="mod_ecom_sellable_variant")
    op.drop_index(
        "ix_mod_ecom_sellable_variant_tenant_id", table_name="mod_ecom_sellable_variant"
    )
    op.drop_index("ix_mod_ecom_sellable_variant_page_id", table_name="mod_ecom_sellable_variant")
    op.drop_table("mod_ecom_sellable_variant")
