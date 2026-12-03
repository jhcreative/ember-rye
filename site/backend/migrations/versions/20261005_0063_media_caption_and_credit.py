"""BACKLOG-0342 — media.caption, media.credit, media.credit_url: a picture's own words.

Revision ID: 20261005_0063
Revises: 20261002_0062
Create Date: 2026-10-05

A post's cover had nowhere to say where it came from, so a CC-BY image could not meet its own
licence on the page. The caption and the credit belong to the picture, not the page (a licence
travels with the file), so they sit on the media row beside `alt` (0251), written in the library.

NULLABLE, no default, no data step (ADR-0109): every existing picture has no caption and no
credit, which is what every page shows today, so this changes no page (PP-8). The CHECKs restate
the API's bounds (core/media_meta.py MEDIA_TEXT_MAX) where a writer that skipped it still meets
them, as 0057 does for alt.

THE DOWNGRADE IS LOSSY of the three columns' text only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261005_0063"
down_revision = "20261002_0062"
branch_labels = None
depends_on = None

_BOUNDS = {"caption": 300, "credit": 200, "credit_url": 2048}


def upgrade() -> None:
    for column, cap in _BOUNDS.items():
        op.add_column("media", sa.Column(column, sa.Text(), nullable=True))
        op.create_check_constraint(
            f"ck_media_{column}_len", "media", f"char_length({column}) <= {cap}"
        )


def downgrade() -> None:
    for column in reversed(list(_BOUNDS)):
        op.drop_constraint(f"ck_media_{column}_len", "media", type_="check")
        op.drop_column("media", column)
