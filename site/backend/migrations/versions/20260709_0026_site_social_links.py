"""FOOTERNAV — add `site_settings.social_links` jsonb for footer social icons.

Revision ID: 20260709_0026
Revises: 20260709_0025
Create Date: 2026-07-09

Adds one column to the `site_settings` singleton:
  - `social_links` jsonb NOT NULL DEFAULT '[]'::jsonb — the ordered list of
    {platform, url} the public footer renders as brand-icon links. Shape (platform
    ∈ the supported set, https-only url, no duplicate platform) is enforced at the
    API edge by schemas/site_settings.SocialLink + SiteSettingsUpdate; at the DB
    layer it is an opaque jsonb document, the same posture as `pages.galleries` /
    `pages.feeds`.

Mirror of 20260616_0012 (page_galleries): NOT NULL with a server default backfills
the existing id=1 row with `[]` cleanly — no data-migration step — and a PUT that
omits the field leaves it unchanged (router keeps None = unchanged).

Reversibility (DOD-1): downgrade drops the column. The only thing lost is the
footer social links; no other site setting is touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260709_0026"
down_revision = "20260709_0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "site_settings",
        sa.Column(
            "social_links",
            JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("site_settings", "social_links")
