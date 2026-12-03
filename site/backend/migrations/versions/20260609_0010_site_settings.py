"""site_settings — per-instance singleton config (Editor Site tab).

Revision ID: 20260609_0010
Revises: 20260608_0009
Create Date: 2026-06-09

Creates `site_settings` — one row (id = 1, enforced by a CHECK) holding the
published contact info the footer + structured data consume, and (later) the
brand-logo asset references. SEEDS the id=1 row so GET /api/site-settings always
returns a record on a fresh instance (no "first write must INSERT" branch).

Reversibility (DOD-1): downgrade drops the table. Nothing references it.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260609_0010"
down_revision = "20260608_0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "site_settings",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column("contact_email", sa.String(), nullable=True),
        sa.Column("contact_phone", sa.String(), nullable=True),
        sa.Column("address_line1", sa.String(), nullable=True),
        sa.Column("address_line2", sa.String(), nullable=True),
        sa.Column("address_city", sa.String(), nullable=True),
        sa.Column("address_region", sa.String(), nullable=True),
        sa.Column("address_postal_code", sa.String(), nullable=True),
        sa.Column("address_country", sa.String(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint("id = 1", name="site_settings_singleton"),
    )
    # Seed the singleton row so the GET endpoint always has a record to return.
    op.execute("INSERT INTO site_settings (id) VALUES (1)")


def downgrade() -> None:
    op.drop_table("site_settings")
