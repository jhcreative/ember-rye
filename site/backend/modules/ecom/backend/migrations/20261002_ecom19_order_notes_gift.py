"""Ecom module — the order's SKU, the buyer's note and the gift card (v1.0.2: BACKLOG-0323/0324/0325).

Revision ID: 20261002_ecom19
Revises: 20261001_ecom18
Create Date: 2026-10-02

WHAT IT IS. Five columns, one migration for all three stories, so no story churns the schema:

    mod_ecom_transaction_line.sku        VARCHAR NULL        the SKU as sold (0323)
    mod_ecom_transaction.buyer_note      VARCHAR(500) NULL   the buyer's note to the shop (0324)
    mod_ecom_transaction.is_gift         BOOLEAN NOT NULL DEFAULT false   (0325)
    mod_ecom_transaction.gift_message    VARCHAR(200) NULL   the handwritten card's text (0325)
    mod_ecom_config.gift_enabled         BOOLEAN NOT NULL DEFAULT false   the shop offers it (0325)

The lengths are the Pydantic caps restated where a writer that skipped the contract still meets
them. On Postgres >= 11 a column added with a constant default is a catalogue change, so the two
booleans do not rewrite either table.

NO DATA STEP (ADR-0109). Lines sold before this revision have no SKU, which is honest; nothing
is backfilled. Every existing order reads `is_gift = false` and every shop `gift_enabled = false`.

THE DOWNGRADE IS LOSSY. It drops the five columns, and with them every note, gift flag, card
message and SKU written after the upgrade. On a box with real orders the rollback is the
pre-deploy backup restore (ADR-0072 / ADR-0109), not `alembic downgrade`; the downgrade exists so
the chain test (up -> down base -> up) proves reversibility and a shop that never took an order
can step back cleanly.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261002_ecom19"
down_revision = "20261001_ecom18"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_ecom_transaction_line", sa.Column("sku", sa.String(), nullable=True))
    op.add_column(
        "mod_ecom_transaction", sa.Column("buyer_note", sa.String(length=500), nullable=True)
    )
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("is_gift", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "mod_ecom_transaction", sa.Column("gift_message", sa.String(length=200), nullable=True)
    )
    op.add_column(
        "mod_ecom_config",
        sa.Column("gift_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("mod_ecom_config", "gift_enabled")
    op.drop_column("mod_ecom_transaction", "gift_message")
    op.drop_column("mod_ecom_transaction", "is_gift")
    op.drop_column("mod_ecom_transaction", "buyer_note")
    op.drop_column("mod_ecom_transaction_line", "sku")
