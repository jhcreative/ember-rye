"""BACKLOG-0546 — site_settings.hero_scrim_shape + hero_scrim_strength: the hero's scrim as data.

Revision ID: 20261201_0071
Revises: 20261124_0070
Create Date: 2026-12-01

The image hero lays a 70% wash of the brand primary over the whole photograph (hero-shell.scss,
John 2026-08-16). That is the right default for an unknown photo, and wrong for a site whose
photograph IS the brand: Ember & Rye's sunset turned navy. These two columns let a site choose:

  hero_scrim_shape     'full' | 'gradient' | NULL. NULL = 'full', today's wash. 'gradient'
                       darkens only behind the identity and title (and the nav strip), and leaves
                       the rest of the photograph its own colours.
  hero_scrim_strength  0 … 90 (percent) or NULL. NULL = 70. The frontend raises it to the AA
                       floor it computes from the palette (contrast.ts heroScrim), so white or
                       paper hero text passes 4.5:1 even over a white photograph.

NULLABLE, no default, no data step (ADR-0109): both NULL is every site today, byte-for-byte —
root.tsx emits nothing for them. THE DOWNGRADE IS LOSSY of the two values only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261201_0071"
down_revision = "20261124_0070"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("hero_scrim_shape", sa.String(), nullable=True))
    op.add_column("site_settings", sa.Column("hero_scrim_strength", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "hero_scrim_strength")
    op.drop_column("site_settings", "hero_scrim_shape")
