"""FEEDS-03 — seed a static Reviews feed + a Feed block on the home page.

A fresh instance now ships a worked example of the static `reviews` feed (FEEDS-03a/c):
the home row gets a `reviews` binding (first-party testimonials, no import) and a Feed
(media) block that renders them as the bespoke review-card gallery + schema.org `Review`
JSON-LD. Same "seed a real, editable starter, not lorem" idiom as the home/about/services
rows — the client edits the copy or deletes the block through /workbench.

The reviews are first-party (author + rating + text + date only): no `image_url` (the card
falls back to initials) and no `source_url` (no external "Source" link), so the seed is
self-contained — it depends on no external image host and links nowhere that could 404.
Importing real Google reviews (with photos + source links) is the author's job later.

The gallery heading ("What clients say") is the feed binding's own `title`, rendered by
renderReviewsBlock — so there is no separate hand-authored heading/paragraph section.

Non-destructive: `blocks` is APPENDED to (jsonb `||`), not overwritten, so a home page
already customised past migration 0017 keeps its content — the gallery lands after
whatever is there. `feeds` is set (empty on a fresh scaffold).

Seed runs only on the migration (Postgres/Docker) path, not the SQLite create_all test
DB — tests that need this feed create it. Reversibility (DOD-1): downgrade removes the
appended media block (jsonb `- -1`) and clears `feeds`. Scoped to is_home.
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "20260712_0028"
down_revision = "20260710_0027"
branch_labels = None
depends_on = None


# One static reviews binding — first-party testimonials in the JHC creative-services
# voice. author_name / rating / text / published_at are the required fields (FEEDS-03b);
# image_url + source_url are deliberately omitted (initials avatar, no Source link).
_HOME_FEEDS = json.dumps(
    [
        {
            "name": "reviews",
            "kind": "static",
            "feed_type": "reviews",
            "title": "What clients say",
            "count": 5,
            "records": [
                {
                    "author_name": "Ada Whitfield",
                    "rating": 5,
                    "text": (
                        "They rebuilt our site by hand and it loads before you blink — "
                        "clear, fast, and unmistakably ours. The whole thing felt bespoke."
                    ),
                    "published_at": "2026-03-11T00:00:00Z",
                },
                {
                    "author_name": "Marcus Bell",
                    "rating": 5,
                    "text": (
                        "The brand work finally made us look like the company we actually "
                        "are. People notice, and they say so."
                    ),
                    "published_at": "2026-02-02T00:00:00Z",
                },
                {
                    "author_name": "Lena Ortiz",
                    "rating": 4,
                    "text": (
                        "Thoughtful, honest, and quick to answer. The content structure "
                        "alone doubled the traffic we get from search."
                    ),
                    "published_at": "2026-01-20T00:00:00Z",
                },
            ],
        }
    ]
)

# One block appended to the home body: the Feed (media) block that renders the reviews
# gallery. Its heading ("What clients say") comes from the feed binding's own `title`
# (rendered by renderReviewsBlock), so there is no separate hand-authored heading section.
_HOME_BLOCKS_APPEND = json.dumps([{"type": "media", "feed_name": "reviews", "count": 5}])


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE pages SET feeds = CAST(:feeds AS JSONB), "
            "blocks = blocks || CAST(:blocks AS JSONB) WHERE is_home IS TRUE"
        ).bindparams(feeds=_HOME_FEEDS, blocks=_HOME_BLOCKS_APPEND)
    )


def downgrade() -> None:
    # Remove the appended media block (jsonb `- -1` deletes the last element) and clear
    # the reviews binding — restoring the pre-0028 home body.
    op.execute(
        sa.text(
            "UPDATE pages SET feeds = CAST('[]' AS JSONB), "
            "blocks = blocks - -1 WHERE is_home IS TRUE"
        )
    )
