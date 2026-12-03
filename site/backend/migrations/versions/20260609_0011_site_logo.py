"""site_settings — brand-logo variant columns (SITE-LOGO-01).

Revision ID: 20260609_0011
Revises: 20260609_0010
Create Date: 2026-06-09

Adds the brand-logo columns to the existing `site_settings` singleton: storage
keys for the three server-rendered variants (header WebP ×1/×2, favicon PNG),
the source-upload uuid, editable alt text, and the source's true dimensions
(honest provenance). 0010 is immutable history — this is a NEW migration that
only ADDs nullable columns, so the seeded id=1 row needs no backfill.

Reversibility (DOD-1): downgrade drops exactly the columns it added.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260609_0011"
down_revision = "20260609_0010"
branch_labels = None
depends_on = None

# The columns this migration owns — added on upgrade, dropped on downgrade.
_LOGO_COLUMNS = (
    sa.Column("logo_header_1x", sa.String(), nullable=True),
    sa.Column("logo_header_2x", sa.String(), nullable=True),
    sa.Column("logo_favicon", sa.String(), nullable=True),
    sa.Column("logo_source", sa.String(), nullable=True),
    sa.Column("logo_alt", sa.String(), nullable=True),
    sa.Column("logo_source_width", sa.Integer(), nullable=True),
    sa.Column("logo_source_height", sa.Integer(), nullable=True),
)


def upgrade() -> None:
    for column in _LOGO_COLUMNS:
        op.add_column("site_settings", column)


def downgrade() -> None:
    for column in reversed(_LOGO_COLUMNS):
        op.drop_column("site_settings", column.name)
