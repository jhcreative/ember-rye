"""BACKLOG-0500 — site_settings.area_served: where the business serves, for the Organization node.

Revision ID: 20261123_0067
Revises: 20261123_0066
Create Date: 2026-11-23

The Organization node printed a postal address and a phone, and a business with neither (one
that ships anywhere, like heather-reilly.com) had no way to say where it serves. This is that
answer as a place name ('Worldwide'), emitted as `areaServed`.

NULLABLE, no default, no data step (ADR-0109): NULL states nothing, which is every site today.
THE DOWNGRADE IS LOSSY of the value only.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261123_0067"
down_revision = "20261123_0066"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("area_served", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "area_served")
