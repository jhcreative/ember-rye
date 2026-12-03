"""BACKLOG-0546 (second setting) — site_settings.hero_column_title: keep or drop the in-column title.

Revision ID: 20261201_0072
Revises: 20261201_0071
Create Date: 2026-12-01

Under an image hero the arrival <h1> scrolls away with the hero and the page title appears again in
the column, at h3 size (John, 2026-08-11, every width). On a page whose content opens with its own
headline (Ember & Rye's Home, image-led) that reads as the name said twice. John, 2026-12-01: a site
may drop it.

NULLABLE, no default, no data step (ADR-0109): NULL = shown, every site today, byte-for-byte —
root.tsx prints nothing. FALSE = dropped. THE DOWNGRADE IS LOSSY of the value only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261201_0072"
down_revision = "20261201_0071"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("hero_column_title", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "hero_column_title")
