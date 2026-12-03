"""BACKLOG-0559 — site_settings.not_found_media_id: the picture on the site's 404 page.

Revision ID: 20261202_0075
Revises: 20261202_0074
Create Date: 2026-12-02

A visitor who misses a page met one line and a link on bare paper (Jony's sign-off walk, NF1). The
404 now carries the site's own picture, a sentence and two actions; this is the picture, a media id
like the footer image (BACKLOG-0511), checked to exist on write.

NULLABLE, no default, no data step (ADR-0109): NULL = the 404 draws a brand band instead of a
photograph. THE DOWNGRADE IS LOSSY of the value only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261202_0075"
down_revision = "20261202_0074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("not_found_media_id", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "not_found_media_id")
