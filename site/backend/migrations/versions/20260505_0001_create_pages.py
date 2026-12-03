"""S2-CMS-01 — create pages table, partial unique idx, updated_at trigger, seed home.

Revision ID: 20260505_0001
Revises:
Create Date: 2026-05-05

This is the first migration in the project. It creates the v0 page model
described in PRD §5.2A: a `pages` table with three independent text buffers
(html/js/scss), manual ordering, and a database-enforced "exactly one row
has is_home=true" invariant.

Per S2-CMS-01 AC-CMS01.01 and AC-CMS01.02, this migration:

  1. Ensures the `pgcrypto` extension is available (provides
     `gen_random_uuid()`). Idempotent — `CREATE EXTENSION IF NOT EXISTS`.
  2. Creates the `pages` table with the columns the AC enumerates.
  3. Creates the partial unique index `pages_one_home_idx` enforcing
     "at most one row with is_home=true" at the database layer (Orly's
     standard: invariants in the database, not just the application).
  4. Creates the `pages_updated_at_trigger` BEFORE-UPDATE trigger that
     refreshes `updated_at` on every UPDATE, so any UPDATE — ORM, raw
     SQL, DBA fix-up — refreshes the timestamp.
  5. Seeds exactly one row: slug='home', is_home=true, title from
     SITE_NAME env (or 'home' if unset), with placeholder body content.

Reversibility (DOD-1): `alembic downgrade -1` drops the trigger function,
the trigger, the partial index, and the table — in the reverse of creation
order. The pgcrypto extension is left in place because it is shared
infrastructure and may be used by other tables; dropping it is the
operator's call, not this migration's.

Why hand-authored instead of `alembic revision --autogenerate`: the
partial index `postgresql_where`, the trigger, and the seed row do not
round-trip through autogenerate. Writing them once, here, is more honest
than re-deriving them on every regeneration.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

# revision identifiers, used by Alembic.
revision = "20260505_0001"
down_revision = None
branch_labels = None
depends_on = None


# ---- Trigger SQL -----------------------------------------------------------
#
# Two-statement trigger: a function that returns NEW with `updated_at = now()`,
# and a BEFORE UPDATE trigger that calls it. The function name is namespaced to
# the table so a future second updated_at trigger doesn't collide.

_TRIGGER_FN_DDL = """
CREATE OR REPLACE FUNCTION pages_set_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
"""

_TRIGGER_DDL = """
CREATE TRIGGER pages_updated_at_trigger
BEFORE UPDATE ON pages
FOR EACH ROW
EXECUTE FUNCTION pages_set_updated_at();
"""


def upgrade() -> None:
    # 1. Extension — pgcrypto provides gen_random_uuid(). Idempotent.
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")

    # 2. Table — columns mirror models.pages.Page. Server defaults are the
    # source of truth; the ORM's Python-side `default=` kwargs exist for the
    # test suite's SQLite path (which does not run this migration).
    op.create_table(
        "pages",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("slug", sa.String(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("html", sa.Text(), nullable=False, server_default=""),
        sa.Column("js", sa.Text(), nullable=False, server_default=""),
        sa.Column("scss", sa.Text(), nullable=False, server_default=""),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "is_home", sa.Boolean(), nullable=False, server_default=sa.text("false")
        ),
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
        sa.UniqueConstraint("slug", name="pages_slug_key"),
    )

    # Index on slug for the GET /api/pages/{slug} hot path.
    op.create_index("ix_pages_slug", "pages", ["slug"])

    # 3. Partial unique index — at most one row with is_home=true. This is the
    # database-layer enforcement of the "exactly one home page" invariant
    # (AC-CMS01.02). The seed row below is the one that satisfies it; any
    # attempt to create a second is_home=true row 23505s at the database.
    op.create_index(
        "pages_one_home_idx",
        "pages",
        ["is_home"],
        unique=True,
        postgresql_where=sa.text("is_home IS TRUE"),
    )

    # 4. updated_at trigger — fires BEFORE UPDATE, sets NEW.updated_at = now().
    # See module-level docstring for the rationale (database-level guarantees
    # that ad-hoc SQL updates also refresh the timestamp).
    op.execute(_TRIGGER_FN_DDL)
    op.execute(_TRIGGER_DDL)

    # 5. Seed home row with its OWN page title ("Home"), DECOUPLED from SITE_NAME
    # (John, 2026-06-26): the site name lives in the header/branding, not as the
    # home page's title. Home is treated like any other page — its title renders
    # via the one canonical .tlr-page-title-display heading (the frontend), so the
    # body no longer carries an <h1>. The body fields stay deliberate placeholders —
    # Jony's approved composition lands later (CMS-02 chrome work coordinates with
    # this row). The story explicitly says: "use a placeholder composition for now —
    # do NOT block on it; mark the placeholder explicitly." That's what the HTML
    # body comment does: a <!-- placeholder ... --> at the top.
    seed_html = (
        "<!-- placeholder home composition — replaced when Jony's "
        "approved markup lands. -->\n"
        "<section>\n"
        "  <p>This is the seeded home page. Edit it through /workbench.</p>\n"
        "</section>\n"
    )
    op.execute(
        sa.text(
            "INSERT INTO pages (slug, title, html, js, scss, sort_order, is_home) "
            "VALUES ('home', :title, :html, '', '', 0, TRUE)"
        ).bindparams(title="Home", html=seed_html)
    )


def downgrade() -> None:
    # Reverse-order tear-down. The trigger function is dropped after the
    # trigger because dropping the function while the trigger references it
    # would error.
    op.execute("DROP TRIGGER IF EXISTS pages_updated_at_trigger ON pages")
    op.execute("DROP FUNCTION IF EXISTS pages_set_updated_at()")
    op.drop_index("pages_one_home_idx", table_name="pages")
    op.drop_index("ix_pages_slug", table_name="pages")
    op.drop_table("pages")
    # pgcrypto is intentionally NOT dropped here — it is shared infrastructure
    # and other tables may use it. The operator decides whether to drop it.
