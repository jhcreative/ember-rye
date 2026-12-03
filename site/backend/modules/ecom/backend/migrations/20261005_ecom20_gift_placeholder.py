"""Ecom module — the gift card's placeholder, set by the shop (v1.0.4: BACKLOG-0370).

Revision ID: 20261005_ecom20
Revises: 20261002_ecom19
Create Date: 2026-10-05

WHAT IT IS. One column:

    mod_ecom_config.gift_placeholder     VARCHAR(80) NULL   the card box's placeholder

NULL reads as the platform default, "Add text for hand written note" (John, 2026-10-05), so every
existing shop shows that without a data step (ADR-0109). The length is the Pydantic cap restated
where a writer that skipped the contract still meets it.

THE DOWNGRADE IS LOSSY only of the shop's own wording; it drops the column and the drawer falls
back to the default. No order data is touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261005_ecom20"
down_revision = "20261002_ecom19"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_ecom_config", sa.Column("gift_placeholder", sa.String(length=80), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("mod_ecom_config", "gift_placeholder")
