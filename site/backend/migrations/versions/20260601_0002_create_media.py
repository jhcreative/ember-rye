"""create media table (ADR-0009 — image upload).

Columns mirror models.media.Media. Server defaults are the source of truth; the
ORM's Python-side defaults exist only for the SQLite test path (which does not
run this migration). No trigger needed — media rows are immutable after upload
(no updated_at). `storage_key` is unique (one row per stored object).

Revision: 20260601_0002
Down revision: 20260505_0001 (create_pages)
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260601_0002"
down_revision = "20260505_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # gen_random_uuid() comes from pgcrypto; the pages migration already enabled
    # it, but CREATE EXTENSION IF NOT EXISTS is idempotent and keeps this
    # migration runnable in isolation.
    op.execute("CREATE EXTENSION IF NOT EXISTS pgcrypto")
    op.create_table(
        "media",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("filename", sa.String(), nullable=False),
        sa.Column("content_type", sa.String(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("storage_key", sa.String(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.UniqueConstraint("storage_key", name="media_storage_key_key"),
    )
    # Listing orders by created_at desc — index the sort key.
    op.create_index("ix_media_created_at", "media", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_media_created_at", table_name="media")
    op.drop_table("media")
