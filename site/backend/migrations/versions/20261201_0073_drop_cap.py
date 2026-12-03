"""BACKLOG-0549 — site_settings.drop_cap: keep or drop the lead section's drop cap.

Revision ID: 20261201_0073
Revises: 20261201_0072
Create Date: 2026-12-01

The first Section's first paragraph opens with a drop cap on every page (John, 2026-07-27), an
illuminated-manuscript convention. On a site that should read as a night out rather than a book
(Ember & Rye; John, 2026-12-01: "the drop cap reads like a book") a site may turn it off.

NULLABLE, no default, no data step (ADR-0109): NULL = on, every site today, byte-for-byte —
root.tsx prints nothing. FALSE = off. THE DOWNGRADE IS LOSSY of the value only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261201_0073"
down_revision = "20261201_0072"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("drop_cap", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "drop_cap")
