"""BACKLOG-0207 — a tag carries an optional DESCRIPTION.

The blog's tag views (`/blog?tag=podcast`) are indexable collections (BACKLOG-0199 AC-5),
and every one of them described itself as "Blog" — the pillar's own description, repeated
on five URLs. A tag view needs a sentence of its own, and the tag is the only place that
sentence can live: it is the one fact every view of that tag shares. Nullable, free text,
no default — a tag with none gets a factual generated sentence at render (the count and the
site name), never an invented summary (PQ-5). Madi writes Rockstar's.

Revision ID: 20260924_0053
Revises: 20260923_0052
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260924_0053"
down_revision = "20260923_0052"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tags", sa.Column("description", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("tags", "description")
