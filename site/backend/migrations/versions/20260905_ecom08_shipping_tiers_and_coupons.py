"""Ecom module — per-order tiered shipping, coupons, and the order fields that record both.

Revision ID: 20260905_ecom08
Revises: 20260806_ecom07
Create Date: 2026-09-05

John's rulings, 2026-09-05 (ADR-0091), from the rockstarblends migration — the first Tailor
shop that has to charge what a real small merchant charges:

  1. SHIPPING IS FLAT PER ORDER, TIERED BY ITEM COUNT. One fee for 1–2 items, another for
     3–6, another for 7+. Those are Rockstar's tiers; the table is any merchant's to shape.
     This REPLACES the per-item `sellable_ext.shipping_flat_cents` (2026-07-30's first cut):
     two models for one number is how a checkout comes to disagree with itself (PQ-4), so the
     column is DROPPED, not kept as an override.

  2. COUPONS: flat $ off, % off, free shipping, and either discount combined with free
     shipping. One row, two independent effects — `kind`/`value` for the subtotal,
     `free_shipping` for the shipping line.

  3. THE ORDER RECORDS WHAT WAS APPLIED. `discount_cents`, `coupon_code`, `shipping_waived`
     and `shipping_breakdown` freeze the effect at the sale, for the same reason ecom06 froze
     `tax_breakdown`: the rows they came from are editable, and a stored order must never
     restate what it charged when a merchant edits a tier or expires a code.

WHAT THE DATA MIGRATION DOES WITH EXISTING PER-ITEM SHIPPING, AND WHY IT DOES NOT INVENT
A NUMBER. An instance where NO sellable ever carried a per-item amount shipped free; it is
seeded one open-ended tier at 0 cents so it keeps shipping free — nothing changes for it. An
instance where SOME sellable carried an amount charged per item, and there is no honest
per-order number that equals "600 cents per t-shirt, 900 per coupe". That shop is seeded
NOTHING: its checkout refuses physical goods with `SHIPPING_NOT_CONFIGURED` until the
merchant sets tiers in the Commerce tab, the same refusal it already makes for a missing
customer list. A guessed tier would charge real buyers a number nobody chose (PQ-5). The
per-item amounts that existed are printed by the upgrade so the operator can read them
while entering the tiers.

`shipping_flat_cents_at_sale` on the transaction LINE is left exactly as it is: it is the
history of orders sold under the old rule, and history is not rewritten.

Reversibility (DOD-1): downgrade drops the two tables and the four transaction columns and
re-adds `shipping_flat_cents` as NULL on every row — the old column's values are gone (they
were printed, not stored), which is the one-way part of this change and is named here.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260905_ecom08"
down_revision = "20260806_ecom07"
branch_labels = None
depends_on = None

# 100% in basis points. A percent coupon above this would pay the buyer.
_MAX_PERCENT_BP = 10_000


def upgrade() -> None:
    # ── The shipping table ────────────────────────────────────────────────────────────
    op.create_table(
        "mod_ecom_shipping_tier",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        # Inclusive bounds on the count of PHYSICAL items in the order. NULL max = open-ended.
        sa.Column("min_items", sa.Integer(), nullable=False),
        sa.Column("max_items", sa.Integer(), nullable=True),
        sa.Column("cents", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        # One tier per starting count. Contiguity and the single open-ended tier are
        # enforced by `shipping.validate_tiers` — the DB cannot say "these rows tile ℕ".
        sa.UniqueConstraint("tenant_id", "min_items", name="mod_ecom_shipping_tier_start_key"),
        sa.CheckConstraint("min_items >= 1", name="mod_ecom_shipping_tier_min_check"),
        sa.CheckConstraint(
            "max_items IS NULL OR max_items >= min_items", name="mod_ecom_shipping_tier_range_check"
        ),
        sa.CheckConstraint("cents >= 0", name="mod_ecom_shipping_tier_cents_check"),
    )
    op.create_index("ix_mod_ecom_shipping_tier_tenant_id", "mod_ecom_shipping_tier", ["tenant_id"])

    # ── Coupons ───────────────────────────────────────────────────────────────────────
    op.create_table(
        "mod_ecom_coupon",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("tenant_id", sa.String(), nullable=False),
        # Stored upper-cased; matched by normalising the buyer's input the same way, so
        # this unique constraint IS the case-insensitive one.
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("kind", sa.String(), nullable=False),
        # Cents for `amount`; basis points for `percent` (1000 = 10.00%); ignored for `none`.
        sa.Column("value", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("free_shipping", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("active_from", sa.DateTime(timezone=True), nullable=True),
        sa.Column("active_to", sa.DateTime(timezone=True), nullable=True),
        sa.Column("max_uses", sa.Integer(), nullable=True),
        # Settled payments only — incremented in `_mark_paid`, never at checkout creation.
        sa.Column("uses", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.UniqueConstraint("tenant_id", "code", name="mod_ecom_coupon_code_key"),
        sa.CheckConstraint("code = upper(code) AND code <> ''", name="mod_ecom_coupon_code_check"),
        sa.CheckConstraint(
            "kind IN ('amount', 'percent', 'none')", name="mod_ecom_coupon_kind_check"
        ),
        sa.CheckConstraint("value >= 0", name="mod_ecom_coupon_value_check"),
        sa.CheckConstraint(
            f"kind <> 'percent' OR value <= {_MAX_PERCENT_BP}",
            name="mod_ecom_coupon_percent_check",
        ),
        sa.CheckConstraint("max_uses IS NULL OR max_uses >= 1", name="mod_ecom_coupon_max_check"),
        sa.CheckConstraint("uses >= 0", name="mod_ecom_coupon_uses_check"),
    )
    op.create_index("ix_mod_ecom_coupon_tenant_id", "mod_ecom_coupon", ["tenant_id"])

    # ── What each order was actually charged, and why ─────────────────────────────────
    #
    # NOT NULL with honest defaults so every existing order reads truthfully: no discount was
    # taken, no code was used, shipping was not waived. A nullable `discount_cents` would leave
    # "no discount" indistinguishable from "we do not know", and the first is true.
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("discount_cents", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("mod_ecom_transaction", sa.Column("coupon_code", sa.String(), nullable=True))
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("shipping_waived", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # NULL when nothing shipped — never `{}`, which would claim a tier was consulted.
    op.add_column(
        "mod_ecom_transaction",
        sa.Column("shipping_breakdown", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.create_check_constraint(
        "mod_ecom_transaction_discount_cents_check", "mod_ecom_transaction", "discount_cents >= 0"
    )

    # ── Retire per-item shipping — after reading what it held ─────────────────────────
    conn = op.get_bind()
    per_item = conn.execute(
        sa.text(
            "SELECT p.slug, s.shipping_flat_cents FROM sellable_ext s "
            "JOIN pages p ON p.id = s.page_id "
            "WHERE s.shipping_flat_cents IS NOT NULL AND s.shipping_flat_cents > 0"
        )
    ).fetchall()
    tenants = [
        r[0]
        for r in conn.execute(
            sa.text("SELECT DISTINCT tenant_id FROM mod_ecom_transaction")
        ).fetchall()
    ] or ["default"]
    if per_item:
        # Printed, not stored: the operator reads these while entering tiers. Nothing is
        # seeded, so the checkout refuses physical goods until they do (see module docstring).
        for slug, cents in per_item:
            print(
                f"ecom08: per-item shipping retired — {slug}: {cents} cents/item; set tiers in Commerce"
            )
    else:
        # This shop shipped free. Keep it that way: one open-ended tier at 0.
        for tenant in tenants:
            conn.execute(
                sa.text(
                    "INSERT INTO mod_ecom_shipping_tier "
                    "(id, tenant_id, min_items, max_items, cents) "
                    "VALUES (gen_random_uuid(), :tenant, 1, NULL, 0)"
                ),
                {"tenant": tenant},
            )
    op.drop_constraint("sellable_ext_shipping_nonneg_check", "sellable_ext", type_="check")
    op.drop_column("sellable_ext", "shipping_flat_cents")


def downgrade() -> None:
    # The old per-item values were printed by upgrade, not stored; they do not come back.
    op.add_column("sellable_ext", sa.Column("shipping_flat_cents", sa.Integer(), nullable=True))
    op.create_check_constraint(
        "sellable_ext_shipping_nonneg_check",
        "sellable_ext",
        "shipping_flat_cents IS NULL OR shipping_flat_cents >= 0",
    )
    op.drop_constraint(
        "mod_ecom_transaction_discount_cents_check", "mod_ecom_transaction", type_="check"
    )
    op.drop_column("mod_ecom_transaction", "shipping_breakdown")
    op.drop_column("mod_ecom_transaction", "shipping_waived")
    op.drop_column("mod_ecom_transaction", "coupon_code")
    op.drop_column("mod_ecom_transaction", "discount_cents")
    op.drop_index("ix_mod_ecom_coupon_tenant_id", table_name="mod_ecom_coupon")
    op.drop_table("mod_ecom_coupon")
    op.drop_index("ix_mod_ecom_shipping_tier_tenant_id", table_name="mod_ecom_shipping_tier")
    op.drop_table("mod_ecom_shipping_tier")
