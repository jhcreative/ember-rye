"""site_settings — `footer_text` (FOOT-01, 0.9.52).

Revision ID: 20260908_0047
Revises: 20260904_0046
Create Date: 2026-09-08

One nullable JSON column: the footer fine print — a centred title over an array of
columns of plain-text paragraphs, plus full-width lines — as `{"title", "columns", "lines"}`.
rockstarblends.com's legally load-bearing disclaimer copy is the first occupant. NULL means
no panel, so every already-deployed instance migrates with nothing to render and nothing to
backfill. Reversibility (DOD-1): downgrade drops exactly the column it added.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260908_0047"
down_revision = "20260904_0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "site_settings",
        sa.Column("footer_text", JSONB().with_variant(sa.JSON(), "sqlite"), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("site_settings", "footer_text")
