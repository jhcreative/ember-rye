"""Plan 1 — add `pages.feeds` jsonb for RSS/feed bindings.

Revision ID: 20260603_0007
Revises: 20260603_0006
Create Date: 2026-06-02

(Rebased onto react-pivot 2026-06-03: re-pointed from 0005 to chain after
20260603_0006 page_status_author, which also branched off 0005.)

Adds one column to `pages`:
  - `feeds` jsonb NOT NULL DEFAULT '[]'::jsonb — the page's list of feed
    bindings ({name, kind, url, count}). Shape is enforced at the API edge by
    schemas/feeds.FeedBinding; at the DB layer it is an opaque jsonb document,
    the same posture as the html/js/scss text buffers.

NOT NULL with a server default means the column backfills cleanly on existing
rows (every page gets `[]`) without a data-migration step, and inserts that omit
it still satisfy the constraint.

Reversibility (DOD-1): downgrade drops the column. No data beyond feed bindings
is lost, and feed bindings are reconstructable from the editor — the feeds
themselves live on the third-party services, not here.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260603_0007"
down_revision = "20260603_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column(
            "feeds",
            JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("pages", "feeds")
