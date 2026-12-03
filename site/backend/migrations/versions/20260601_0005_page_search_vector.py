"""UPM-05 — full-text search: pages.search_vector + trigger + GIN index.

Revision ID: 20260601_0005
Revises: 20260601_0004
Create Date: 2026-06-01

Adds Postgres full-text search over pages (ADR-0010, story UPM-05):

  1. `pages.search_vector` (tsvector, nullable) — the indexed search document.
  2. `pages_update_search_vector()` + a BEFORE INSERT OR UPDATE trigger that
     maintains it: `title` at weight A, the **tag-stripped** html at weight B
     (`regexp_replace(html, '<[^>]+>', ' ', 'g')` so matches land on content,
     not markup). Precomputed-on-write, not per-query — a query-time to_tsvector
     over every row's html-strip would be unindexable (Pete: the known
     FTS anti-pattern, avoided).
  3. A backfill UPDATE so existing rows (the seed home) get a vector immediately
     — the trigger only fires on future writes.
  4. A GIN index on `search_vector` so search is an index probe, not a seq scan.

This DDL is Postgres-only (tsvector/GIN/trigger). It is NOT mirrored on the
SQLite test path; `/api/search` is consequently a Postgres-only endpoint, verified
against a live Postgres (the input-validation paths are unit-tested on SQLite, the
ranking/headline behavior is verified against real Postgres — mirrors how the
partial indexes + one-level trigger are handled in UPM-01).

Reversibility (DOD-1): downgrade drops the index, trigger, function, and column.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import TSVECTOR

revision = "20260601_0005"
down_revision = "20260601_0004"
branch_labels = None
depends_on = None

# The document expression — reused by the trigger and the one-time backfill so the
# two cannot drift. title @ weight A, tag-stripped html @ weight B.
_DOC_SQL = (
    "setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') || "
    "setweight(to_tsvector('english', "
    "regexp_replace(coalesce(NEW.html, ''), '<[^>]+>', ' ', 'g')), 'B')"
)

_TRIGGER_FN_DDL = f"""
CREATE OR REPLACE FUNCTION pages_update_search_vector()
RETURNS trigger AS $$
BEGIN
    NEW.search_vector := {_DOC_SQL};
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
"""

_TRIGGER_DDL = """
CREATE TRIGGER pages_search_vector_trigger
BEFORE INSERT OR UPDATE ON pages
FOR EACH ROW
EXECUTE FUNCTION pages_update_search_vector();
"""

# Backfill uses the same weighting but reads the row columns directly (no NEW.).
_BACKFILL_DDL = """
UPDATE pages SET search_vector =
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english',
        regexp_replace(coalesce(html, ''), '<[^>]+>', ' ', 'g')), 'B');
"""


def upgrade() -> None:
    op.add_column("pages", sa.Column("search_vector", TSVECTOR(), nullable=True))
    op.execute(_TRIGGER_FN_DDL)
    op.execute(_TRIGGER_DDL)
    op.execute(_BACKFILL_DDL)
    op.create_index(
        "ix_pages_search_vector",
        "pages",
        ["search_vector"],
        postgresql_using="gin",
    )


def downgrade() -> None:
    op.drop_index("ix_pages_search_vector", table_name="pages")
    op.execute("DROP TRIGGER IF EXISTS pages_search_vector_trigger ON pages")
    op.execute("DROP FUNCTION IF EXISTS pages_update_search_vector()")
    op.drop_column("pages", "search_vector")
