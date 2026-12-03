"""Ecom module — free shipping over $N (BACKLOG-0197, John 2026-09-22: "leave the 150 — we
are going to program it next").

Revision ID: 20260922_ecom16
Revises: 20260922_ecom15
Create Date: 2026-09-22

WHAT IT IS. Two columns.

`mod_ecom_config.free_over_cents` — the order value at which shipping is waived, NULL = no
threshold. Until now "free shipping over $150" lived on a page, on the trust strip and in a
coupon anyone could type; the till knew nothing of it (PQ-5). The number is tested against
the SHIPPABLE subtotal — the discounted value of the physical goods in the cart — so a
10%-off code cannot carry a $145 cart over a $150 line (ADR-0091 §3, amended).

`mod_ecom_transaction.shipping_waived_reason` — `threshold` | `coupon` | NULL, beside the
existing `shipping_waived` boolean. Two reasons for one waiver is how a report comes to lie
about coupon uptake; every order written before this reads NULL, which is honest: no order
before it was waived by a threshold, and `shipping_waived` still says whether a coupon did.

NULL on every existing instance, so nothing changes until a merchant sets it.

Reversibility (DOD-1): downgrade drops both columns; the checkout charges the tier again.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260922_ecom16"
down_revision = "20260922_ecom15"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_config", sa.Column("free_over_cents", sa.Integer(), nullable=True))
    op.add_column(
        "mod_ecom_transaction", sa.Column("shipping_waived_reason", sa.String(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("mod_ecom_transaction", "shipping_waived_reason")
    op.drop_column("mod_ecom_config", "free_over_cents")
