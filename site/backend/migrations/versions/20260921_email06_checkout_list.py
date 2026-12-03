"""Email-sync module — a second destination for buyers (EMAIL-F3).

Revision ID: 20260921_email06
Revises: 20260731_email05
Create Date: 2026-09-21

WHY. `default_list_ref` was the module's only destination, and two consumers wrote to it: the
Signup block (a newsletter signup) and the ecom checkout consent (a buyer). So a buyer was
mirrored into the newsletter's form, and the ESP's double-opt-in email for that form — "Thanks
for signing up" — arrived beside their receipt (BACKLOG-0176 half B). A second slot lets the
site owner point buyers at a form whose confirmation email speaks to a buyer.

NULLABLE, NULL MEANS "USE THE SIGNUP FORM". No backfill and no default: every site that exists at
this revision has one destination and keeps behaving exactly as it did until an operator sets the
second one. The fallback lives in the ecom router (`checkout_list_ref or default_list_ref`), so
this column being absent from an older export is the same state as never having set it.

Reversibility: downgrade drops the column. Configuration, not a consent record — consent rows and
mirror jobs carry their own `list_ref`, so a rollback loses only the selection and the operator
re-picks. No audit history is destroyed.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260921_email06"
down_revision = "20260731_email05"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_email_config", sa.Column("checkout_list_ref", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("mod_email_config", "checkout_list_ref")
