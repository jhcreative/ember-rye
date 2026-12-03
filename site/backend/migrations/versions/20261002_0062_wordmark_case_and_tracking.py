"""BACKLOG-0101 — site_settings.wordmark_case + wordmark_tracking_em: client branding as data.

Revision ID: 20261002_0062
Revises: 20260930_0061
Create Date: 2026-10-02

WHY COLUMNS. A client's wordmark styling (Bloom's name in capitals) has to reach /login and
/workbench as well as the public pages, and the site layer cannot (ADR-0076: public routes only,
structurally). The one fix that shipped was a hand-edit to that instance's app.scss, which no
export carries, so every rebuild lost it with nothing reporting the loss. As columns, the two
values travel in the export, render on every route from root.tsx's per-request <style>, and are
edited in the Workbench Brand tab (John, 2026-10-01: "typed brand settings").

NULLABLE, no default (the ADR-0069 precedent). NULL means "as typed, the face's own tracking" —
what every instance does today — so this migration changes no page on any site (PP-8).

NO DATA STEP (ADR-0109): it adds columns and writes no rows.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261002_0062"
down_revision = "20260930_0061"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("wordmark_case", sa.Text(), nullable=True))
    op.add_column("site_settings", sa.Column("wordmark_tracking_em", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "wordmark_tracking_em")
    op.drop_column("site_settings", "wordmark_case")
