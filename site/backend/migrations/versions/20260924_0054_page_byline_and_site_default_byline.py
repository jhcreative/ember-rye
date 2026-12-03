"""BACKLOG-0209 — a page's BYLINE is its own field, and a site has a DEFAULT byline.

Until now a post's public byline (the visible "By …" and `BlogPosting.author`) was the
display name of `Page.author` — the account that created the page. On a client build the
JHC operator account creates pages too, so a post it created was bylined "John Hiemstra"
on rockstarblends.com (Madi, 2026-09-23). `Page.author` cannot simply be rewritten: since
0216 it is the OWNERSHIP key an author-tier upload is checked against (ADR-0027), so the
byline has to be a separate fact from the owner.

  pages.byline               — the name a reader sees, set deliberately by an editor. NULL
                               = not set; the byline then resolves (routers/pages.py
                               `_byline_of`): the owner's own name if the owner is a
                               client-side author/editor, else the site default below,
                               else nothing (the frontend's Organization fallback).
  site_settings.default_byline — the byline for pages the agency/admin account owns and
                               nobody bylined. NULL = none; such pages fall back to the
                               Organization, never to the operator's name.

Both nullable free text, no backfill: an existing page keeps resolving exactly as before
unless its owner is an operator account — which is the case this exists to fix.

Revision ID: 20260924_0054
Revises: 20260924_0053
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260924_0054"
down_revision = "20260924_0053"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("pages", sa.Column("byline", sa.Text(), nullable=True))
    op.add_column("site_settings", sa.Column("default_byline", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "default_byline")
    op.drop_column("pages", "byline")
