"""BACKLOG-0155 — `site_documents`: a non-image file a page links to, with a home a rebuild keeps.

A PDF a page links to (a speaker kit, a menu, a price list) could only live in the instance
tree's `frontend/public/`, which every rebuild discards — rsb-977 shipped a 404 on its own
"Download Speaker Kit" link after one Path P. This table is that file's home: the row travels
in the export like a media row, and its bytes travel beside it.

A table of its own rather than a `media` kind, so the image library stays images-only and none
of its consumers (pickers, galleries, renditions, og:image, card covers) can be handed a PDF.

  name         — URL slug, unique; the public address is /api/documents/{name}.pdf
  title        — optional display label
  content_type — sniffed; 'application/pdf' only today
  size_bytes   — stored size
  storage_key  — server-generated documents/{id}.pdf, unique

No backfill: nothing existed to migrate. A file already sitting in an instance's
`frontend/public/docs/` is re-uploaded once through the workbench (build-a-site.md §4d).

Revision ID: 20260924_0055
Revises: 20260924_0054
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260924_0055"
down_revision = "20260924_0054"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "site_documents",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("content_type", sa.String(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("storage_key", sa.String(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.UniqueConstraint("name", name="uq_site_documents_name"),
        sa.UniqueConstraint("storage_key", name="uq_site_documents_storage_key"),
        # The slug rule, held by the database too: the importer writes rows without the
        # router's validation, and an export is input that travels between machines.
        sa.CheckConstraint(
            "name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(name) <= 80",
            name="ck_site_documents_name_slug",
        ),
        sa.CheckConstraint(
            "content_type = 'application/pdf'", name="ck_site_documents_content_type"
        ),
    )


def downgrade() -> None:
    op.drop_table("site_documents")
