"""page_media — many-to-many page↔image join (multi-image + cross-page reuse).

Revision ID: 20260608_0008
Revises: 20260603_0007
Create Date: 2026-06-08

Creates `page_media`: composite PK (page_id, media_id); both FKs ON DELETE
CASCADE (deleting a page or a media row removes the link and never orphans);
`sort_order` (carries a future in-page ordering UI) + `created_at`. An index on
media_id supports the "which pages use this image" lookup and the cascade.

The `media` table is a shared library — this join is what records which images
are "on" which pages, enabling multiple images per page and reusing an already-
uploaded image across pages.

Reversibility (DOD-1): downgrade drops the index then the table — associations
only; the `pages` and `media` rows themselves are untouched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260608_0008"
down_revision = "20260603_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "page_media",
        sa.Column(
            "page_id",
            UUID(as_uuid=True),
            sa.ForeignKey("pages.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column(
            "media_id",
            UUID(as_uuid=True),
            sa.ForeignKey("media.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        ),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index("ix_page_media_media_id", "page_media", ["media_id"])


def downgrade() -> None:
    op.drop_index("ix_page_media_media_id", table_name="page_media")
    op.drop_table("page_media")
