"""D-08 — add pages.hero_focal_x / hero_focal_y (hero mobile-crop focal point).

Revision ID: 20260717_0031
Revises: 20260716_0030
Create Date: 2026-07-17

Adds the author-chosen focal point for the hero image's 4:5 mobile crop (D-08):

  - `hero_focal_x` float NULL — horizontal focal fraction (0..1).
  - `hero_focal_y` float NULL — vertical focal fraction (0..1).

NULL on both reads "auto-centre" — the crop falls back to (0.5, 0.5). Only
meaningful on an `image_hero` page (with `hero_media_id`); every other image
auto-centres. Stored as resolution-independent fractions; the media serve path
quantises them into a bounded 4:5 crop-variant key (routers.media — the focal
point never enters the cache key un-quantised, so it can't flood the variant
cache). Existing rows backfill to NULL = auto-centre, so no hero re-authoring is
forced.

CORE migration — ships in every instance regardless of installed modules, and it
advances the core head from 0030 to this rev. Under ADR-0038 this forces no module
rebase: a module migration is its own branch root and declares only the specific core
revisions it references via `depends_on`, never the moving core head (the retired
`requires.core_migration_head` pin). A core rev that no module references is correctly
irrelevant to every module.

Reversibility (DOD-1): downgrade drops the two columns. The only data lost is the
per-page focal point, re-establishable through the editor; no page content or hero
image is touched. Free-form nullable floats, no CHECK — the Pydantic schema bounds
them to 0..1 at the edge, and the serve path clamps + quantises regardless.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260717_0031"
down_revision = "20260716_0030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable — existing rows have no focal point; NULL reads "auto-centre".
    op.add_column("pages", sa.Column("hero_focal_x", sa.Float(), nullable=True))
    op.add_column("pages", sa.Column("hero_focal_y", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "hero_focal_y")
    op.drop_column("pages", "hero_focal_x")
