"""BACKLOG-0403 — tags.feature_layout: a tag says its posts use the feature fold.

Revision ID: 20261008_0064
Revises: 20261005_0063
Create Date: 2026-10-08

The blog's post fold (BACKLOG-0179: cover in a right column, lead section and byline left)
was applied to EVERY post at desktop, so a general post (an event, a science note) opened
off-centre beside an empty cover slot. John, 2026-10-08: podcast and botanicals "are the
exception to general event or science rule" — "basically those two categories get the one
template, the rest get core template with no overrides" — and the flag lives on the
site-level tag ("site level tag cascades to blog module tag"). So the fact sits on the tag
row: a post carrying any flagged tag renders the feature template; every other post renders
core's.

NULLABLE, no default, no data step (ADR-0109): NULL reads as off. Every existing tag is
off after this migration, so an instance must flag its feature tags after the deploy that
brings it (RSB: podcast + botanicals) or those posts render the plain template — the
rollout note in BACKLOG-0403.

THE DOWNGRADE IS LOSSY of the flag only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261008_0064"
down_revision = "20261005_0063"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tags", sa.Column("feature_layout", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("tags", "feature_layout")
