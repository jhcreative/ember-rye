"""Add the editable Site Title column.

Revision ID: 20260629_0020
Revises: 20260627_0019
Create Date: 2026-06-29

Adds `site_title` to the `site_settings` singleton — the site's NAME, the SAME value
as the scaffold `PUBLIC_SITE_NAME` (John, 2026-06-29). It drives the header wordmark
AND every page's `<title>` as "Page Title • Site Title". NULLABLE: a freshly migrated
instance has it unset, and the frontend falls back to `PUBLIC_SITE_NAME`, so titles
stay correct with no operator action; the Site tab lets the author override it.

Reversibility (DOD-1): downgrade drops the column. The only data lost is the author's
custom site title — re-establishable through the Site tab; no contact, brand, icon,
page, or media data is touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260629_0020"
down_revision = "20260627_0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "site_settings",
        sa.Column("site_title", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("site_settings", "site_title")
