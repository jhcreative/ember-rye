"""Ecom module — the merchant's TRUST STRIP on every product page (BACKLOG-0195).

Revision ID: 20260921_ecom14
Revises: 20260921_ecom13
Create Date: 2026-09-21

WHAT IT IS. One more column on the merchant's config row (`mod_ecom_config`, ecom12): the
five-or-so promises a shop makes once — "100% plant based", "cruelty free", "free shipping
over $135" — rendered as the brand's mark over a caption, the same on every product, under
the fold and above the authored Sections. A JSON list of `{caption}` (≤ 6, ≤ 40 chars each;
the schema is the edge and the read re-validates), NULL = no strip. Per-shop in config rather
than a core block (Pete + Cesar + Jony on the ticket): "the same on every product" is only
true by construction when the merchant writes it once.

Reversibility (DOD-1): downgrade drops the column; what is lost is each merchant's strip.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260921_ecom14"
down_revision = "20260921_ecom13"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_config", sa.Column("trust_strip", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("mod_ecom_config", "trust_strip")
