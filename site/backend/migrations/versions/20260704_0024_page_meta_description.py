"""EDITOR-3P — add `pages.meta_description` (SEO/AEO description).

Revision ID: 20260704_0024
Revises: 20260702_0022
Create Date: 2026-07-04

Adds the page-level SEO/AEO description primitive:

  - `meta_description` text NULL — the page's meta description, rendered into the
    public page head as `<meta name="description">` and fed to the schema.org
    `description` (Madi's AEO surface). Stored verbatim; there is no scoring or
    analysis logic here, just storage. Distinct from `search_phrase` (the primary
    AEO *target phrase*, a keyword) — this is the human-readable description
    sentence a search result / assistant shows. NULL honestly reads "no
    description set" (existing rows, or a page an operator hasn't given one).

CORE migration — ships in EVERY instance regardless of installed modules, and it
advances the CORE head from 0022 to this rev. Under ADR-0038 a module migration does
NOT chain onto the core head and does NOT rebase when core grows: it is its own
Alembic branch root and declares the specific core revisions it references via
`depends_on` (the scaffold-time guard asserts those declared `requires.core_revisions`
exist). So this core rev does not force any module rebase — the pre-ADR-0038 pin
(`requires.core_migration_head`) and its rebase treadmill are retired. This migration
deliberately takes sequence number **0024**, not 0023, because 0023 was historically
the Providers module's slot in the old shared sequence space — skipping it keeps the
two revisions unambiguous.

Reversibility (DOD-1): downgrade drops the one column. The only data lost is the
per-page description, re-establishable through the editor; no page content is
touched. No CHECK/coupling — it is free-form nullable text (the Pydantic schema
bounds its length at the edge).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260704_0024"
down_revision = "20260702_0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable — existing rows have no description; NULL reads "none set".
    op.add_column("pages", sa.Column("meta_description", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "meta_description")
