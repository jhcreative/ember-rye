"""ALBUM-01 — add pages.thumbnail_media_id / thumbnail_focal_x / thumbnail_focal_y.

Revision ID: 20260724_0034
Revises: 20260722_0033
Create Date: 2026-07-24

Adds the per-page card thumbnail (the album/child "cover" image shown in a pillar's
child card grid — the album index):

  - `thumbnail_media_id` text NULL — media-library UUID of the cover image (a pointer,
    not duplicated bytes; same pattern as hero_media_id / gallery items).
  - `thumbnail_focal_x` float NULL — horizontal focal fraction (0..1) for the 4:5 crop.
  - `thumbnail_focal_y` float NULL — vertical focal fraction (0..1).

All NULL by default. A NULL thumbnail_media_id reads "no cover set" — the card grid then
falls back (thumbnail → hero → first gallery image → first image block → title-only), so
existing pages need no re-authoring. NULL focal on both reads "auto-centre" (0.5, 0.5).
The thumbnail carries its OWN focal point, independent of the hero's — it may be a
different image. Served through the existing 4:5 crop path (routers.media ?ar=4x5), which
quantizes the focal point into a bounded crop-variant key, so this adds no new crop code.

CORE migration — ships in every instance regardless of installed modules (a child cover
is a core page capability, not a module surface), and it advances the core head from 0033
to this rev. Under ADR-0038 this forces no module rebase: a module migration is its own
branch root and declares only the specific core revisions it references via `depends_on`,
never the moving core head. A core rev no module references is correctly irrelevant to
every module.

Reversibility (DOD-1): downgrade drops the three columns. The only data lost is the
per-page thumbnail reference + focal point, re-establishable through the editor; no page
content, hero, or media library row is touched. Free-form nullable columns, no CHECK — the
Pydantic schema bounds the focal fractions to 0..1 at the edge, and the serve path clamps +
quantises regardless.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260724_0034"
down_revision = "20260722_0033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable — existing rows have no thumbnail; NULL reads "no cover, use the fallback".
    op.add_column("pages", sa.Column("thumbnail_media_id", sa.String(), nullable=True))
    op.add_column("pages", sa.Column("thumbnail_focal_x", sa.Float(), nullable=True))
    op.add_column("pages", sa.Column("thumbnail_focal_y", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "thumbnail_focal_y")
    op.drop_column("pages", "thumbnail_focal_x")
    op.drop_column("pages", "thumbnail_media_id")
