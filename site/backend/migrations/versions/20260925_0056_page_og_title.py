"""BACKLOG-0226 — a page carries an optional share title (og_title).

og:title was the page title, which on a navigation page is also the header nav label, so a
page whose label must stay short ("About") could not carry a descriptive share title. The
new column is nullable with no default: NULL keeps og:title = the page title, so every
existing page renders exactly as before (PP-8).

Revision ID: 20260925_0056
Revises: 20260924_0055
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260925_0056"
down_revision = "20260924_0055"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("pages", sa.Column("og_title", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "og_title")
