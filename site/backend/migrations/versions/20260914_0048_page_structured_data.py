"""pages — `structured_data` (BACKLOG-0149, 0.9.73).

Revision ID: 20260914_0048
Revises: 20260908_0047
Create Date: 2026-09-14

One nullable JSON column: a page's own schema.org entity, as a small allow-listed document
(`schemas.structured_data` — `Person` today; `Event` / `Article` are the named next members).
NULL means the page declares nothing beyond Tailor's `WebPage`, so every already-deployed
instance migrates with nothing to render and nothing to backfill. Reversibility (DOD-1):
downgrade drops exactly the column it added.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260914_0048"
down_revision = "20260908_0047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column("structured_data", JSONB().with_variant(sa.JSON(), "sqlite"), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("pages", "structured_data")
