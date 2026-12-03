"""BACKLOG-0251 / 0227 — a picture carries ONE alt of its own, editable after upload.

Until now a `media` row was bytes + dimensions: alt was authored only where a picture is
PLACED (a gallery item, an image block, a Section figure). A Cover Image
(`thumbnail_media_id`) or a hero placed nowhere else had no alt at all, so a post's cover
fell back to the post title (0227), and a library item that arrived without a description
could never be given one (0251: no route writes it).

  media.alt — the library's description of the picture itself. NULL = not written.
              Bounded like every other author alt (300 chars, ADR-0021). A placement's
              own alt still wins where one exists; this is what a picture says when it
              is used somewhere that has none of its own (cover, hero, og:image).

Nullable, no backfill: no alt is invented for the existing library (PQ-5).

Revision ID: 20260925_0057
Revises: 20260925_0056
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260925_0057"
down_revision = "20260925_0056"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("media", sa.Column("alt", sa.Text(), nullable=True))
    op.create_check_constraint("ck_media_alt_len", "media", "char_length(alt) <= 300")


def downgrade() -> None:
    op.drop_constraint("ck_media_alt_len", "media", type_="check")
    op.drop_column("media", "alt")
