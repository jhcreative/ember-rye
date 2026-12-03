"""analytics_events — the cookieless visitor counter's storage (GA-06, ADR-0088).

Revision ID: 20260826_0045
Revises: 20260826_0044
Create Date: 2026-08-26

Core table (ADR-0088 — not `modules/analytics/`, which does not exist and is not built).
Shape matches `docs/prd/tailor-platform-spec.md` §5.7 exactly: a bigint identity PK (a
plain sequential integer, not a UUID — this is a high-volume append log whose PK is never
a public-facing identifier), `event_type` NOT NULL ('pageview' only for this story;
'click'/'session_start' are BACKLOG-0107), and `path`/`session_id`/`meta` all nullable per
the PRD's own shape (a future non-pageview event type may not carry a path; `meta` is
entirely unused until BACKLOG-0107's event types start writing to it).

No `tenant_id` — confirmed by ADR-0088: no model in this codebase carries one (one
process/DB per generated instance, the same singleton shape `site_settings` already uses).

Indexes on `event_type` and `ts` — the summary endpoint counts by event_type, and `ts` is
the natural range-scan column for any future per-period reporting (BACKLOG-0107's
dashboard). Neither is load-bearing for correctness, both are cheap on an append-only
table.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260826_0045"
down_revision = "20260826_0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "analytics_events",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), primary_key=True),
        sa.Column("event_type", sa.String(), nullable=False),
        sa.Column("path", sa.String(), nullable=True),
        sa.Column("session_id", sa.String(), nullable=True),
        sa.Column(
            "ts",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("meta", JSONB(), nullable=True),
    )
    op.create_index("ix_analytics_events_event_type", "analytics_events", ["event_type"])
    op.create_index("ix_analytics_events_ts", "analytics_events", ["ts"])


def downgrade() -> None:
    op.drop_index("ix_analytics_events_ts", table_name="analytics_events")
    op.drop_index("ix_analytics_events_event_type", table_name="analytics_events")
    op.drop_table("analytics_events")
