"""Site subtitle — the second line of the site-name lockup (John, 2026-08-01).

Revision ID: 20260801_0039
Revises: 20260730_0038
Create Date: 2026-08-01

⚠ THE CONTRACT BELOW WAS REVERSED ON 2026-08-07 — see ADR-0069 and `models/site_settings.py`.
The subtitle IS part of the name and now renders in `<title>`, JSON-LD, the feed titles and
both footers, joined with a space in the frontend's `lib/site-name`. The schema this
migration applies is unchanged and correct; only its reasoning was superseded, by the first
real client whose name spans two parts ("Bloom" + "Integrated Health"). The original text is
kept verbatim below because the argument it makes is still the right one for a TAGLINE, and
whoever proposes a tagline field next should read it first.

WHY THIS IS NOT A SECOND NAME. `site_title` remains the ONE source of the site's name —
it drives every page `<title>`, the Organization JSON-LD name, the RSS channel title and
the header wordmark, and none of those change here. This column is the second LINE of the
wordmark's typographic lockup: a smaller, lighter line set beneath the name and optically
justified to its width, so the two read as one graphic unit.

That distinction decides where it is used and where it is not. It renders ONLY in the
lockup (the site header and the hero identity). It is deliberately absent from `<title>`,
from JSON-LD, and from the feed title, because those want the site's NAME — a page titled
"Menu • Ember & Rye • Wood-fired supper club with live jazz" is worse than the one that
just names the site, and an Organization whose `name` carries a tagline is wrong data.

NULLABLE, no default. Null means "the lockup is one line" — which is what every existing
instance is today, so the composition they already have is unchanged by this migration
(PP-8: adding a capability must not restyle sites that never asked for it). A NOT NULL ''
would be the same thing spelled less honestly, and would make "unset" and "set to empty"
indistinguishable to the editor.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260801_0039"
down_revision = "20260730_0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("site_subtitle", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "site_subtitle")
