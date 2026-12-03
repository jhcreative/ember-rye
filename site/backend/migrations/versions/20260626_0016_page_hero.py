"""HERO-01 — add `pages.hero_layout` and `pages.hero_media_id`.

Revision ID: 20260626_0016
Revises: 20260626_0015
Create Date: 2026-06-26

Adds the page-level HERO composition primitives:

  - `hero_layout` text NOT NULL DEFAULT 'simple_text' — the page's hero
    presentation template: 'image_hero' (a full-bleed hero image that settles
    into the header on scroll), 'text_hero', or 'simple_text' (a normal page
    with the canonical title, no hero). This is INDEPENDENT of `layout`
    (pillar/child) — they are orthogonal axes. A CHECK constraint pins the value
    set at the DB layer (Orly's standard: invariants in the database, not only
    the app) — mirroring the `layout`/`status` CHECKs.
  - `hero_media_id` text NULL — the media-library UUID of the hero image, used
    only when hero_layout='image_hero'. The same media-reference pattern as
    gallery items (a pointer to the shared media library, never duplicated
    bytes). No FK: media lifecycle is managed app-side (a deleted image simply
    leaves a dangling pointer the render path tolerates), the same posture as
    galleries.

Backfill: every existing row is set to 'simple_text' (the default already
covers them; the explicit UPDATE makes the intent unambiguous — every page is a
normal page until an operator chooses a hero). `hero_media_id` stays NULL.

Reversibility (DOD-1): downgrade drops the CHECK and both columns. The only data
lost is the per-page hero choice and image pointer — re-establishable through the
editor; no page content or media bytes are touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260626_0016"
down_revision = "20260626_0015"
branch_labels = None
depends_on = None

_HERO_LAYOUT_CHECK = "pages_hero_layout_valid"


def upgrade() -> None:
    # 1. hero_layout — NOT NULL with the 'simple_text' default so the column is
    #    safe for any concurrent insert, then explicitly backfilled.
    op.add_column(
        "pages",
        sa.Column(
            "hero_layout",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'simple_text'"),
        ),
    )
    op.execute(sa.text("UPDATE pages SET hero_layout = 'simple_text'"))

    # 2. hero_media_id — nullable; existing rows have no hero image.
    op.add_column("pages", sa.Column("hero_media_id", sa.Text(), nullable=True))

    # 3. DB-layer backstop on the hero_layout value set (the app also validates).
    op.create_check_constraint(
        _HERO_LAYOUT_CHECK,
        "pages",
        "hero_layout IN ('image_hero', 'text_hero', 'simple_text')",
    )


def downgrade() -> None:
    op.drop_constraint(_HERO_LAYOUT_CHECK, "pages", type_="check")
    op.drop_column("pages", "hero_media_id")
    op.drop_column("pages", "hero_layout")
