"""UPM-01 — page hierarchy: parent_id, composite-slug uniqueness, one-level trigger.

Revision ID: 20260601_0003
Revises: 20260601_0002
Create Date: 2026-06-01

Implements ADR-0010 §2/§3 (the unified page model's hierarchy + URL rules) and
story UPM-01. This migration:

  1. Adds `pages.parent_id` (uuid, nullable, FK → pages.id, ON DELETE RESTRICT).
     NULL = top-level page; non-NULL = a child of that page.
  2. Replaces the global unique constraint on `pages.slug` (`pages_slug_key`) and
     the redundant `ix_pages_slug` with TWO partial unique indexes:
       - `pages_toplevel_slug_uniq`  — UNIQUE(slug) WHERE parent_id IS NULL
       - `pages_child_slug_uniq`     — UNIQUE(parent_id, slug) WHERE parent_id IS NOT NULL
     Postgres treats NULL as distinct, so a single UNIQUE(parent_id, slug) would
     NOT stop two top-level pages sharing a slug — hence the explicit top-level
     partial index. (No COALESCE-sentinel trick: a magic sentinel UUID is fragile;
     two partial indexes say exactly what they mean. — Pete, review 2026-06-01.)
  3. Adds `ix_pages_parent_id` for the children-fetch / parent-lookup paths.
     `ix_pages_slug` is dropped: the two unique indexes above already cover both
     resolution paths (top-level partial serves bare-slug lookups; the composite
     serves parent-scoped lookups), so a plain slug index is redundant.
  4. Adds the `pages_one_level_trigger` BEFORE INSERT OR UPDATE trigger enforcing
     the one-level invariant in the database (Orly's standard — invariants in the
     DB, not just the app): a row may carry a parent_id only if (a) that parent is
     itself top-level, and (b) this row has no children. The router enforces the
     same rules for a friendly 422; the trigger is the backstop against raw SQL.

Reversibility (DOD-1): `downgrade()` first runs a LOUD pre-check — if any slug is
duplicated across pillars (legal under the composite rule, illegal under the
restored global unique), it raises a clear operator message and aborts inside the
transaction rather than surfacing a raw Postgres 23505 or silently dropping rows.
Only when slugs are globally unique does it drop the new objects and restore
`pages_slug_key` + `ix_pages_slug`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

# revision identifiers, used by Alembic.
revision = "20260601_0003"
down_revision = "20260601_0002"
branch_labels = None
depends_on = None


# ---- One-level enforcement trigger ----------------------------------------
#
# Two cross-row rules, enforced together (max depth = 2):
#   (a) if NEW.parent_id is set, the referenced parent must itself be top-level
#       (its parent_id IS NULL) — no grandchildren.
#   (b) if NEW.parent_id is set, NEW must not already have children — a pillar
#       cannot be demoted into a child while it still has descendants.
# On INSERT, rule (b) is trivially satisfied (a brand-new row has no children),
# so this matters chiefly on UPDATE; the trigger covers both events uniformly.

_ONE_LEVEL_FN_DDL = """
CREATE OR REPLACE FUNCTION pages_enforce_one_level()
RETURNS trigger AS $$
BEGIN
    IF NEW.parent_id IS NOT NULL THEN
        IF (SELECT parent_id FROM pages WHERE id = NEW.parent_id) IS NOT NULL THEN
            RAISE EXCEPTION 'one-level: parent % is not top-level', NEW.parent_id
                USING ERRCODE = 'check_violation';
        END IF;
        IF EXISTS (SELECT 1 FROM pages WHERE parent_id = NEW.id) THEN
            RAISE EXCEPTION 'one-level: page % has children, cannot be a child', NEW.id
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
"""

_ONE_LEVEL_TRIGGER_DDL = """
CREATE TRIGGER pages_one_level_trigger
BEFORE INSERT OR UPDATE ON pages
FOR EACH ROW
EXECUTE FUNCTION pages_enforce_one_level();
"""


def upgrade() -> None:
    # 1. parent_id column + FK (RESTRICT — deleting a pillar with children is
    #    blocked at the DB; the router surfaces it as 409 HAS_CHILDREN).
    op.add_column("pages", sa.Column("parent_id", UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        "pages_parent_id_fkey",
        source_table="pages",
        referent_table="pages",
        local_cols=["parent_id"],
        remote_cols=["id"],
        ondelete="RESTRICT",
    )

    # 2. Drop the global unique + redundant slug index, add the two partial
    #    unique indexes that express the composite rule.
    op.drop_constraint("pages_slug_key", "pages", type_="unique")
    op.drop_index("ix_pages_slug", table_name="pages")
    op.create_index(
        "pages_toplevel_slug_uniq",
        "pages",
        ["slug"],
        unique=True,
        postgresql_where=sa.text("parent_id IS NULL"),
    )
    op.create_index(
        "pages_child_slug_uniq",
        "pages",
        ["parent_id", "slug"],
        unique=True,
        postgresql_where=sa.text("parent_id IS NOT NULL"),
    )

    # 3. Index parent_id for children-fetch and FK lookups.
    op.create_index("ix_pages_parent_id", "pages", ["parent_id"])

    # 4. One-level enforcement trigger (DB backstop for the router's 422 rules).
    op.execute(_ONE_LEVEL_FN_DDL)
    op.execute(_ONE_LEVEL_TRIGGER_DDL)


def downgrade() -> None:
    # LOUD pre-check (UPM-01 AC-UPM01.11 / PQ-5): restoring the global unique on
    # slug is impossible if any slug is duplicated across pillars. Detect it and
    # abort with an operator-readable message INSIDE the transaction, so the
    # downgrade rolls back cleanly rather than emitting a raw 23505.
    conn = op.get_bind()
    dupes = conn.execute(
        sa.text(
            "SELECT slug, count(*) AS c FROM pages GROUP BY slug HAVING count(*) > 1"
        )
    ).fetchall()
    if dupes:
        names = ", ".join(repr(row[0]) for row in dupes)
        raise RuntimeError(
            f"downgrade blocked: {len(dupes)} slug(s) are duplicated across pillars "
            f"({names}) and would violate the restored global UNIQUE(slug). "
            "Rename or remove the duplicates, then re-run the downgrade."
        )

    # Reverse-order tear-down.
    op.execute("DROP TRIGGER IF EXISTS pages_one_level_trigger ON pages")
    op.execute("DROP FUNCTION IF EXISTS pages_enforce_one_level()")
    op.drop_index("ix_pages_parent_id", table_name="pages")
    op.drop_index("pages_child_slug_uniq", table_name="pages")
    op.drop_index("pages_toplevel_slug_uniq", table_name="pages")
    op.drop_constraint("pages_parent_id_fkey", "pages", type_="foreignkey")
    op.drop_column("pages", "parent_id")

    # Restore the original global-unique slug surface.
    op.create_index("ix_pages_slug", "pages", ["slug"])
    op.create_unique_constraint("pages_slug_key", "pages", ["slug"])
