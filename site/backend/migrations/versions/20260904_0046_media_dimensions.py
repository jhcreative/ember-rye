"""media — intrinsic width/height columns (MEDIA-DIM, BACKLOG-0111).

Revision ID: 20260904_0046
Revises: 20260826_0045
Create Date: 2026-09-04

Adds the stored image's true pixel dimensions to `media`. Without them the public
renderer cannot emit `width`/`height` on a logo-wall `<img>` — the logo marks span
every aspect ratio a client might upload, so no single declared width is correct and
the browser reserves a zero-width box for all 22 of them (measured on the reference
instance: every logo is width 0 until its bytes arrive).

NULLABLE, and only ADDs — so no existing row needs a value at migrate time and this
is safe on every already-deployed client instance. Same shape and same reasoning as
20260609_0011's `logo_source_width`/`logo_source_height` on `site_settings`, which
its own docstring calls "the source's true dimensions (honest provenance)".

THIS MIGRATION DELIBERATELY DOES NO BACKFILL. It cannot: the image bytes live behind
`core.storage.Storage`, not in Postgres, so there is nothing for `op.execute` to
compute from — and an Alembic revision that reaches into object storage is a revision
that can fail for reasons which have nothing to do with the schema. Existing rows are
populated by `core.bootstrap.backfill_media_dimensions`, which runs in the startup
lifespan (so every deployed instance picks it up on its next deploy, with no operator
step) and is also exposed as `scripts/backfill_media_dimensions.py` for a live run.
A row that is never populated keeps NULL and renders without the attributes.

Reversibility (DOD-1): downgrade drops exactly the columns it added.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260904_0046"
down_revision = "20260826_0045"
branch_labels = None
depends_on = None

# The columns this migration owns — added on upgrade, dropped on downgrade.
_DIMENSION_COLUMNS = (
    sa.Column("width", sa.Integer(), nullable=True),
    sa.Column("height", sa.Integer(), nullable=True),
)


def upgrade() -> None:
    for column in _DIMENSION_COLUMNS:
        op.add_column("media", column)


def downgrade() -> None:
    for column in reversed(_DIMENSION_COLUMNS):
        op.drop_column("media", column.name)
