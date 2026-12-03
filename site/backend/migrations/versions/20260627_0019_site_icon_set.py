"""ICON-01 — add the site icon-set storage-key columns.

Revision ID: 20260627_0019
Revises: 20260627_0018
Create Date: 2026-06-27

Replaces the single raster *logo* with an author-uploaded **icon set**: a header
**mark** (SVG or PNG, served as-is) plus a generated **favicon set** (a multi-
resolution `.ico` that is ALWAYS produced for universal coverage, the original
SVG favicon when one exists for crisp modern rendering, and an apple-touch PNG
for iOS bookmarks/home-screen). PWA manifest icons (192/512 + web manifest) are
deliberately deferred to the PWA slice (Cesar, ADR pending) — this migration adds
nothing for them.

Columns (all nullable — a fresh instance has none and the frontend falls back to
the bundled Tailor default assets; the seed populates these via the upload +
generation pipeline). They hold server-generated STORAGE KEYS, not URLs — the
router computes the served URL at read time, the same indirection the logo and
media use (so swapping local <-> Storage Box never rewrites stored rows):

  - `icon_mark`        text  — header mark storage key (SVG or PNG, served as-is).
  - `icon_mark_mime`   text  — 'image/svg+xml' | 'image/png' (serve Content-Type).
  - `favicon_ico`      text  — multi-resolution .ico (16/32/48), always generated.
  - `favicon_svg`      text  — SVG favicon storage key (present only when the
                                favicon source is an SVG); modern-browser crisp path.
  - `apple_touch_png`  text  — 180x180 PNG for iOS apple-touch-icon.
  - `icon_alt`         text  — editable alt for the header mark (defaults to site name).

SUPERSEDE, do not drop: the legacy `logo_header_1x/2x`, `logo_favicon`,
`logo_source*`, `logo_alt` columns from 0011 stay in place but dormant (John's
"supersede cleanly" — reversible, no data loss). The logo serve/upload routes are
retired in the router, not here.

Reversibility (DOD-1): downgrade drops the six icon columns. The only data lost is
the author's icon-set storage keys (the asset files are re-establishable by
re-uploading on the Site tab); no contact info, brand palette, logo, page content,
or media bytes are touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260627_0019"
down_revision = "20260627_0018"
branch_labels = None
depends_on = None

#: New columns — all nullable Text storage keys (+ the mark's MIME). Single source
#: for both upgrade (add) and downgrade (drop), in declared order.
_ICON_COLUMNS = (
    "icon_mark",
    "icon_mark_mime",
    "favicon_ico",
    "favicon_svg",
    "apple_touch_png",
    "icon_alt",
)


def upgrade() -> None:
    for name in _ICON_COLUMNS:
        op.add_column(
            "site_settings",
            sa.Column(name, sa.Text(), nullable=True),
        )


def downgrade() -> None:
    for name in reversed(_ICON_COLUMNS):
        op.drop_column("site_settings", name)
