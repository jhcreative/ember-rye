"""admin_sessions — stateful session store for cookie rotation (ADR-0018).

Revision ID: 20260608_0009
Revises: 20260608_0008
Create Date: 2026-06-08

Creates `admin_sessions`: one row per admin (`sub` PK), holding the `current_jti`
that `require_admin` accepts, plus `previous_jti` + `rotated_at` for the short
rotation grace window (the multi-tab / in-flight race, ADR-0018). This is the
minimal server-side state that makes "the old cookie dies on renew" literally
true — a stateless JWT cannot be invalidated before its `exp`.

For AUTH-min there is effectively one row (single admin). The table is the seam
AUTH-full grows into for per-device sessions + logout-everywhere.

Reversibility (DOD-1): downgrade drops the table. No other table references it,
so there is nothing to cascade — sessions are ephemeral auth state, not content.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260608_0009"
down_revision = "20260608_0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "admin_sessions",
        sa.Column("sub", sa.String(), primary_key=True, nullable=False),
        sa.Column("current_jti", UUID(as_uuid=True), nullable=False),
        sa.Column("previous_jti", UUID(as_uuid=True), nullable=True),
        sa.Column("rotated_at", sa.DateTime(timezone=True), nullable=True),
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
    )


def downgrade() -> None:
    op.drop_table("admin_sessions")
