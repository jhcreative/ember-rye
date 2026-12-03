"""Providers module — which canonical regions THIS SITE serves (John, 2026-08-12).

Revision ID: 20260812_0032
Revises: 20260812_0031
Create Date: 2026-08-12

MODULE-OWNED migration (ADR-0029 §2, ADR-0038), the module's SIXTH, chaining onto the
featured-service (0031) and staying on the `providers` branch. It touches only its own
table, so it declares no `depends_on`.

WHY. John, 2026-08-12: *"that story needs '+Location' option in the header with same side
bar as +Service click."* The chrome is reusable and the VERB is not. A Service is a
taxonomy the author writes; a Region is *"canonical vocab, seeded, read-only"* — 62 North
American regions arrive at migration time and the API offers `GET` only.

So `+Location` is a PICKER, not a creator (John's call, 2026-08-12, on the two routes
BACKLOG-0077 recorded). It chooses which of the canonical regions this site serves. That
keeps the vocabulary canonical, keeps the natural key the CSV import and the portability
seam address regions by, and — the reason the alternative was refused — does not widen the
`UNIQUE(code)` surface that has ALREADY cost this module a portability failure
(`Key (code)=(BC) already exists`, BACKLOG-0035). Hand-authored codes would make that
collision a matter of when.

WHAT `served` MEANS, precisely. It is a site's ANSWER to "where do we work?", which is not
the same question as "where does a provider work?" (the `provider_regions` join) and not
the same as "where do we have someone today?" (that join's count). Bloom serves Florida
and Indiana; it may serve Florida before it has hired anyone there. The three are
independent and the flag exists because the count could not express the first one.

BACKFILLED FROM THE JOIN, and this is the load-bearing line of the file. `DEFAULT false`
alone would land an existing instance with **zero** served regions — every provider still
correctly linked, and an author form that offers nothing, which reads as data loss on a
surface where none happened. Any region a provider already serves is a region this site
demonstrably serves, so the backfill sets exactly those true. An instance that upgrades
sees the set it has been operating with, not an empty picker (PP-8: a migration must never
regress finished work).

A FRESH INSTANCE STARTS WITH NONE SERVED, and that is correct rather than an oversight: a
new site has not said where it works yet. The read side is what makes an empty set usable
— `list_regions` still returns every seeded region, and the author form falls back to the
whole vocabulary while nothing is marked, for the same reason the endpoint's own docstring
already gives: otherwise the first provider in a new state could never be assigned one.

REVERSIBILITY is exact: downgrade drops the column. The `provider_regions` links it was
derived from are untouched in both directions, so a downgrade loses only the distinction
between "we serve here" and "we have someone here" — which is precisely the distinction
this column adds.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260812_0032"
down_revision = "20260812_0031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_providers_region",
        sa.Column("served", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # The backfill. Any region a provider already links to is one this site serves.
    op.execute(
        """
        UPDATE mod_providers_region
           SET served = true
         WHERE id IN (SELECT region_id FROM mod_providers_provider_region)
        """
    )


def downgrade() -> None:
    op.drop_column("mod_providers_region", "served")
