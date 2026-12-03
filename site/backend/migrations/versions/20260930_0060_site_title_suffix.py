"""BACKLOG-0270 — site_settings.title_suffix: the name a page's <title> ends with.

Revision ID: 20260930_0060
Revises: 20260929_0059
Create Date: 2026-09-30

WHY A THIRD FIELD, AND NOT A SHORTER NAME. Since ADR-0069 the site's name is
`site_title + ' ' + site_subtitle`, and that one string does two jobs: it is the header's
two-line LOCKUP and the Organization JSON-LD `name`, and it is also the tail of every
`<title>` ("Page • Site"). Those jobs want different lengths. Rockstar Blends' lockup is
"Rockstar" over "Topical Botanical Blends" — right for the mark, and 35 characters on the
end of every title, which truncates in a search result before the page's own words have
finished. The only lever was to shorten the lockup: a brand mark forced to double as an SEO
title. This column is the second lever. It replaces the name in `<title>` and nowhere else.

NULLABLE, no default — the ADR-0069 precedent. Null means "the title ends with the name",
which is what every existing instance does today, so this migration changes no page on any
site (PP-8). Blank is normalised to null at the API edge, so "unset" has one spelling.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260930_0060"
down_revision = "20260929_0059"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("title_suffix", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "title_suffix")
