"""Ecom module — payment-script evidence: observations, exceptions, notes (M6a).

Revision ID: 20260803_ecom05
Revises: 20260731_ecom04
Create Date: 2026-08-03

AC-M5.07 built the detection and recorded nothing — one WARNING log line, only when
something was unauthorised. Under the A-EP working assumption (John, 2026-08-02) PCI DSS v4
6.4.3 and 11.6.1 are mandatory rather than prudent, and both ask for a RECORD: a justified
inventory of what may execute on the payment page, and a mechanism whose operation can be
evidenced over a period. These four tables are that record.

Three shapes worth checking before adding to this file:

  1. THE OBSERVATION GRAIN IS `(tenant, origin, day)`, and Orly set it (D1, 2026-08-03).
     A single row per origin with `last_seen_at` is smaller and cannot answer "was the check
     running in March?" — a busy May overwrites a silent March. The unique constraint here is
     what makes the count-don't-insert rule (AC-M6a.02) expressible at all.

  2. AUTHORISED OBSERVATIONS ARE RECORDED TOO, and that is the whole point. Recording only
     the exceptions leaves an empty result ambiguous between "nothing changed", "no traffic"
     and "the reporter was suppressed". `authorized` is the SERVER's verdict, recomputed from
     the installed provider's declaration — never the client's claim.

  3. NOTHING IN THE EXCEPTION PATH IS DELETABLE. Notes are their own append-only table with
     no update path, mirroring `audit_log` (SEC-03). An operator who can delete an
     inconvenient exception has a report that says what the operator wants it to say.

`mod_ecom_script_evidence_meta` exists for Orly's D5, which the story did not have: the
reporting endpoint is ANONYMOUS and now INSERTS, so distinct unauthorised origins are capped
and the overflow is COUNTED rather than silently dropped. A silent cap is a report that lies
by omission.

NO PERSONAL DATA AND NO PAYMENT DATA lives in any of these. An observation is an origin and
a count — there is no buyer, no session, no IP and no transaction here. This records what the
PAGE loaded, not who was looking at it. Retention (AC-M6a.07) therefore protects the disk,
not the buyer.

Reversibility: downgrade drops all four. What is lost is the evidence history, which is why
the runbook exports before any destructive migration — but the CONTROL itself is unaffected,
because the detection lives in the router and the adapter, not here.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260803_ecom05"
down_revision = "20260731_ecom04"
branch_labels = None
depends_on = None

_STATES = (
    "open",
    "investigating",
    "resolved_authorised",
    "resolved_removed",
    "accepted_risk",
)


def upgrade() -> None:
    op.create_table(
        "mod_ecom_script_observation",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("origin", sa.String(), nullable=False),
        sa.Column("observed_on", sa.Date(), nullable=False),
        sa.Column("authorized", sa.Boolean(), nullable=False),
        sa.Column("observations", sa.Integer(), nullable=False, server_default="1"),
        sa.Column(
            "first_seen_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        # The rollup key. Without it AC-M6a.02's "update, do not insert" is unenforceable
        # and a busy shop fills its disk proving nothing changed.
        sa.UniqueConstraint(
            "tenant_id", "origin", "observed_on", name="mod_ecom_script_observation_day_key"
        ),
        sa.CheckConstraint("observations >= 0", name="mod_ecom_script_observation_count_check"),
    )
    op.create_index(
        "ix_mod_ecom_script_observation_tenant_id", "mod_ecom_script_observation", ["tenant_id"]
    )
    # Retention sweeps and every range query in the export filter on this column.
    op.create_index(
        "ix_mod_ecom_script_observation_observed_on",
        "mod_ecom_script_observation",
        ["observed_on"],
    )

    op.create_table(
        "mod_ecom_script_exception",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("origin", sa.String(), nullable=False),
        sa.Column("state", sa.String(), nullable=False, server_default="open"),
        sa.Column("review_date", sa.Date(), nullable=True),
        sa.Column(
            "first_seen_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("reopened_count", sa.Integer(), nullable=False, server_default="0"),
        # One row per distinct origin, ever. The row accumulates history; it is not
        # re-created per sighting.
        sa.UniqueConstraint("tenant_id", "origin", name="mod_ecom_script_exception_origin_key"),
        sa.CheckConstraint(
            "state IN ('" + "', '".join(_STATES) + "')",
            name="mod_ecom_script_exception_state_check",
        ),
        # `accepted_risk` REQUIRES a review date (Orly D2) — there is no permanent
        # acceptance, and an accepted risk with no date is how a finding goes invisible.
        # The API enforces this too; the constraint is the backstop for anything that
        # reaches the table another way.
        sa.CheckConstraint(
            "state <> 'accepted_risk' OR review_date IS NOT NULL",
            name="mod_ecom_script_exception_accepted_needs_date_check",
        ),
    )
    op.create_index(
        "ix_mod_ecom_script_exception_tenant_id", "mod_ecom_script_exception", ["tenant_id"]
    )

    op.create_table(
        "mod_ecom_script_exception_note",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "exception_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("mod_ecom_script_exception.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("author", sa.String(), nullable=False),
        sa.Column("body", sa.String(), nullable=False),
        sa.Column("state_from", sa.String(), nullable=False),
        sa.Column("state_to", sa.String(), nullable=False),
        # No `updated_at`, deliberately. Append-only, exactly as `audit_log` is: a note that
        # can be rewritten after the fact is a draft, not a disposition trail.
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
    )
    op.create_index(
        "ix_mod_ecom_script_exception_note_exception_id",
        "mod_ecom_script_exception_note",
        ["exception_id"],
    )
    op.create_index(
        "ix_mod_ecom_script_exception_note_tenant_id",
        "mod_ecom_script_exception_note",
        ["tenant_id"],
    )

    op.create_table(
        "mod_ecom_script_evidence_meta",
        sa.Column("tenant_id", sa.String(), primary_key=True),
        sa.Column("overflow_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("overflow_first_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("overflow_last_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "overflow_count >= 0", name="mod_ecom_script_evidence_meta_overflow_check"
        ),
    )


def downgrade() -> None:
    # Notes first — they FK the exceptions.
    op.drop_table("mod_ecom_script_evidence_meta")
    op.drop_table("mod_ecom_script_exception_note")
    op.drop_table("mod_ecom_script_exception")
    op.drop_table("mod_ecom_script_observation")
