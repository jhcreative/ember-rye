"""BLOCKS-11 — seed a featured blockquote on the home page.

A fresh instance now ships a worked example of the blockquote panel (BLOCKS-11): the
home row gets a `blockquote` block — a featured pull-quote with attribution, on the
brand-primary background treatment — so a fresh scaffold demonstrates the block (and its
optional background) without anyone hand-authoring a page. Same "seed a real, editable
starter, not lorem" idiom as the home/about/services/reviews rows (migrations 0017/0025/
0027/0028) — the client edits the copy, swaps the background, or deletes the block through
/workbench.

The seed is self-contained: `background='primary'` needs no media reference, and
`source_url` is omitted, so it depends on no external host and links nowhere that could
404 (the same discipline as the reviews seed, 0028).

Non-destructive: `blocks` is APPENDED to (jsonb `||`), not overwritten, so a home page
already customised past 0017/0028 keeps its content — the quote lands after whatever is
there. Scoped to is_home.

Seed runs only on the migration (Postgres/Docker) path, not the SQLite create_all test
DB — tests that need this block create it. Reversibility (DOD-1): downgrade removes the
appended blockquote block (jsonb `- -1`).
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "20260715_0029"
down_revision = "20260712_0028"
branch_labels = None
depends_on = None


# One block appended to the home body: a featured blockquote on the brand-primary
# background (BLOCKS-11). Required field is `quote`; attribution/source are optional and
# render the figcaption row; background 'primary' uses the WCAG-safe on-brand text pairing
# (no media needed). A starter mission pull-quote in the JHC creative-services voice.
_HOME_BLOCKS_APPEND = json.dumps(
    [
        {
            "type": "blockquote",
            "quote": (
                "The best websites feel inevitable — as if they could not have been made "
                "any other way."
            ),
            "attribution": "John Hiemstra",
            "source": "JHC",
            "source_url": None,
            "background": "primary",
            "background_media_id": None,
        }
    ]
)


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE pages SET blocks = blocks || CAST(:blocks AS JSONB) WHERE is_home IS TRUE"
        ).bindparams(blocks=_HOME_BLOCKS_APPEND)
    )


def downgrade() -> None:
    # Remove the appended blockquote block (jsonb `- -1` deletes the last element),
    # restoring the pre-0029 home body. Scoped to is_home.
    op.execute(sa.text("UPDATE pages SET blocks = blocks - -1 WHERE is_home IS TRUE"))
