"""UPM-02 — tags + page_tags join (ADR-0010 §4).

Revision ID: 20260601_0004
Revises: 20260601_0003
Create Date: 2026-06-01

Creates:
  1. `tags` — id (uuid pk), slug (text, NOT NULL, globally UNIQUE — flat
     namespace, unlike pages), name (text, NOT NULL), color (text, nullable),
     created_at / updated_at (timestamptz). A `tags_updated_at_trigger` mirrors
     the pages trigger so updated_at refreshes on any UPDATE (ORM or raw SQL).
  2. `page_tags` — the many-to-many join. (page_id, tag_id) composite PK; both
     FKs ON DELETE CASCADE so deleting a page or a tag removes the join rows and
     never orphans. An index on tag_id supports the usage_count aggregate and the
     "pages for a tag" lookup (UPM-06).

Reversibility (DOD-1): downgrade drops page_tags, then the tags trigger/function,
then tags — reverse of creation. No data-loss surprise: dropping page_tags only
removes associations; the pages and tags themselves are gone only if their own
tables are dropped (they are not, except tags here on a full downgrade).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260601_0004"
down_revision = "20260601_0003"
branch_labels = None
depends_on = None


_TAGS_TRIGGER_FN_DDL = """
CREATE OR REPLACE FUNCTION tags_set_updated_at()
RETURNS trigger AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
"""

_TAGS_TRIGGER_DDL = """
CREATE TRIGGER tags_updated_at_trigger
BEFORE UPDATE ON tags
FOR EACH ROW
EXECUTE FUNCTION tags_set_updated_at();
"""


def upgrade() -> None:
    op.create_table(
        "tags",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("slug", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("color", sa.String(), nullable=True),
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
        sa.UniqueConstraint("slug", name="tags_slug_key"),
    )
    op.create_index("ix_tags_slug", "tags", ["slug"])

    op.execute(_TAGS_TRIGGER_FN_DDL)
    op.execute(_TAGS_TRIGGER_DDL)

    op.create_table(
        "page_tags",
        sa.Column(
            "page_id",
            UUID(as_uuid=True),
            sa.ForeignKey("pages.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column(
            "tag_id",
            UUID(as_uuid=True),
            sa.ForeignKey("tags.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
    )
    op.create_index("ix_page_tags_tag_id", "page_tags", ["tag_id"])


def downgrade() -> None:
    op.drop_index("ix_page_tags_tag_id", table_name="page_tags")
    op.drop_table("page_tags")
    op.execute("DROP TRIGGER IF EXISTS tags_updated_at_trigger ON tags")
    op.execute("DROP FUNCTION IF EXISTS tags_set_updated_at()")
    op.drop_index("ix_tags_slug", table_name="tags")
    op.drop_table("tags")
