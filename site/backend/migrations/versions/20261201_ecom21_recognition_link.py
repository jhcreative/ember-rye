"""Ecom module — a transaction names the recognition token it was created under (BACKLOG-0528).

Revision ID: 20261201_ecom21
Revises: 20261005_ecom20
Create Date: 2026-12-01

WHAT IT IS. One column and its index:

    mod_ecom_transaction.recognition_id   UUID NULL   FK mod_ecom_recognition.id ON DELETE SET NULL

The recognition prefill read the newest ship-to whose email matched the token row's, and that email
is whatever the device typed, so a device that typed another buyer's address read that buyer's
name and ship-to back (security audit run 1, L-01, confirmed High). The prefill now reads only rows
carrying the token's id (ADR-0057 §5, amended 2026-12-01).

SET NULL, not CASCADE: a token is a convenience and an order is the books. Deleting a token (a
rotation deletes the old one after carrying its rows) must never delete an order.

NO DATA STEP (ADR-0109), deliberately. Every order written before this revision reads NULL, so a
token issued before it prefills nothing until its device's next consenting checkout. There is no
safe backfill: in the attack, the token row and the victim's order share an email, so any backfill
keyed on the email would re-create the leak this revision closes.

On Postgres a nullable column with no default is a catalogue change. The index build takes a SHARE
lock on mod_ecom_transaction (writes wait, reads do not) for as long as it takes to index a small
shop's order table.

THE DOWNGRADE drops the column and its index. It loses only the links, never an order; the old
code would then read by email again, which is the fault, so a rollback past this revision is a
rollback to a known High.

ROLLING BACK TO v1.1.7 IMAGES NEEDS THIS DOWNGRADE FIRST (Cesar's R1, 2026-12-01). v1.1.7's code
ignores the column, but its migrate step does not know this revision: repointing a box that ran it
to the v1.1.7 images stops at `alembic upgrade heads` ("Can't locate revision identified by
'20261201_ecom21'") and the backend never starts. So, still on the v1.1.8 image, run
`docker compose run --rm --entrypoint alembic migrate downgrade ecom@-1`, which drops only the
column and its index (the core branch is untouched), then repoint.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20261201_ecom21"
down_revision = "20261005_ecom20"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_ecom_transaction",
        sa.Column(
            "recognition_id",
            UUID(as_uuid=True),
            sa.ForeignKey("mod_ecom_recognition.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index(
        "ix_mod_ecom_transaction_recognition_id", "mod_ecom_transaction", ["recognition_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_mod_ecom_transaction_recognition_id", table_name="mod_ecom_transaction")
    op.drop_column("mod_ecom_transaction", "recognition_id")
