"""Product fold — add `pages.subtitle` (the on-page deck under the h1).

Revision ID: 20260803_0040
Revises: 20260801_0039
Create Date: 2026-08-03

Adds the page-level SUBTITLE primitive:

  - `subtitle` text NULL — one or two sentences rendered as an `<h2>` directly beneath the
    page's `<h1>`, in the content column. Stored verbatim; there is no scoring or analysis
    here, just storage. NULL honestly reads "no subtitle set" (existing rows, or a page an
    operator has not given one), and a page without one renders exactly as it did before.

WHY THIS IS NOT `meta_description`, which is the obvious place to reach for. That column is
the SEO/AEO description sentence, and it ALREADY does a second job: the slim page list carries
it as a child card's summary (`schemas/pages.py`, "Reuses the existing SEO/AEO description
rather than adding a second 'summary' the client would have to write twice"). Rendering it a
third time as the on-page deck would weld three surfaces to one string — the sentence that
wins a search result is rarely the sentence that should sit under a product's title, and an
author editing one would silently change the other two.

WHY THIS IS NOT `site_settings.site_subtitle` (0039). That one is SITE-level, lives on a
singleton table, and its own migration reserves it to the wordmark lockup: "It renders ONLY in
the lockup (the site header and the hero identity)." This is per-PAGE and renders in the
content column. Same word, different thing.

CORE migration — ships in EVERY instance regardless of installed modules, and it advances the
CORE head from 0039 to this rev. Under ADR-0038 a module migration does NOT chain onto the core
head and does not rebase when core grows, so this forces no module rebase.

Reversibility (DOD-1): downgrade drops the one column. The only data lost is the per-page
subtitle, re-establishable through the editor; no page content is touched. No CHECK and no
coupling — free-form nullable text, with the Pydantic schema bounding its length at the edge.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260803_0040"
down_revision = "20260801_0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable — existing rows have no subtitle; NULL reads "none set" and renders nothing.
    op.add_column("pages", sa.Column("subtitle", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "subtitle")
