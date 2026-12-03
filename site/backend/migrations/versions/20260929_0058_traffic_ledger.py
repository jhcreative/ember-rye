"""traffic_* — the Traffic Ledger's aggregates, cursor and closed statements (BACKLOG-0265 S2/S5).

Revision ID: 20260929_0058
Revises: 20260925_0057
Create Date: 2026-09-29

Core tables (ADR-0088), no tenant_id. The contract (docs/api/BACKLOG-0265-traffic-ledger-contract.md
§2.1) is the shape; ADR-0104 is why.

  traffic_hourly            one row per (hour, class, family, path_key, host, status) of a
                            FINALIZED hour (O-7). Counts and bytes only.
  traffic_broken_referrers  "Broken for real" 404s by referrer: a same-origin path or a
                            cross-origin origin, never a full URL (O-5).
  traffic_daily             one COUNT of distinct People clients per UTC day (O-1). There is no
                            visitor table, hash or salt anywhere: uniques are recomputed from the
                            raw log, which lives on the host for 90 days and is never backed up.
  traffic_cursor            the singleton read position (file head sha256 + byte offset).
  traffic_statements        closed months. Append-only for the app role by GRANT
                            (core/db_roles.py, O-10), like audit_log.

The number is claimed at merge (C-15): if the lane has moved past 0057, re-point down_revision.
The one-core-head check in tests/test_postgres_migrations.py is what catches a miss.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260929_0058"
down_revision = "20260925_0057"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "traffic_hourly",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), primary_key=True),
        sa.Column("hour", sa.DateTime(timezone=True), nullable=False),
        sa.Column("class_id", sa.String(24), nullable=False),
        sa.Column("family", sa.String(40), nullable=False, server_default=""),
        sa.Column("path_key", sa.String(256), nullable=False),
        sa.Column("host", sa.String(253), nullable=False),
        sa.Column("status", sa.SmallInteger(), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("bytes_out", sa.BigInteger(), nullable=False, server_default="0"),
        sa.UniqueConstraint(
            "hour", "class_id", "family", "path_key", "host", "status", name="uq_traffic_hourly_key"
        ),
        sa.CheckConstraint("count > 0", name="ck_traffic_hourly_count_positive"),
    )
    op.create_index("ix_traffic_hourly_class_hour", "traffic_hourly", ["class_id", "hour"])
    op.create_index(
        "ix_traffic_hourly_family_path_hour", "traffic_hourly", ["family", "path_key", "hour"]
    )

    op.create_table(
        "traffic_broken_referrers",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=True), primary_key=True),
        sa.Column("hour", sa.DateTime(timezone=True), nullable=False),
        sa.Column("path_key", sa.String(256), nullable=False),
        sa.Column("referrer_key", sa.String(256), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.UniqueConstraint(
            "hour", "path_key", "referrer_key", name="uq_traffic_broken_referrers_key"
        ),
        sa.CheckConstraint("count > 0", name="ck_traffic_broken_referrers_count_positive"),
    )

    op.create_table(
        "traffic_daily",
        sa.Column("day", sa.Date(), primary_key=True),
        sa.Column("people_uniques", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("uniques_floor", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("complete", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("gap", sa.Boolean(), nullable=False, server_default=sa.false()),
    )

    op.create_table(
        "traffic_cursor",
        sa.Column("id", sa.SmallInteger(), primary_key=True),
        sa.Column("file_inode", sa.BigInteger(), nullable=True),
        sa.Column("file_head_sha256", sa.LargeBinary(32), nullable=True),
        sa.Column("offset", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("day_start_inode", sa.BigInteger(), nullable=True),
        sa.Column("day_start_head_sha256", sa.LargeBinary(32), nullable=True),
        sa.Column("day_start_offset", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("finalized_through", sa.DateTime(timezone=True), nullable=True),
        sa.Column("first_line_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_line_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("lines_total", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("lines_rejected", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("lines_oversize", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("gaps", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("taxonomy_version", sa.String(40), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("id = 1", name="ck_traffic_cursor_singleton"),
    )

    op.create_table(
        "traffic_statements",
        sa.Column("month", sa.Date(), primary_key=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("taxonomy_version", sa.String(40), nullable=False),
        sa.Column("body_json", JSONB(), nullable=False),
        sa.Column("csv_text", sa.Text(), nullable=False),
        sa.Column("csv_sha256", sa.String(64), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("traffic_statements")
    op.drop_table("traffic_cursor")
    op.drop_table("traffic_daily")
    op.drop_table("traffic_broken_referrers")
    op.drop_index("ix_traffic_hourly_family_path_hour", table_name="traffic_hourly")
    op.drop_index("ix_traffic_hourly_class_hour", table_name="traffic_hourly")
    op.drop_table("traffic_hourly")
