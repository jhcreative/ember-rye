"""BACKLOG-0499 — pages.card_aspect: the crop a pillar's child cards take.

Revision ID: 20261123_0066
Revises: 20261123_0065
Create Date: 2026-11-23

A pillar's child cards were fixed at a 4:3 crop. A portfolio photographs tall (4:5), a film
list is wide (16:9), so the pillar now names its cards' aspect: '4:3' | '4:5' | '1:1' |
'16:9', app-validated (schemas/page_cards.py), the same four a gallery binding takes.

NULLABLE, no default, no data step (ADR-0109): NULL reads as 4:3, so every existing pillar
renders exactly as it did. THE DOWNGRADE IS LOSSY of the choice only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261123_0066"
down_revision = "20261123_0065"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("pages", sa.Column("card_aspect", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "card_aspect")
