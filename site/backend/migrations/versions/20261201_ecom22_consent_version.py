"""Ecom module — the consent version a buyer was shown at checkout (2026-12-01).

Revision ID: 20261201_ecom22
Revises: 20261201_ecom21
Create Date: 2026-12-01

WHAT IT IS. One column:

    mod_ecom_transaction.consent_version     VARCHAR(40) NULL   e.g. "checkout-v2"

The checkout consent is versioned (routes/_common.py CHECKOUT_CONSENT_TEXTS): the general words,
and the sandbox list's own. The page renders one; checkout records which, and the capture at
settle writes that version's words onto the consent row. NULL means the buyer's page showed no
consent words (an order placed before this column, or from a page loaded before the deploy), so
the capture records no consent and adds the buyer to no list (esp_capture.py, Nathan 2026-12-01).

THE DOWNGRADE drops the column; consent rows already written keep their verbatim text and
version, so no record of what a buyer agreed to is lost.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261201_ecom22"
# Renumbered at the rebase onto develop 726a626e: v1.1.8 shipped its own 20261201_ecom21 (the
# recognition link, 0528), so this lane's consent column follows it rather than sharing its id.
down_revision = "20261201_ecom21"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_ecom_transaction", sa.Column("consent_version", sa.String(length=40), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("mod_ecom_transaction", "consent_version")
