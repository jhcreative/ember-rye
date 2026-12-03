"""GALLERY-01 / ADR-0021 — add `pages.galleries` jsonb for photo-gallery bindings.

Revision ID: 20260616_0012
Revises: 20260609_0011
Create Date: 2026-06-16

Adds one column to `pages`:
  - `galleries` jsonb NOT NULL DEFAULT '[]'::jsonb — the page's list of gallery
    bindings ({name, title?, items[]}). Shape is enforced at the API edge by
    schemas/galleries.GalleryBinding; at the DB layer it is an opaque jsonb
    document, the same posture as `feeds` and the html/js/scss text buffers.

Mirror of 20260603_0007 (page_feeds): NOT NULL with a server default backfills
every existing row with `[]` cleanly — no data-migration step — and inserts that
omit the column still satisfy the constraint.

Reversibility (DOD-1): downgrade drops the column. The only thing lost is the
gallery bindings' editorial metadata; the referenced images live on in the media
library (this column holds references, never bytes), so no image data is lost.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260616_0012"
down_revision = "20260609_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column(
            "galleries",
            JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("pages", "galleries")
