"""Email-sync module — the site's ONE destination list (ECOM-FRESH-M1b).

Revision ID: 20260729_email03
Revises: 20260729_email02
Create Date: 2026-07-29

ONE ROW, ONE SETTING. After the complexity review this module owns exactly one piece of
configuration: which provider list a signup goes to. It is a property of the SITE's provider
account, not of a page's copy — the signup heading and body live in the page's `blocks` jsonb,
because a headline is page-specific (Jony, 2026-07-29).

Not a key/value bag: a named column is checkable, typed, and shows up in a schema diff. A generic
settings table invites the next setting to arrive without a migration or a review.

A NULL/absent row is meaningful — signup refuses honestly rather than mirroring to a default list.
A subscriber landing on the wrong client list is worse than a failed signup.

Reversibility: downgrade drops the table. Configuration, not a consent record — a rollback loses
the selection and the operator re-picks.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260729_email03"
down_revision = "20260729_email02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "mod_email_config",
        sa.Column("id", UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("default_list_ref", sa.String(), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
    )
    # One config row per tenant — the uniqueness is the "single row" guarantee, enforced by the DB
    # rather than by app discipline.
    op.create_index(
        "uq_email_config_tenant", "mod_email_config", ["tenant_id"], unique=True
    )


def downgrade() -> None:
    op.drop_index("uq_email_config_tenant", table_name="mod_email_config")
    op.drop_table("mod_email_config")
