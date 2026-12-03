"""Ecom module — what a product's Offer may say about shipping and returns (BACKLOG-0220).

Revision ID: 20260924_ecom17
Revises: 20260922_ecom16
Create Date: 2026-09-24

WHAT IT IS. Four nullable columns on `mod_ecom_config`: `ships_to_country` (ISO 3166-1
alpha-2), `return_policy_category` (`finite` | `unlimited` | `not_permitted`), `return_days`
(the window, for `finite`) and `returns_path` (the page that states the policy in words).

WHY. Madi's live audit (F-17): every Offer carries price and availability but no
`shippingDetails` and no `hasMerchantReturnPolicy`, though the shop publishes both. The tier
table says what one item costs to ship; nothing said WHERE the shop ships or what its return
window is, and structured data must not guess either (PQ-5).

NULL on every existing instance, so no product page states anything new until a merchant
fills them in.

Reversibility (DOD-1): downgrade drops the four columns; the Offer goes back to saying nothing.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260924_ecom17"
down_revision = "20260922_ecom16"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_config", sa.Column("ships_to_country", sa.String(2), nullable=True))
    op.add_column(
        "mod_ecom_config", sa.Column("return_policy_category", sa.String(), nullable=True)
    )
    op.add_column("mod_ecom_config", sa.Column("return_days", sa.Integer(), nullable=True))
    op.add_column("mod_ecom_config", sa.Column("returns_path", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("mod_ecom_config", "returns_path")
    op.drop_column("mod_ecom_config", "return_days")
    op.drop_column("mod_ecom_config", "return_policy_category")
    op.drop_column("mod_ecom_config", "ships_to_country")
