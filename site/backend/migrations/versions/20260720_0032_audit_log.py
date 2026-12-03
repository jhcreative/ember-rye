"""SEC-03 — audit_log: the append-only security audit trail (T-R4 / T-R1).

Revision ID: 20260720_0032
Revises: 20260717_0031
Create Date: 2026-07-20

Creates:
  - `audit_log` — id (uuid pk), occurred_at (timestamptz, the only timestamp — the
    row is immutable, so there is deliberately no updated_at), action (text NOT NULL,
    dotted+stable e.g. `auth.login`, `user.create`), actor (text NULL — session email
    or NULL for an unauthenticated event), actor_ip (text NULL), target_type/target_id
    (text NULL — the acted-on object), tenant (text NULL — reserved for cross-instance
    aggregation; NULL on a single-tenant box), request_id (text NULL — per-request
    correlation), detail (jsonb NULL — data-minimized event context). Indexes on
    occurred_at, action, actor, tenant for the common "recent events / by-actor /
    by-action" reads.

Closes threat-model v0.5 T-R4 (no order/payment audit trail) and T-R1 (no audit of
privileged writes). Populated now for auth + user-management events; the Authorize.net
order/payment flow (E7) logs `order.*`/`payment.*` into the SAME table with no schema
change — the seam is here.

APPEND-ONLY is the honest-systems contract (PQ-5): the application never updates or
deletes a row (`core.audit.record_event` is write-once; the ORM model has no update
path). A DB-level REVOKE of UPDATE/DELETE on this table for the app role is a deferred
infrastructure-hardening step — the application contract is already write-once.

CORE migration — ships in every instance regardless of installed modules, and it
advances the core head from 0031 to this rev. Under ADR-0038 this forces no module
rebase: a module migration is its own branch root and declares only the specific core
revisions it references via `depends_on`, never the moving core head.

Reversibility (DOD-1): downgrade drops the table and its indexes. The only data lost is
the audit history itself — irrecoverable by nature, which is why a downgrade of this
migration in production is a deliberate act, not a routine rollback.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "20260720_0032"
down_revision = "20260717_0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "audit_log",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column(
            "occurred_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("actor", sa.String(), nullable=True),
        sa.Column("actor_ip", sa.String(), nullable=True),
        sa.Column("target_type", sa.String(), nullable=True),
        sa.Column("target_id", sa.String(), nullable=True),
        sa.Column("tenant", sa.String(), nullable=True),
        sa.Column("request_id", sa.String(), nullable=True),
        sa.Column("detail", JSONB(), nullable=True),
    )
    op.create_index("ix_audit_log_occurred_at", "audit_log", ["occurred_at"])
    op.create_index("ix_audit_log_action", "audit_log", ["action"])
    op.create_index("ix_audit_log_actor", "audit_log", ["actor"])
    op.create_index("ix_audit_log_tenant", "audit_log", ["tenant"])


def downgrade() -> None:
    op.drop_index("ix_audit_log_tenant", table_name="audit_log")
    op.drop_index("ix_audit_log_actor", table_name="audit_log")
    op.drop_index("ix_audit_log_action", table_name="audit_log")
    op.drop_index("ix_audit_log_occurred_at", table_name="audit_log")
    op.drop_table("audit_log")
