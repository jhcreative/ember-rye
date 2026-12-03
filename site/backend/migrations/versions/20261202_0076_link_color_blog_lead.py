"""BACKLOG-0577 — site_settings.link_color and .blog_lead_card: two looks a site chooses.

Revision ID: 20261202_0076
Revises: 20261202_0075
Create Date: 2026-12-02

The Ember & Rye sign-off made two looks every site would have seen at its move: content links in
the brand colour (0553, X6) and the blog index led by a wide card (0564). John, 2026-12-02: "site
setting". Each is a site's choice, and unset is the look every site had before.

NULLABLE, no default, no data step (ADR-0109): NULL = the accessible blue link and today's blog
index, byte-for-byte. link_color 'brand' = the brand primary where it reads as text on the ground
(else still the blue); blog_lead_card true = the lead card. THE DOWNGRADE IS LOSSY of the values
only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261202_0076"
down_revision = "20261202_0075"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("link_color", sa.String(), nullable=True))
    op.add_column("site_settings", sa.Column("blog_lead_card", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "blog_lead_card")
    op.drop_column("site_settings", "link_color")
