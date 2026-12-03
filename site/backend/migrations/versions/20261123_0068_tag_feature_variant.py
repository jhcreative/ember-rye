"""BACKLOG-0505 — tags.feature_variant: which composition a feature-layout tag's posts take.

Revision ID: 20261123_0068
Revises: 20261123_0067
Create Date: 2026-11-23

The feature layout (0064) has one composition: the title, byline and lead on the left, the cover
in a 400px column on the right (`text-led`). On a portfolio or shop post the photograph is the
work and wants the larger column: `image-led` puts the cover left at about 60%, the post's head,
byline and lead beside it, and the rest of its words full width below.

NULLABLE, no default, no data step (ADR-0109): NULL reads as `text-led`, so every existing
feature tag keeps today's fold. The value set is the API's (`text-led` | `image-led`); the
column is a plain string so a later composition needs no migration.

THE DOWNGRADE IS LOSSY of the setting only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261123_0068"
down_revision = "20261123_0067"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tags", sa.Column("feature_variant", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("tags", "feature_variant")
