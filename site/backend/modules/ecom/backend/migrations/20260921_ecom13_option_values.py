"""Ecom module — option VALUE decorations and the price-only set (ECOM-VAR-01, BACKLOG-0188).

Revision ID: 20260921_ecom13
Revises: 20260920_ecom12
Create Date: 2026-09-21

WHAT IT IS. `mod_ecom_option_value` — one row per (sellable, option key, option value) carrying
what a combination row cannot: the value's picture (`image_media_id`, FK media, SET NULL on a
deleted photo so the value falls back to the cover rather than to a broken image) and, for a
value of the sellable's price-only set, its `price_delta_cents`. And `sellable_ext.price_only_key`
— the at-most-one option set that adjusts the price without forking the count; NULL is today's
behaviour (every set is a matrix axis). And on `mod_ecom_transaction_line`, the price-only
choice AS SOLD (`option_key`, `option_value`, `option_delta_cents`) — its own columns, because
`variant_1/2` are how a line finds the counted row it holds and consumes.

Reversibility (DOD-1): downgrade drops the table and the column. What is lost is every value
image and every price-only set; the variant rows, and so every counted combination, are untouched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260921_ecom13"
down_revision = "20260920_ecom12"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("sellable_ext", sa.Column("price_only_key", sa.String(), nullable=True))
    op.add_column("mod_ecom_transaction_line", sa.Column("option_key", sa.String(), nullable=True))
    op.add_column(
        "mod_ecom_transaction_line", sa.Column("option_value", sa.String(), nullable=True)
    )
    op.add_column(
        "mod_ecom_transaction_line",
        sa.Column("option_delta_cents", sa.Integer(), nullable=True),
    )
    op.create_table(
        "mod_ecom_option_value",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "page_id",
            UUID(as_uuid=True),
            sa.ForeignKey("sellable_ext.page_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("option_key", sa.String(), nullable=False),
        sa.Column("option_value", sa.String(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "image_media_id",
            UUID(as_uuid=True),
            sa.ForeignKey("media.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("price_delta_cents", sa.Integer(), nullable=False, server_default="0"),
        sa.UniqueConstraint(
            "page_id", "option_key", "option_value", name="mod_ecom_option_value_unique"
        ),
    )
    op.create_index(
        "ix_mod_ecom_option_value_page_id", "mod_ecom_option_value", ["page_id"]
    )
    op.create_index(
        "ix_mod_ecom_option_value_tenant_id", "mod_ecom_option_value", ["tenant_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_mod_ecom_option_value_tenant_id", table_name="mod_ecom_option_value")
    op.drop_index("ix_mod_ecom_option_value_page_id", table_name="mod_ecom_option_value")
    op.drop_table("mod_ecom_option_value")
    op.drop_column("mod_ecom_transaction_line", "option_delta_cents")
    op.drop_column("mod_ecom_transaction_line", "option_value")
    op.drop_column("mod_ecom_transaction_line", "option_key")
    op.drop_column("sellable_ext", "price_only_key")
