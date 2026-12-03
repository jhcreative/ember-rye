"""ADR-0029 — page-mode discriminator: `pages.page_mode` + `pages.module_key`.

Revision ID: 20260702_0022
Revises: 20260701_0021
Create Date: 2026-07-02

Adds the fourth, orthogonal page discriminator (ADR-0029), CORE — it ships in
EVERY instance regardless of which modules are installed. A module's own tables
live in a SEPARATE, module-owned migration (e.g. the Providers module's
20260702_0023) that is copied into `versions/` ONLY when that module is vendored
in at scaffold. This core migration is the stable rev those module migrations
chain onto (their `down_revision` points here), so a non-module instance's head
is 0022 and a Providers instance's head is 0023 — deterministic, no stitching.

Two columns + two CHECKs:

  1. `page_mode` — TEXT NOT NULL, server_default 'navigation', CHECK ∈
     ('navigation','module'). Because the column is added NOT NULL with a
     server_default, Postgres backfills every existing row to 'navigation' —
     no page changes behaviour on upgrade (a 'navigation' page renders exactly
     as it did before this migration existed).
  2. `module_key` — TEXT NULL (names the mounted module for 'module' pages).
  3. `pages_page_mode_valid` — CHECK page_mode ∈ ('navigation','module').
  4. `pages_module_key_coupling` — CHECK the null-coupling invariant:
     a 'module' page MUST have a module_key; a 'navigation' page MUST NOT.
     This is the DB-layer backstop for the Pydantic model-validator
     (PageBase._page_mode_module_key_coupling) — Orly's invariants-in-the-DB
     standard, defense in depth. The DB cannot know WHICH modules are installed,
     so it enforces only the null-coupling; the router enforces "module_key names
     an installed module."

Both CHECKs are Postgres-only (they do not round-trip to the SQLite test path,
which uses Base.metadata.create_all) — same pattern as pages.status /
pages.layout / pages.content_mode. The test path exercises the coupling through
the Pydantic validator + router, not the DB CHECK.

Reversibility (DOD-1): downgrade drops the two CHECKs then the two columns. No
data loss of core page content (page_mode/module_key are the only columns
removed); any 'module'-mode pages become undefined on downgrade, acceptable
since a pre-0022 schema has no concept of module mounting.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260702_0022"
down_revision = "20260701_0021"
branch_labels = None
depends_on = None

_MODE_CHECK = "pages_page_mode_valid"
_COUPLING_CHECK = "pages_module_key_coupling"


def upgrade() -> None:
    op.add_column(
        "pages",
        sa.Column(
            "page_mode",
            sa.String(),
            nullable=False,
            server_default=sa.text("'navigation'"),
        ),
    )
    op.add_column(
        "pages",
        sa.Column("module_key", sa.String(), nullable=True),
    )
    op.create_check_constraint(
        _MODE_CHECK,
        "pages",
        "page_mode IN ('navigation', 'module')",
    )
    # The null-coupling invariant, both directions in one CHECK:
    #   module  → module_key IS NOT NULL
    #   navigation → module_key IS NULL
    op.create_check_constraint(
        _COUPLING_CHECK,
        "pages",
        "(page_mode = 'module' AND module_key IS NOT NULL) "
        "OR (page_mode = 'navigation' AND module_key IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(_COUPLING_CHECK, "pages", type_="check")
    op.drop_constraint(_MODE_CHECK, "pages", type_="check")
    op.drop_column("pages", "module_key")
    op.drop_column("pages", "page_mode")
