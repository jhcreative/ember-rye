"""Ecom module — the merchant's commerce CONFIG row: the paid-ending line (BACKLOG-0180).

Revision ID: 20260920_ecom12
Revises: 20260920_ecom11
Create Date: 2026-09-20

WHAT IT IS. `mod_ecom_config` — a singleton per tenant like `mod_ecom_tax_config` — holding the
words that are the MERCHANT's rather than the module's. Its first column, `paid_line`, is the
sentence a buyer reads in the checkout drawer the moment a card is charged: BACKLOG-0176 put
John's Rockstar line into `checkout-flow.ts` as a constant, so every shop that installs the
module told its buyers about "Rockstar science, podcast & live event updates". The module's own
principle (shipping, coupons, tax): Rockstar's rules are the DEFAULT SHAPE, the merchant's to
change — and the paid line was the one place it was not followed. NULL = the module's neutral
default, which promises only what the module does.

Reversibility (DOD-1): downgrade drops the table. What is lost is each merchant's line; the
default speaks again.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260920_ecom12"
down_revision = "20260920_ecom11"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "mod_ecom_config",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("paid_line", sa.Text(), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("tenant_id", name="mod_ecom_config_tenant_key"),
    )


def downgrade() -> None:
    op.drop_table("mod_ecom_config")
