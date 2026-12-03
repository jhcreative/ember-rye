"""EDITOR-2P / Phase-1 — add `pages.layout` and `pages.search_phrase`.

Revision ID: 20260618_0013
Revises: 20260616_0012
Create Date: 2026-06-18

Adds the editor second-pass page-level primitives:

  - `layout` text NOT NULL DEFAULT 'child' — the page's *template* choice,
    'pillar' or 'child'. This is purely the rendering template the operator
    picks for the page; it is FULLY INDEPENDENT of `parent_id` and the
    one-level hierarchy. There is intentionally NO constraint, trigger, or
    coupling between `layout` and the parent/child structure: a top-level page
    can use the 'child' template and a child page can use the 'pillar'
    template if the operator wants. A CHECK constraint pins the value set at
    the DB layer (Orly's standard: invariants in the database, not only the
    app) — mirroring the `status` CHECK from migration 0006.
  - `search_phrase` text NULL — the page's primary AEO target phrase. Stored
    verbatim; there is no scoring or analysis logic here, just storage.

Backfill (the honest-upgrade step): every existing row is set to 'child'. The
NOT NULL + server_default 'child' makes the column safe for any concurrent
insert, and the explicit UPDATE makes the backfill intent unambiguous (every
pre-existing page defaults to the child template until an operator chooses
otherwise). `search_phrase` is left NULL on existing rows — the migration
cannot invent an AEO phrase, and NULL honestly reads "no target phrase set".

The existing one-level nav trigger (`pages_one_level_trigger`) is untouched —
`layout` deliberately does not participate in it.

Reversibility (DOD-1): downgrade drops both columns and the CHECK. The only
data lost is the per-page template choice and the AEO phrase — both are
re-establishable through the editor; no page content is touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260618_0013"
down_revision = "20260616_0012"
branch_labels = None
depends_on = None

_LAYOUT_CHECK = "pages_layout_valid"


def upgrade() -> None:
    # 1. layout — added with the 'child' default so the column is NOT NULL-safe
    #    for any concurrent insert, then explicitly backfilled to 'child' for
    #    every existing row (the default already covers them; the UPDATE makes
    #    the backfill intent explicit and self-documenting).
    op.add_column(
        "pages",
        sa.Column(
            "layout",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'child'"),
        ),
    )
    op.execute(sa.text("UPDATE pages SET layout = 'child'"))

    # 2. search_phrase — nullable; existing rows have no AEO target phrase.
    op.add_column("pages", sa.Column("search_phrase", sa.Text(), nullable=True))

    # 3. DB-layer backstop on the layout value set (the app also validates).
    #    This CHECK is the ONLY DB-level rule on `layout`; it constrains the
    #    *value*, not its relationship to `parent_id` — there is no coupling
    #    between the template choice and the hierarchy.
    op.create_check_constraint(
        _LAYOUT_CHECK,
        "pages",
        "layout IN ('pillar', 'child')",
    )


def downgrade() -> None:
    op.drop_constraint(_LAYOUT_CHECK, "pages", type_="check")
    op.drop_column("pages", "search_phrase")
    op.drop_column("pages", "layout")
