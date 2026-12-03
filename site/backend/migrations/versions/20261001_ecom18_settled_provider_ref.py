"""Ecom module — the order records which processor charge settled it (DOD-3 M-1, ADR-0110 §4).

Revision ID: 20261001_ecom18
Revises: 20260924_ecom17
Create Date: 2026-10-01

WHAT IT IS. One nullable column, `mod_ecom_transaction.provider_ref`: the processor's transaction
id the order settled under, written by `_mark_paid` in the SAME conditional UPDATE that claims the
row (BACKLOG-0306). NULL for a free order (no processor) and for every order settled before this
revision.

WHY A COLUMN AND NOT ONLY THE AUDIT TRAIL. A second, different charge for one order (two tabs,
two hosted forms, both paid) must be told apart from the same charge reported twice (a webhook
and a confirm). The settling request writes its `payment.settled` audit row AFTER its commit, so
a request that has just lost the claim can look for that row before it exists and mistake the
normal case for a duplicate. Written by the claim itself, the column is visible the moment the
loser can see `paid`. The audit trail remains the fallback for orders older than this column.

NO DATA STEP (ADR-0109). `upgrade()` adds a column and changes no rows; older rows read NULL,
which is honest — the audit trail's `provider_ref` still answers for them.

Reversibility (DOD-1): downgrade drops the column; duplicate detection falls back to the audit
trail alone.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261001_ecom18"
down_revision = "20260924_ecom17"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_transaction", sa.Column("provider_ref", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("mod_ecom_transaction", "provider_ref")
