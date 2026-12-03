"""Ecom module — create sellable_ext + seed the storefront pillar (M2b, ADR-0058, ADR-0038).

Revision ID: 20260730_ecom01
Revises: (none — this is the Ecom BRANCH ROOT; see ADR-0038)
Create Date: 2026-07-30

MODULE-OWNED migration (ADR-0029 §2, ADR-0038). Lives in the module
(`modules/ecom/backend/migrations/`) and is copied into an instance's
`migrations/versions/` by the scaffold ONLY on `--module ecom`.

ADR-0038 — this is the ROOT of the module's OWN Alembic branch
(`down_revision = None`, `branch_labels = ("ecom",)`). It does NOT chain onto the core
head; it declares via `depends_on` the specific core revisions its schema references,
so a later core seed migration no longer invalidates it (no rebase treadmill). The
instance boots with `alembic upgrade heads`, resolving the core branch, the email
branch and the ecom branch together.

NOTE ON THE MODULE SET: `ecom` hard-requires `email` (module.json `requires.modules`,
ADR-0054), so an instance carrying this branch ALWAYS carries the email branch too —
three heads, no sibling collision. The dependency is enforced at SCAFFOLD time, which
is why nothing here needs to assert it.

`depends_on` names the two core revisions this migration actually needs:
  - `20260505_0001` (create_pages) — `sellable_ext.page_id` FKs `pages.id`;
  - `20260702_0022` (page_module_mode) — the pillar mount INSERT sets `page_mode` +
    `module_key`, columns that revision adds to `pages` (it transitively pulls in the
    core pages/status chain that precedes it).

Sellables gather under ONE storefront pillar: the pillar is a core `page` mounted in
module mode (slug 'shop'), and each sellable is a core CHILD page of it carrying a
`sellable_ext` row. This migration seeds the pillar (idempotent, WHERE NOT EXISTS —
never clobbers a client's own 'shop' page); it counts as one of the five pillars
(MAX_PILLARS), like Providers'/Blog's pillar.

Because `/shop` is an ORDINARY pillar, its children render through core's pillar card
grid and pick up core's resolved cover images with zero module code (ADR-0058
Consequences) — the reason this migration is nearly the whole storefront.

FACET-CONDITIONAL NOT NULLs (inventory for physical, bookable for service) are
enforced in the Pydantic layer (schemas.py) — the DB cannot express them (ADR-0058
§3). The CHECKs here are the value-domain backstop (kind ∈ {...}, price_cents ≥ 0,
currency length 3, the bookable domain); they do not round-trip to the SQLite test
path, so they live in the migration only (same split as core `pages`).

The kind CHECK admits exactly the two LIVE facets. 'event' is added by M2e when its
columns exist, and 'digital_good' is reserved-not-built (ADR-0058 §6) — admitting a
kind before its fields exist is how a row comes to mean something no code can render.

Reversibility (DOD-1): downgrade removes the pillar then drops the table. A full clean
uninstall is `alembic downgrade ecom@base`, which unwinds exactly this branch —
touching neither core nor any other module; former sellable pages revert to plain core
pages (ADR-0040 §A3).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260730_ecom01"
down_revision = None
branch_labels = ("ecom",)
depends_on = ("20260505_0001", "20260702_0022")


def upgrade() -> None:
    op.create_table(
        "sellable_ext",
        # page_id is BOTH PK and FK → pages.id, 1:1. CASCADE: the extension cannot
        # outlive its page.
        sa.Column(
            "page_id",
            UUID(as_uuid=True),
            sa.ForeignKey("pages.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("sellable_kind", sa.String(), nullable=False),
        # common spine (every facet)
        sa.Column("brand", sa.String(), nullable=True),
        sa.Column("price_cents", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(), nullable=False, server_default="USD"),
        # service facet only (nullable at DB; kind-required in Pydantic)
        sa.Column("bookable", sa.String(), nullable=True),
        # physical_good facet only (nullable at DB; kind-required in Pydantic)
        sa.Column("inventory_units", sa.Integer(), nullable=True),
        sa.Column("shipping_flat_cents", sa.Integer(), nullable=True),
        sa.Column("sku", sa.String(), nullable=True),
        sa.Column("gtin", sa.String(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        # Value-domain backstops (Orly's invariants-in-the-DB). 'event' arrives with
        # M2e; 'digital_good' is reserved and deliberately NOT admitted (ADR-0058 §6).
        sa.CheckConstraint(
            "sellable_kind IN ('service', 'physical_good')",
            name="sellable_ext_kind_check",
        ),
        sa.CheckConstraint("price_cents >= 0", name="sellable_ext_price_nonneg_check"),
        sa.CheckConstraint(
            "char_length(currency) = 3", name="sellable_ext_currency_len_check"
        ),
        sa.CheckConstraint(
            "inventory_units IS NULL OR inventory_units >= 0",
            name="sellable_ext_inventory_nonneg_check",
        ),
        sa.CheckConstraint(
            "shipping_flat_cents IS NULL OR shipping_flat_cents >= 0",
            name="sellable_ext_shipping_nonneg_check",
        ),
        sa.CheckConstraint(
            "bookable IS NULL OR bookable IN ('offered', 'paused')",
            name="sellable_ext_bookable_check",
        ),
    )

    # Mount the storefront pillar. A core page in module mode; slug matches
    # module.json mount.page_key. page_mode 'module' + a non-null module_key satisfy
    # the 0022 null-coupling CHECK. Idempotent: WHERE NOT EXISTS refuses to clobber a
    # client's own 'shop' page. Counts as one pillar (MAX_PILLARS). All other columns
    # take their server_defaults (inert for a module-mode page).
    op.execute(
        sa.text(
            "INSERT INTO pages (slug, title, page_mode, module_key, status) "
            "SELECT 'shop', 'Shop', 'module', 'ecom', 'published' "
            "WHERE NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'shop')"
        )
    )


def downgrade() -> None:
    # Remove the mounted pillar first (keyed on module_key, the stable id — a client
    # may have renamed the slug). Part of the clean-uninstall contract.
    op.execute(sa.text("DELETE FROM pages WHERE page_mode = 'module' AND module_key = 'ecom'"))
    op.drop_table("sellable_ext")
