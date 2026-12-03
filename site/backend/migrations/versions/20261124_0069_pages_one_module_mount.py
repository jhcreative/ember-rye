"""v1.1.6 review M-1 / MAJOR-1 — one top-level page mounts a module.

Revision ID: 20261124_0069
Revises: 20261123_0068
Create Date: 2026-11-24

BACKLOG-0501 made a module's pillar the top-level page that MOUNTS it (`page_mode='module'`,
`module_key=<key>`, `parent_id IS NULL`), whatever its slug. Every pillar lookup reads one row,
and before 0501 "one blog" was structural (top-level slugs are unique). This index makes it
structural again: `pages_toplevel_module_uniq`, unique on `module_key` among top-level module
pages. The write routes refuse a second mount first (409 MODULE_ALREADY_MOUNTED, under
`no_autoflush` so this index never answers as a 500); the index is the backstop for every path
that is not a route.

Migration-only, like `pages_toplevel_slug_uniq` and `pages_one_home_idx`: `postgresql_where` does
not round-trip to the SQLite test path (models/pages.py).

A database that already holds two mounts of one module is REFUSED, loudly and inside the
transaction, naming them (the 0003 downgrade's posture). Which page is the pillar is the
operator's call, never a guess here. Both live sites hold one blog mount (the cold review read
their exports, 2026-11-24).

THE DOWNGRADE drops the index only. Nothing is lost.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261124_0069"
down_revision = "20261123_0068"
branch_labels = None
depends_on = None

_WHERE = "parent_id IS NULL AND page_mode = 'module'"


def upgrade() -> None:
    dupes = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT module_key, string_agg(slug, ', ' ORDER BY slug) FROM pages"
                f" WHERE {_WHERE} GROUP BY module_key HAVING count(*) > 1 ORDER BY module_key"
            )
        )
        .fetchall()
    )
    if dupes:
        named = "; ".join(f"'{key}' on {slugs}" for key, slugs in dupes)
        raise RuntimeError(
            f"upgrade blocked: more than one top-level page mounts a module ({named}). "
            "A module mounts on one top-level page, its pillar. Set all but one to "
            "navigation mode, then re-run the migration."
        )
    op.create_index(
        "pages_toplevel_module_uniq",
        "pages",
        ["module_key"],
        unique=True,
        postgresql_where=sa.text(_WHERE),
    )


def downgrade() -> None:
    op.drop_index("pages_toplevel_module_uniq", table_name="pages")
