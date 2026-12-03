"""Providers module — create mod_providers_* tables, seed regions, mount the page (MOD-01, ADR-0029).

Revision ID: 20260702_0023
Revises: (none — this is the Providers BRANCH ROOT; see ADR-0038)
Create Date: 2026-07-02

MODULE-OWNED migration (ADR-0029 §2, ADR-0038). This file lives in the module
(`modules/providers/backend/migrations/`) and is copied into an instance's
`migrations/versions/` by the scaffold ONLY on `--module providers`.

ADR-0038: this migration is the ROOT of the module's OWN Alembic branch
(`down_revision = None`, `branch_labels = ("providers",)`). It does NOT chain onto the
core head — instead it declares the specific core revisions its schema references via
`depends_on`, so a core migration that creates nothing Providers uses (every core seed
migration) no longer invalidates it. This retires the old rebase treadmill
(down_revision was formerly rebased 0022 → 0024 → 0027 → 0028 → 0030 as the core head
moved). The instance boots with `alembic upgrade heads`, which resolves the core branch
and the providers branch together.

`depends_on` names the two core revisions this migration actually needs:
  - `20260601_0002` (media) — `mod_providers_provider.logo_media_id` FKs to `media.id`;
  - `20260702_0022` (page_module_mode) — the mount INSERT below sets `page_mode` +
    `module_key`, columns that revision adds to `pages` (it transitively pulls in the
    core `pages`/status chain that precedes it).

Creates the two-join directory model (all `mod_providers_`-prefixed — namespace
isolation, so uninstall can drop the set mechanically) and seeds the `region`
vocab with the 50 US states + DC. Regions are read-only in D1 (no CRUD).

Reversibility (DOD-1): downgrade drops the five tables in FK-safe order (joins
first). A full clean uninstall (D2) is `alembic downgrade providers@base`, which
unwinds exactly this branch — touching neither core nor any other module.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260702_0023"
down_revision = None
branch_labels = ("providers",)
depends_on = ("20260601_0002", "20260702_0022")

# 50 states + DC — (code, name). Seeded once; read-only vocab in D1.
_REGIONS: tuple[tuple[str, str], ...] = (
    ("AL", "Alabama"), ("AK", "Alaska"), ("AZ", "Arizona"), ("AR", "Arkansas"),
    ("CA", "California"), ("CO", "Colorado"), ("CT", "Connecticut"), ("DE", "Delaware"),
    ("DC", "District of Columbia"), ("FL", "Florida"), ("GA", "Georgia"), ("HI", "Hawaii"),
    ("ID", "Idaho"), ("IL", "Illinois"), ("IN", "Indiana"), ("IA", "Iowa"),
    ("KS", "Kansas"), ("KY", "Kentucky"), ("LA", "Louisiana"), ("ME", "Maine"),
    ("MD", "Maryland"), ("MA", "Massachusetts"), ("MI", "Michigan"), ("MN", "Minnesota"),
    ("MS", "Mississippi"), ("MO", "Missouri"), ("MT", "Montana"), ("NE", "Nebraska"),
    ("NV", "Nevada"), ("NH", "New Hampshire"), ("NJ", "New Jersey"), ("NM", "New Mexico"),
    ("NY", "New York"), ("NC", "North Carolina"), ("ND", "North Dakota"), ("OH", "Ohio"),
    ("OK", "Oklahoma"), ("OR", "Oregon"), ("PA", "Pennsylvania"), ("RI", "Rhode Island"),
    ("SC", "South Carolina"), ("SD", "South Dakota"), ("TN", "Tennessee"), ("TX", "Texas"),
    ("UT", "Utah"), ("VT", "Vermont"), ("VA", "Virginia"), ("WA", "Washington"),
    ("WV", "West Virginia"), ("WI", "Wisconsin"), ("WY", "Wyoming"),
)


def upgrade() -> None:
    op.create_table(
        "mod_providers_region",
        sa.Column(
            "id", UUID(as_uuid=True), primary_key=True,
            server_default=sa.text("gen_random_uuid()"), nullable=False,
        ),
        sa.Column("code", sa.String(), nullable=False, unique=True),
        sa.Column("name", sa.String(), nullable=False),
    )
    op.create_index("mod_providers_region_code_idx", "mod_providers_region", ["code"])

    op.create_table(
        "mod_providers_service",
        sa.Column(
            "id", UUID(as_uuid=True), primary_key=True,
            server_default=sa.text("gen_random_uuid()"), nullable=False,
        ),
        sa.Column("slug", sa.String(), nullable=False, unique=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    op.create_index("mod_providers_service_slug_idx", "mod_providers_service", ["slug"])

    op.create_table(
        "mod_providers_provider",
        sa.Column(
            "id", UUID(as_uuid=True), primary_key=True,
            server_default=sa.text("gen_random_uuid()"), nullable=False,
        ),
        sa.Column("slug", sa.String(), nullable=False, unique=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("contact_email", sa.String(), nullable=True),
        sa.Column("contact_phone", sa.String(), nullable=True),
        sa.Column("contact_website", sa.String(), nullable=True),
        # Logo FK into core media (ADR-0009). SET NULL: a deleted media row leaves
        # the provider intact, just logo-less.
        sa.Column(
            "logo_media_id",
            UUID(as_uuid=True),
            sa.ForeignKey("media.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False,
                  server_default=sa.text("now()")),
    )
    op.create_index("mod_providers_provider_slug_idx", "mod_providers_provider", ["slug"])

    # Joins — composite PK, both FKs CASCADE.
    op.create_table(
        "mod_providers_provider_region",
        sa.Column(
            "provider_id", UUID(as_uuid=True),
            sa.ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "region_id", UUID(as_uuid=True),
            sa.ForeignKey("mod_providers_region.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_table(
        "mod_providers_provider_service",
        sa.Column(
            "provider_id", UUID(as_uuid=True),
            sa.ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "service_id", UUID(as_uuid=True),
            sa.ForeignKey("mod_providers_service.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )

    # Seed regions (50 states + DC). Bulk insert; ids come from the server_default.
    region_table = sa.table(
        "mod_providers_region",
        sa.column("code", sa.String),
        sa.column("name", sa.String),
    )
    op.bulk_insert(
        region_table,
        [{"code": code, "name": name} for code, name in _REGIONS],
    )

    # Mount the module: create its page at install time (ADR-0029). Installing a
    # module is a SPINUP decision (there is no runtime install/uninstall UI yet),
    # so the page that mounts it is created here, not authored later — a --module
    # providers instance ships a live, published `/providers` pillar. slug matches
    # module.json's mount.page_key. All other columns take their server_defaults
    # (html/js/scss='', content_mode='blocks' since 0015, blocks='[]', layout='child',
    # sort_order=0); a module page short-circuits rendering, so those are inert.
    # page_mode='module' + a non-null module_key satisfy the 0022 null-coupling
    # CHECK. WHERE NOT EXISTS keeps it idempotent and refuses to clobber a client's
    # own 'providers' page. It counts as one of the five pillars (John, 2026-07-04).
    op.execute(
        sa.text(
            "INSERT INTO pages (slug, title, page_mode, module_key, status) "
            "SELECT 'providers', 'Providers', 'module', 'providers', 'published' "
            "WHERE NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'providers')"
        )
    )


def downgrade() -> None:
    # Remove the mounted module page first (keyed on module_key, the stable id — a
    # client may have renamed the slug). Part of the clean-uninstall contract (D2).
    op.execute(
        sa.text("DELETE FROM pages WHERE page_mode = 'module' AND module_key = 'providers'")
    )
    # FK-safe order: joins first, then the entities they reference.
    op.drop_table("mod_providers_provider_service")
    op.drop_table("mod_providers_provider_region")
    op.drop_index("mod_providers_provider_slug_idx", table_name="mod_providers_provider")
    op.drop_table("mod_providers_provider")
    op.drop_index("mod_providers_service_slug_idx", table_name="mod_providers_service")
    op.drop_table("mod_providers_service")
    op.drop_index("mod_providers_region_code_idx", table_name="mod_providers_region")
    op.drop_table("mod_providers_region")
