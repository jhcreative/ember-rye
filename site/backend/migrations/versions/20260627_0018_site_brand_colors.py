"""HERO-01 Part A — add the four author-editable brand-colour columns.

Revision ID: 20260627_0018
Revises: 20260626_0017
Create Date: 2026-06-27

Adds the site-level brand palette (ADR-0025 "Navy & Cognac") to the
`site_settings` singleton — four NOT NULL colour columns, each its own semantic
slot (roles do not chain):

  - `brand_primary`    text NOT NULL DEFAULT '#1E2A38' — navy; chrome + primary
    button fill (white label) + headings when WCAG-safe as text.
  - `brand_secondary`  text NOT NULL DEFAULT '#B06B3C' — cognac; decorative accent.
  - `brand_background` text NOT NULL DEFAULT '#F7F4ED' — cream; page ground.
  - `brand_text`       text NOT NULL DEFAULT '#585C64' — slate; body running text.

These are the WCAG-complete shipped defaults: body text on background is 6.11:1
(comfortably over the AA 4.5:1 floor), so a freshly seeded instance renders
accessibility-clean with no operator action. The columns are NOT NULL with the
`server_default` so the add is safe for any concurrent insert; an explicit
`UPDATE` then seeds the existing id=1 singleton so the seed is unambiguous (the
same backfill-after-default pattern as 0016_page_hero).

Reversibility (DOD-1): downgrade drops the four columns. The only data lost is
the author's brand palette — re-establishable through the Site tab; no contact
info, logo, page content, or media bytes are touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260627_0018"
down_revision = "20260626_0017"
branch_labels = None
depends_on = None

# The WCAG-complete Tailor defaults (ADR-0025). Single source for both the
# column server_default and the explicit singleton seed below.
_BRAND_DEFAULTS = {
    "brand_primary": "#1E2A38",
    "brand_secondary": "#B06B3C",
    "brand_background": "#F7F4ED",
    "brand_text": "#585C64",
}


def upgrade() -> None:
    for name, default in _BRAND_DEFAULTS.items():
        op.add_column(
            "site_settings",
            sa.Column(
                name,
                sa.Text(),
                nullable=False,
                server_default=sa.text(f"'{default}'"),
            ),
        )
    # Make the id=1 seed unambiguous (the server_default already covers any row,
    # but the explicit UPDATE states the intent for the singleton on record).
    op.execute(
        sa.text(
            "UPDATE site_settings SET "
            "brand_primary = '#1E2A38', "
            "brand_secondary = '#B06B3C', "
            "brand_background = '#F7F4ED', "
            "brand_text = '#585C64'"
        )
    )


def downgrade() -> None:
    for name in _BRAND_DEFAULTS:
        op.drop_column("site_settings", name)
