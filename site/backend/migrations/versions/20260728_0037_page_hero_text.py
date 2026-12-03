"""HERO-02 — add `pages.hero_text` (the Hero Text layout's authored composition).

Revision ID: 20260728_0037
Revises: 20260727_0036
Create Date: 2026-07-28

Adds the composition the third hero layout renders:

  - `hero_text` jsonb NULL — five optional slots (eyebrow, headline, body, cta, code),
    validated at the API edge by `schemas/hero.HeroText` (extra="forbid"). The column
    is an opaque jsonb document, the same storage posture as `blocks` / `galleries` /
    `feeds`.

`hero_layout` already admits `'text_hero'` — migration 0016 wrote the three-value CHECK
`hero_layout IN ('image_hero','text_hero','simple_text')` on day one and only
`image_hero` was ever built. So this migration adds NO constraint and changes NO
existing column: the enum value has been legal (and unreachable) for a month.

NULL, not `'{}'::jsonb`, and no server default. NULL reads "no hero copy authored",
which is the honest empty (PQ-21) — an all-blank composition prunes to NULL on both
sides of the wire rather than storing five empty strings that would read as authored
content. Every existing row backfills to NULL and no page needs re-authoring; a page
whose layout is not `text_hero` simply carries NULL here.

A `text_hero` page's optional BACKGROUND image reuses the existing `hero_media_id` +
`hero_focal_x/y` columns rather than adding its own reference — one media pointer for
both hero layouts, so the two can never disagree about which image a page uses.

CORE migration — ships in every instance regardless of installed modules (a hero layout
is a core page capability). Under ADR-0038 this forces no module rebase: a module
migration is its own branch root and declares only the specific core revisions it
references via `depends_on`, never the moving core head.

MERGE NOTE, RESOLVED (2026-07-28): this rev was authored against `20260726_0035`, in
parallel with `feat/blog-harden`'s `20260727_0036_page_published_at` off the same parent.
Two revisions sharing a `down_revision` is an Alembic BRANCH, and `alembic upgrade head`
fails with "multiple heads" once both land. PR #82 merged first, so — as its docstring
said it would — this branch re-pointed: `down_revision` is now `20260727_0036`, and the
chain is linear again with a single head. Recorded rather than silently fixed, because a
clean `git rebase` does NOT surface this: the two files never touch the same line, so
there is no conflict to resolve and nothing fails until a migration actually runs.

Reversibility (DOD-1): downgrade drops the column. The only data lost is the authored
hero copy for `text_hero` pages, re-establishable through the editor; no page content,
hero image, media library row, or `hero_layout` value is touched. Free-form nullable
jsonb, no CHECK — the Pydantic model is the shape gate at the edge, exactly as it is
for `blocks`, and the column deliberately stays opaque to Postgres.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260728_0037"
down_revision = "20260727_0036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable with no server default — existing rows have no hero copy, and NULL is
    # the value that says so. Unlike blocks/galleries/feeds (lists, where '[]' is the
    # honest empty and a default costs nothing), an empty OBJECT here would be
    # indistinguishable from an authored-but-blank hero.
    op.add_column("pages", sa.Column("hero_text", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("pages", "hero_text")
