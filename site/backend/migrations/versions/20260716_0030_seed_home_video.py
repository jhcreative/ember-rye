"""BLOCKS-12 — seed a single video panel on the home page.

A fresh instance now ships a worked example of the video block (BLOCKS-12): the home row
gets a `video` block — a single YouTube video rendered as the click-to-load privacy facade
(poster + branded play; nothing loads from YouTube until the visitor presses play). So a
fresh scaffold demonstrates the block (and its optional title/caption) without anyone
hand-authoring a page. Same "seed a real, editable starter, not lorem" idiom as the
home/about/services/reviews/blockquote rows (0017/0025/0027/0028/0029) — the client pastes
their own YouTube link, edits the copy, or deletes the block through /workbench.

The seeded id is the FIRST public YouTube video ("Me at the zoo", jNQXAC9IVRw) — chosen
because it is neutral and has been continuously available since 2005, so the poster never
404s; the caption frames it as a placeholder to replace. No cookies/tracking load from it
at rest (the facade), and the CSP frame-src is pinned to youtube-nocookie (ADR-0035).

Non-destructive: `blocks` is APPENDED to (jsonb `||`), not overwritten, so a home page
already customised past 0017/0029 keeps its content — the video lands after whatever is
there. Scoped to is_home.

Seed runs only on the migration (Postgres/Docker) path, not the SQLite create_all test DB
— tests that need this block create it. Reversibility (DOD-1): downgrade removes the
appended video block (jsonb `- -1`).
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "20260716_0030"
down_revision = "20260715_0029"
branch_labels = None
depends_on = None


# One block appended to the home body: a single video (BLOCKS-12). Required field is the
# normalized 11-char `youtube_id`; title/caption are optional and render centred above/below.
_HOME_BLOCKS_APPEND = json.dumps(
    [
        {
            "type": "video",
            "youtube_id": "jNQXAC9IVRw",
            "title": "A short introduction",
            "caption": "Replace this with your own video — paste any YouTube link in the editor.",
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
    # Remove the appended video block (jsonb `- -1` deletes the last element), restoring the
    # pre-0030 home body. Scoped to is_home.
    op.execute(sa.text("UPDATE pages SET blocks = blocks - -1 WHERE is_home IS TRUE"))
