"""BACKLOG-0554 — site_settings.heading_align: the site's section headings centred or left.

Revision ID: 20261202_0074
Revises: 20261201_0073
Create Date: 2026-12-02

Section headings, block titles and FAQ questions centre in the content column (John, 2026-07-01).
A site whose pages lead with left-set, image-led rows (Ember & Rye; Jony's sign-off walk,
2026-12-02: "one H2 style site-wide, left-aligned, matching Home") may set them left instead.

NULLABLE, no default, no data step (ADR-0109): NULL = centred, every site today, byte-for-byte —
root.tsx prints nothing. 'left' = left. THE DOWNGRADE IS LOSSY of the value only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261202_0074"
down_revision = "20261201_0073"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("heading_align", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "heading_align")
