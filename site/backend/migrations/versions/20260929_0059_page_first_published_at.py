"""BACKLOG-0259 — pages.first_published_at: the server's record that a page has been public.

0253 derives a post's slug from its title on the FIRST publish, and decided "first" by
`published_at IS NULL`. `published_at` is editor-settable (BLOG-06 AC-06.04), so a backdated
draft published at its placeholder, and a cleared date moved a public address with no 301.

  pages.first_published_at — nullable timestamptz, written once by the publish transition,
                             on no request schema. NULL = never published.

Backfill, conservative on purpose. Nothing recorded a first publish until now, so a row that
MAY have been public is counted as public:

  status = 'published'            → published_at, else created_at (the 0036 backfill's rule)
  draft with published_at set     → published_at. Either unpublished after going live, or a
                                    draft backdated before its first publish; the two cannot
                                    be told apart now. Counting the second as public keeps its
                                    placeholder (the author can Rename); counting the first as
                                    new would move a live address. Only the first harm is silent.
  draft, no published_at          → NULL.

The number is claimed at merge: the 0265 traffic ledger also drafted 0058 off 0057. Whichever
lands second re-points its down_revision (and renumbers); the one-core-head check in
tests/test_postgres_migrations.py is what catches a miss.

Revision ID: 20260929_0059
Revises: 20260929_0058
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260929_0059"
down_revision = "20260929_0058"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pages", sa.Column("first_published_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.execute(
        "UPDATE pages SET first_published_at = COALESCE(published_at, created_at)"
        " WHERE status = 'published' OR published_at IS NOT NULL"
    )


def downgrade() -> None:
    op.drop_column("pages", "first_published_at")
