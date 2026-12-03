"""Email-sync module — consent record + outbound mirror job (EMAIL-00 F2a, ADR-0056).

Revision ID: 20260724_email01
Revises: (none — BRANCH ROOT; see ADR-0038)
Create Date: 2026-07-24

MODULE-OWNED migration and the ROOT of the `email` Alembic branch (ADR-0038): its own
`branch_labels`, `down_revision = None`, and a SINGLE `depends_on` — the audit_log table
revision (`20260720_0032`), the module's one real cross-branch dependency: it writes audit
rows via core.audit.record_event, so audit_log must exist first. It does NOT anchor to the
pages baseline — these tables have no FK to `pages` and reference no page, so an
unexplained pages dep would be noise (and the linear core chain means depending on
audit_log transitively guarantees the whole core baseline ran anyway). It does NOT chain
onto the moving core head; boot runs `alembic upgrade heads` to resolve every branch.
Uninstall is `alembic downgrade email@base` (the explicit DROPs below).

Two tables (`mod_email_` prefix):

  - `mod_email_consent` — the proof-of-consent-to-mirror row (AC-4). CHECK `consent = true`
    is the value-domain backstop for "a consent row means consent" (the app never writes a
    `false` row; absence is the absence of consent).
  - `mod_email_mirror_job` — the outbound intent + bounded-retry state machine (AC-3).
    **NOT NULL FK `consent_id` → `mod_email_consent` (ondelete RESTRICT) is the DB-level
    'no consent record → no mirror' invariant (AC-4)** — a job cannot exist without its
    proof, and the proof cannot be deleted out from under it. CHECK `pending_handoff = true`
    pins the anti-poison contract (AC-6). A PARTIAL UNIQUE index on `idempotency_key` WHERE
    the job is still live makes a second in-flight mirror for the same subscriber+list
    unrepresentable, while letting a re-subscribe after a terminal state through (AC-3).

Reversibility (DOD-1): downgrade drops both tables. These are consent/audit records — a
production downgrade destroys proof-of-consent and is a deliberate, sign-off-gated act
(same posture as the ecom orders/audit note), never a routine rollback.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260724_email01"
down_revision = None
branch_labels = ("email",)
# The module's one genuine cross-branch dep: audit_log (we write via core.audit). No pages
# FK / page reference here, so no pages-baseline anchor (see the module docstring).
depends_on = ("20260720_0032",)


def upgrade() -> None:
    op.create_table(
        "mod_email_consent",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("contact_ref", sa.String(), nullable=False),
        sa.Column("email", sa.String(), nullable=False),
        sa.Column("normalized_email", sa.String(), nullable=False),
        sa.Column("consent", sa.Boolean(), nullable=False),
        sa.Column("consent_text", sa.Text(), nullable=False),
        sa.Column("consent_version", sa.String(), nullable=False),
        sa.Column("provider", sa.String(), nullable=False),
        sa.Column("list_ref", sa.String(), nullable=False),
        sa.Column("source_surface", sa.String(), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        # "a consent row IS consent" — no false row can masquerade as a denial record.
        sa.CheckConstraint("consent = true", name="ck_mod_email_consent_true"),
    )
    op.create_index("ix_mod_email_consent_tenant", "mod_email_consent", ["tenant_id"])
    op.create_index(
        "ix_mod_email_consent_norm_email", "mod_email_consent", ["normalized_email"]
    )

    op.create_table(
        "mod_email_mirror_job",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        # THE CONSENT INVARIANT (AC-4): NOT NULL FK + RESTRICT.
        sa.Column(
            "consent_id",
            UUID(as_uuid=True),
            sa.ForeignKey("mod_email_consent.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("provider", sa.String(), nullable=False),
        sa.Column("list_ref", sa.String(), nullable=False),
        sa.Column("normalized_email", sa.String(), nullable=False),
        sa.Column("idempotency_key", sa.String(), nullable=False),
        sa.Column("pending_handoff", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("state", sa.String(), nullable=False, server_default="pending"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("max_attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("provider_ref", sa.String(), nullable=True),
        sa.Column("last_result", sa.String(), nullable=True),
        sa.Column("last_error", sa.String(), nullable=True),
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
        # AC-6: this primitive ONLY ever hands the ESP a pending subscriber.
        sa.CheckConstraint("pending_handoff = true", name="ck_mod_email_job_pending"),
        sa.CheckConstraint(
            "state IN ('pending','retrying','sent','failed','dead_letter')",
            name="ck_mod_email_job_state",
        ),
        sa.CheckConstraint(
            "attempts >= 0 AND max_attempts >= 1", name="ck_mod_email_job_attempts"
        ),
    )
    op.create_index("ix_mod_email_job_consent", "mod_email_mirror_job", ["consent_id"])
    op.create_index("ix_mod_email_job_tenant", "mod_email_mirror_job", ["tenant_id"])
    op.create_index("ix_mod_email_job_idem", "mod_email_mirror_job", ["idempotency_key"])
    op.create_index("ix_mod_email_job_state", "mod_email_mirror_job", ["state"])
    # AC-3 dedupe: at most ONE live (pending|retrying) job per subscriber+list. A terminal
    # job leaves the predicate, so the dedupe state is bounded by terminal eviction and a
    # legitimate re-subscribe after terminal is allowed.
    op.create_index(
        "uq_mod_email_job_live_idem",
        "mod_email_mirror_job",
        ["idempotency_key"],
        unique=True,
        postgresql_where=sa.text("state IN ('pending','retrying')"),
    )


def downgrade() -> None:
    op.drop_index("uq_mod_email_job_live_idem", table_name="mod_email_mirror_job")
    op.drop_index("ix_mod_email_job_state", table_name="mod_email_mirror_job")
    op.drop_index("ix_mod_email_job_idem", table_name="mod_email_mirror_job")
    op.drop_index("ix_mod_email_job_tenant", table_name="mod_email_mirror_job")
    op.drop_index("ix_mod_email_job_consent", table_name="mod_email_mirror_job")
    op.drop_table("mod_email_mirror_job")
    op.drop_index("ix_mod_email_consent_norm_email", table_name="mod_email_consent")
    op.drop_index("ix_mod_email_consent_tenant", table_name="mod_email_consent")
    op.drop_table("mod_email_consent")
