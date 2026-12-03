"""Ecom module — the checkout tables: transaction, line, recognition (M3b, ADR-0057).

Revision ID: 20260731_ecom03
Revises: 20260730_ecom02
Create Date: 2026-07-31

Three tables, real columns, real FKs WITHIN the module, and no JSON blob anywhere. That
last one is a decision, not a style: ECOM-FRESH-00 principle 5 says the transaction log is
export- and extension-ready BY DESIGN, so "add a CSV export later" must never mean "migrate
first". Every field a report would want is a column here.

Three shapes worth checking against the ADR before adding to this file:

  1. `mod_ecom_transaction_line.page_id` has NO foreign key to `pages`, deliberately. The
     line is a COPY of what was sold. A merchant deletes a sold-out sellable and the
     transaction must still say what was bought; an FK would either cascade the history
     away or block the deletion.

  2. `expires_at` on the transaction lands HERE, not at M3c. ADR-0055's reservation is
     hold-as-pending-transaction — the pending row IS the hold — so M3c takes an advisory
     lock and reads these rows rather than adding a reservation table.

  3. The shipping columns are nullable because the DB cannot express "required when the
     cart contains a physical good". That conditional requirement is enforced one layer up
     in the Pydantic contract, the same split `sellable_ext`'s facet columns already
     document.

The CHECKs below are the value-domain backstop (state ∈ {...}, money ≥ 0, quantity ≥ 1).
They do not round-trip through the SQLite test path, so they live in the migration only.

Reversibility: downgrade drops all three tables. Dropping them leaves `pages` and
`sellable_ext` untouched — a site that uninstalls ecom loses its transaction LOG, which is
why the runbook's uninstall step exports it first; that is a documented operational step,
not something a migration can decide for an owner.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260731_ecom03"
down_revision = "20260730_ecom02"
branch_labels = None
depends_on = None

# The states the machine admits (ADR-0057 §3). M3b writes only `pending_payment`; the rest
# are named now so M4 adds transitions rather than a migration, and so a typo'd state is a
# constraint violation instead of a row nobody can interpret.
_STATES = ("pending_payment", "paid", "payment_failed", "expired", "cancelled")


def upgrade() -> None:
    op.create_table(
        "mod_ecom_transaction",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("contact_ref", sa.String(), nullable=False),
        sa.Column("buyer_email", sa.String(), nullable=False),
        sa.Column("normalized_email", sa.String(), nullable=False),
        sa.Column("currency", sa.String(), nullable=False),
        sa.Column("subtotal_cents", sa.Integer(), nullable=False),
        sa.Column("shipping_cents", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("amount_cents", sa.Integer(), nullable=False),
        sa.Column("state", sa.String(), nullable=False, server_default="pending_payment"),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ship_name", sa.String(), nullable=True),
        sa.Column("ship_line1", sa.String(), nullable=True),
        sa.Column("ship_line2", sa.String(), nullable=True),
        sa.Column("ship_city", sa.String(), nullable=True),
        sa.Column("ship_region", sa.String(), nullable=True),
        sa.Column("ship_postal_code", sa.String(), nullable=True),
        sa.Column("ship_country", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "state IN ('" + "', '".join(_STATES) + "')",
            name="mod_ecom_transaction_state_check",
        ),
        sa.CheckConstraint("subtotal_cents >= 0", name="mod_ecom_transaction_subtotal_nonneg_check"),
        sa.CheckConstraint("shipping_cents >= 0", name="mod_ecom_transaction_shipping_nonneg_check"),
        sa.CheckConstraint("amount_cents >= 0", name="mod_ecom_transaction_amount_nonneg_check"),
        sa.CheckConstraint("length(currency) = 3", name="mod_ecom_transaction_currency_len_check"),
    )
    op.create_index(
        "ix_mod_ecom_transaction_tenant_id", "mod_ecom_transaction", ["tenant_id"]
    )
    # The MERCHANT's own authenticated order lookup reads by email. That surface is not an
    # oracle — the oracle would be an UNauthenticated route that answers a question about a
    # typed address, and no such route exists (AC-M3b.03).
    op.create_index(
        "ix_mod_ecom_transaction_normalized_email",
        "mod_ecom_transaction",
        ["normalized_email"],
    )
    # M3c's hold check reads the PENDING rows for a sellable within their window. Indexing
    # the pair now means that query is not a sequential scan on the day it lands.
    op.create_index(
        "ix_mod_ecom_transaction_state_expires_at",
        "mod_ecom_transaction",
        ["state", "expires_at"],
    )

    op.create_table(
        "mod_ecom_transaction_line",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "transaction_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("mod_ecom_transaction.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("tenant_id", sa.String(), nullable=False),
        # NO ForeignKey — the line is a COPY (see the module docstring).
        sa.Column("page_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("slug", sa.String(), nullable=False),
        sa.Column("sellable_kind", sa.String(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("unit_price_cents", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(), nullable=False),
        sa.Column("shipping_flat_cents_at_sale", sa.Integer(), nullable=True),
        sa.Column("variant_1_key", sa.String(), nullable=True),
        sa.Column("variant_1_value", sa.String(), nullable=True),
        sa.Column("variant_2_key", sa.String(), nullable=True),
        sa.Column("variant_2_value", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("quantity >= 1", name="mod_ecom_transaction_line_qty_check"),
        sa.CheckConstraint(
            "unit_price_cents >= 0", name="mod_ecom_transaction_line_price_nonneg_check"
        ),
        # A key with no value (or a value with no key) is a half-recorded selection — the
        # kind of row that reads as data and means nothing. Both or neither.
        sa.CheckConstraint(
            "(variant_1_key IS NULL) = (variant_1_value IS NULL)",
            name="mod_ecom_transaction_line_variant1_pair_check",
        ),
        sa.CheckConstraint(
            "(variant_2_key IS NULL) = (variant_2_value IS NULL)",
            name="mod_ecom_transaction_line_variant2_pair_check",
        ),
        # A second option set without a first is an ordering bug, not a valid row.
        sa.CheckConstraint(
            "variant_2_key IS NULL OR variant_1_key IS NOT NULL",
            name="mod_ecom_transaction_line_variant_order_check",
        ),
    )
    op.create_index(
        "ix_mod_ecom_transaction_line_transaction_id",
        "mod_ecom_transaction_line",
        ["transaction_id"],
    )
    op.create_index(
        "ix_mod_ecom_transaction_line_tenant_id", "mod_ecom_transaction_line", ["tenant_id"]
    )

    op.create_table(
        "mod_ecom_recognition",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        # UNIQUE: the token is the lookup key, and a duplicate would mean two buyers share
        # one device identity — the one collision this table must make impossible.
        sa.Column("token_hash", sa.String(), nullable=False, unique=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        sa.Column("normalized_email", sa.String(), nullable=False),
        sa.Column("greeting_name", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_mod_ecom_recognition_token_hash", "mod_ecom_recognition", ["token_hash"]
    )
    op.create_index("ix_mod_ecom_recognition_tenant_id", "mod_ecom_recognition", ["tenant_id"])


def downgrade() -> None:
    op.drop_index("ix_mod_ecom_recognition_tenant_id", table_name="mod_ecom_recognition")
    op.drop_index("ix_mod_ecom_recognition_token_hash", table_name="mod_ecom_recognition")
    op.drop_table("mod_ecom_recognition")

    op.drop_index(
        "ix_mod_ecom_transaction_line_tenant_id", table_name="mod_ecom_transaction_line"
    )
    op.drop_index(
        "ix_mod_ecom_transaction_line_transaction_id", table_name="mod_ecom_transaction_line"
    )
    op.drop_table("mod_ecom_transaction_line")

    op.drop_index(
        "ix_mod_ecom_transaction_state_expires_at", table_name="mod_ecom_transaction"
    )
    op.drop_index(
        "ix_mod_ecom_transaction_normalized_email", table_name="mod_ecom_transaction"
    )
    op.drop_index("ix_mod_ecom_transaction_tenant_id", table_name="mod_ecom_transaction")
    op.drop_table("mod_ecom_transaction")
