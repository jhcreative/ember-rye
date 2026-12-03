"""Ecom module — orders: the states past `paid`, and what the merchant and buyer were told.

Revision ID: 20260906_ecom09
Revises: 20260905_ecom08
Create Date: 2026-09-05

ADR-0057 §3 ended the transaction's life at `paid`, and ECOM-FRESH-M3b/M5 built exactly
that far: money moves, stock leaves the shelf, an audit row is written — and then nothing.
No screen lists what was bought, nothing says it was posted, nothing tells the buyer. A
shop a merchant cannot run is not a shop (ADR-0090; story M8).

Two states are added, both reachable only from a settled payment (ADR-0091 §1):

    paid → fulfilled      the parcel went out; `fulfilled_at` + a free-text `tracking_note`
    paid → refunded       the money went back
    fulfilled → refunded  …even after it shipped

The refund itself is executed in the Authorize.net merchant portal for v1 and RECORDED
here — the state says what the books need to know, and a Tailor-initiated refund through
the gateway is a later story, not this one.

THE RECEIPT IS RECORDED, NOT ASSUMED. `receipt_sent_at` is the instant the transactional
sender accepted the buyer's receipt; `receipt_error` is the sender's refusal when it
refused. Both NULL means no attempt has been made (an order paid before ecom09, or a shop
with no sender configured). An order that is `paid` with a `receipt_error` is a real state
a merchant must be able to see — the payment is durable, the message is not, and hiding
the difference is the fake status PQ-5 forbids.

Reversibility (DOD-1): downgrade drops the six columns and narrows the state CHECK back.
A row in `fulfilled` or `refunded` would violate the narrowed CHECK, so downgrade first
folds those rows back to `paid` — the money side of the record is unchanged by that; what
is lost is the fulfilment/refund history, which is named here as the one-way part.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260906_ecom09"
down_revision = "20260905_ecom08"
branch_labels = None
depends_on = None

_STATES_BEFORE = ("pending_payment", "paid", "payment_failed", "expired", "cancelled")
_STATES_AFTER = _STATES_BEFORE + ("fulfilled", "refunded")


def _state_check(states: tuple[str, ...]) -> str:
    return "state IN ('" + "', '".join(states) + "')"


def upgrade() -> None:
    op.drop_constraint("mod_ecom_transaction_state_check", "mod_ecom_transaction", type_="check")
    op.create_check_constraint(
        "mod_ecom_transaction_state_check", "mod_ecom_transaction", _state_check(_STATES_AFTER)
    )
    for name in ("fulfilled_at", "refunded_at", "receipt_sent_at"):
        op.add_column(
            "mod_ecom_transaction", sa.Column(name, sa.DateTime(timezone=True), nullable=True)
        )
    # Free text, as the merchant types it — a carrier and a number, or "hand-delivered".
    # No carrier integration; the note is the record.
    op.add_column("mod_ecom_transaction", sa.Column("tracking_note", sa.String(), nullable=True))
    op.add_column("mod_ecom_transaction", sa.Column("refund_note", sa.String(), nullable=True))
    op.add_column("mod_ecom_transaction", sa.Column("receipt_error", sa.String(), nullable=True))
    # `list_orders` filters on (tenant, state) and sorts newest-first; `orders.csv` and the
    # to-ship count read the same shape. One composite index serves all three.
    op.create_index(
        "ix_mod_ecom_transaction_tenant_state_created",
        "mod_ecom_transaction",
        ["tenant_id", "state", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_mod_ecom_transaction_tenant_state_created", table_name="mod_ecom_transaction")
    # Fold the two new states back to `paid` before narrowing the CHECK, or the constraint
    # would refuse to be created. The money record is unchanged; the history is what goes.
    op.execute(
        "UPDATE mod_ecom_transaction SET state = 'paid' WHERE state IN ('fulfilled', 'refunded')"
    )
    for name in (
        "receipt_error",
        "refund_note",
        "tracking_note",
        "receipt_sent_at",
        "refunded_at",
        "fulfilled_at",
    ):
        op.drop_column("mod_ecom_transaction", name)
    op.drop_constraint("mod_ecom_transaction_state_check", "mod_ecom_transaction", type_="check")
    op.create_check_constraint(
        "mod_ecom_transaction_state_check", "mod_ecom_transaction", _state_check(_STATES_BEFORE)
    )
