"""Ecom module — the trust strip's OWN mark (BACKLOG-0195 follow-up, John 2026-09-22).

Revision ID: 20260922_ecom15
Revises: 20260921_ecom14
Create Date: 2026-09-22

WHAT IT IS. `mod_ecom_config.trust_strip_mark_media_id` — the media-library image drawn above
each promise. The first cut drew the SITE's header mark; Rockstar's strip wants the brand's
star cluster, a different asset from the mortar-and-pestle in the header ("the icon is wrong
in the strip"). NULL = fall back to the site's icon mark, so a shop that never chooses one
still gets a mark. A UUID-shaped media id, validated at the edge like every media reference.

Reversibility (DOD-1): downgrade drops the column; the strip falls back to the site mark.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260922_ecom15"
down_revision = "20260921_ecom14"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_config", sa.Column("trust_strip_mark_media_id", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("mod_ecom_config", "trust_strip_mark_media_id")
