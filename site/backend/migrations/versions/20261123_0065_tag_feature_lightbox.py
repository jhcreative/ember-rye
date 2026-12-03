"""BACKLOG-0503 — tags.feature_lightbox: a feature-layout tag says whether its covers open in the lightbox.

Revision ID: 20261123_0065
Revises: 20261008_0064
Create Date: 2026-11-23

A post in the feature layout (a tag's `feature_layout`, 0064) shows its cover beside the title at
about 400px, with no way to see it larger; on a portfolio post the cover is the work. The house
lightbox (lib/lightbox.ts) already opens a gallery's photo full size. This column says whether a
feature post's cover opens in it.

ON BY DEFAULT, stored NULLABLE with no default and no data step (ADR-0109): NULL reads as ON, so
every existing feature tag gets the lightbox after this migration and only an explicit false turns
it off. The opposite of 0064's NULL-is-off, on purpose: the ticket's default is on.

THE DOWNGRADE IS LOSSY of the setting only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261123_0065"
down_revision = "20261008_0064"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tags", sa.Column("feature_lightbox", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("tags", "feature_lightbox")
