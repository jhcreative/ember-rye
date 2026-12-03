"""Add `pages.status`, `pages.author`, `pages.last_edited_by`.

Revision ID: 20260603_0006
Revises: 20260601_0005
Create Date: 2026-06-03

Adds the publication-state and authorship primitives to `pages`:

  - `status` text NOT NULL DEFAULT 'draft' — publication state, 'draft' or
    'published'. New pages are created 'draft' and are invisible to the public
    read endpoints until published. A CHECK constraint pins the value set at the
    DB layer (Orly's standard: invariants in the database, not only the app).
  - `author` text NULL — email of the operator who created the page (set once).
  - `last_edited_by` text NULL — email of the operator who last saved it.

Backfill (the honest-upgrade step): every page that exists at upgrade time was
already live under the old "save = live" behavior, so existing rows are set to
'published'. Without this, an upgrade would silently take the whole site dark
(every page would inherit the 'draft' default).

`author` / `last_edited_by` are left NULL on existing rows: the migration cannot
know which operator authored a pre-existing page, and inventing a value would be
dishonest. They read as "unknown / pre-dates authorship tracking" in the UI.

Reversibility (DOD-1): downgrade drops the three columns and the CHECK. The only
data lost is the draft/published distinction and the authorship trail — both are
re-establishable through the editor; no page content is touched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260603_0006"
down_revision = "20260601_0005"
branch_labels = None
depends_on = None

_STATUS_CHECK = "pages_status_valid"


def upgrade() -> None:
    # 1. status — added with the 'draft' default so the column is NOT NULL-safe
    #    for any concurrent insert, then immediately backfilled to 'published'
    #    for every row that predates this migration (they were already live).
    op.add_column(
        "pages",
        sa.Column(
            "status",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'draft'"),
        ),
    )
    op.execute(sa.text("UPDATE pages SET status = 'published'"))

    # 2. authorship trail — nullable; existing rows have no recorded author.
    op.add_column("pages", sa.Column("author", sa.Text(), nullable=True))
    op.add_column("pages", sa.Column("last_edited_by", sa.Text(), nullable=True))

    # 3. DB-layer backstop on the status value set (the app also validates).
    op.create_check_constraint(
        _STATUS_CHECK,
        "pages",
        "status IN ('draft', 'published')",
    )


def downgrade() -> None:
    op.drop_constraint(_STATUS_CHECK, "pages", type_="check")
    op.drop_column("pages", "last_edited_by")
    op.drop_column("pages", "author")
    op.drop_column("pages", "status")
