"""Ecom module: the recognition row keeps no address (BACKLOG-0589, 2026-12-03).

Revision ID: 20261203_ecom23
Revises: 20261201_ecom22
Create Date: 2026-12-03

WHAT IT IS. One column dropped:

    mod_ecom_recognition.normalized_email     VARCHAR NOT NULL

The address the device TYPED at checkout, proved by nothing. BACKLOG-0528 (ecom21) bound the
prefill to the token's own orders (`mod_ecom_transaction.recognition_id`) and stopped every read
of this column; it was still written, an address kept for no purpose. Checkout stops writing it
in the same release.

THE DOWNGRADE restores the column NULLABLE and empty. The addresses are gone: the upgrade drops
them on purpose, and nothing reads the column, so an empty column loses no behaviour. NOT NULL
cannot come back without inventing values.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261203_ecom23"
down_revision = "20261201_ecom22"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column("mod_ecom_recognition", "normalized_email")


def downgrade() -> None:
    op.add_column("mod_ecom_recognition", sa.Column("normalized_email", sa.String(), nullable=True))
