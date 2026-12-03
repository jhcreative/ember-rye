"""BLOG-06 — pages.published_at: first-class core publish timestamp.

Revision ID: 20260727_0036
Revises: 20260726_0035
Create Date: 2026-07-24

Adds `pages.published_at` (nullable timestamptz). This replaces the faked-from-
`updated_at` publish date the blog feed used to emit (modules/blog/backend/posts.py),
which re-dated and re-sorted every post on any content edit — fatal for the
rockstarblends DropInBlog migration, where imported posts carry real historical
dates. The column is set once on the first draft→published transition in application
code (routers/pages.py) and is editor-settable for backdating; it is NOT trigger-
managed (unlike updated_at) and NOT re-dated by later edits.

Backfill (AC-06.01): existing PUBLISHED rows get `published_at = created_at` — the
honest available signal for a page that was already live before this column existed
(created_at predates or equals its true publish time; updated_at is explicitly NOT
used, since it drifts on every edit). Drafts stay NULL ("never published").

CORE migration — ships in every instance regardless of installed modules (published_at
is a core Page column, first consumed by the blog module but not blog-local), and it
advances the core head from 0035 to this rev. Under ADR-0038 this roots on the core
head branch and forces no module rebase.

Reversibility (DOD-1): downgrade drops the column. The backfilled values are
regenerable (re-derivable from created_at for published rows), so a downgrade loses
only editor-set/first-publish timestamps — acceptable, and the column is additive.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260727_0036"
down_revision = "20260726_0035"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
    )
    # Backfill: existing live pages get published_at = created_at; drafts stay NULL.
    # created_at (never updated_at) is the honest historical signal for a page that
    # was already published before this column existed.
    op.execute(
        "UPDATE pages SET published_at = created_at WHERE status = 'published'"
    )


def downgrade() -> None:
    op.drop_column("pages", "published_at")
