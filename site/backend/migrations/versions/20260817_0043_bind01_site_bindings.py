"""BIND-01 — feeds and galleries become site-level bindings.

Revision ID: 20260817_0043
Revises: 20260812_0042
Create Date: 2026-08-17

John, 2026-08-17: feeds and galleries were page-scoped (`pages.feeds` / `pages.galleries`) —
one config per page, invisible to every other page. His call: configure once, place on any
page, the way a media item already works (upload once, reference by `media_id` from
anywhere). No page-specific version survives except PLACEMENT — a page still names which
binding it shows (an Image block's `gallery_name`, a feed's loop token); it just no longer
owns a private copy of the binding itself.

WHAT THIS MIGRATION DOES.

1. Adds `site_settings.feeds` / `site_settings.galleries` — jsonb NOT NULL DEFAULT '[]',
   same shape and posture as `site_settings.social_links` (20260709_0026) and
   `pages.galleries` (20260616_0012): opaque jsonb at the DB layer, validated at the API
   edge by the EXISTING FeedBinding/GalleryBinding schemas (schemas/feeds.py,
   schemas/galleries.py — unchanged, only the container moved).

2. COPIES every existing page-level binding up into the new site-level lists. This is a
   real client-data concern, not a formality: a live instance may have real feeds/galleries
   sitting on real pages right now, and this migration is the only chance to carry them
   forward without an author having to notice they vanished and manually recreate them.

3. DEDUPES by name across the whole site. Two different pages could each have had a feed
   or gallery named "reviews" — harmless while page-scoped (each page only ever saw its
   own), a real collision once there is one shared registry a name is looked up against
   globally. Resolved by AUTO-SUFFIX (the second "reviews" becomes "reviews-2", the third
   "reviews-3", ...) rather than silently dropping one — printed to the migration's own
   stdout as a report naming every collision it resolved, so an operator running this on a
   live instance sees exactly what changed rather than discovering it later.

4. Does NOT touch `pages.feeds` / `pages.galleries`. Left exactly as they were — nothing in
   the application reads them anymore once this migration and its accompanying code land
   (routers/integrations.py, render-page.server.ts), so they become inert, unread data
   rather than active storage. Deliberately NOT cleared: leaving the original bytes in
   place is both the safest choice (a real backup of the pre-migration state, sitting right
   there, costs nothing) and what makes `downgrade()` below fully, honestly reversible —
   see the note there.

Reversibility (DOD-1): `downgrade()` drops the two new columns. Because `pages.feeds` /
`pages.galleries` were never modified by `upgrade()`, this is a COMPLETE, LOSSLESS rollback
— not a partial one that claims more than it delivers. The one thing downgrade does NOT do
is un-suffix a renamed collision inside the (now-dropped) site-level lists, because there is
nothing left to un-suffix once the columns are gone; the original per-page names are exactly
where they always were, in `pages.feeds` / `pages.galleries`, untouched.
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260817_0043"
down_revision = "20260812_0042"
branch_labels = None
depends_on = None


def _deduped_name(name: str, seen: set[str]) -> str:
    """`name`, or `name-2`/`name-3`/... if already taken. Mutates `seen`."""
    if name not in seen:
        seen.add(name)
        return name
    n = 2
    while f"{name}-{n}" in seen:
        n += 1
    candidate = f"{name}-{n}"
    seen.add(candidate)
    return candidate


def upgrade() -> None:
    op.add_column(
        "site_settings",
        sa.Column("feeds", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
    )
    op.add_column(
        "site_settings",
        sa.Column("galleries", JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
    )

    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT feeds, galleries FROM pages "
            "WHERE feeds != '[]'::jsonb OR galleries != '[]'::jsonb"
        )
    ).fetchall()

    site_feeds: list[dict] = []
    site_galleries: list[dict] = []
    feed_names: set[str] = set()
    gallery_names: set[str] = set()
    collisions: list[str] = []

    for page_feeds, page_galleries in rows:
        for binding in page_feeds or []:
            original = binding.get("name", "")
            deduped = _deduped_name(original, feed_names)
            if deduped != original:
                collisions.append(f"feed '{original}' -> '{deduped}'")
            site_feeds.append({**binding, "name": deduped})
        for binding in page_galleries or []:
            original = binding.get("name", "")
            deduped = _deduped_name(original, gallery_names)
            if deduped != original:
                collisions.append(f"gallery '{original}' -> '{deduped}'")
            site_galleries.append({**binding, "name": deduped})

    if site_feeds or site_galleries:
        # CAST(:x AS jsonb), not `:x::jsonb` — SQLAlchemy's `text()` bindparam parser reads
        # `:feeds` up to the immediately-adjacent `::`, and the leftover colon reaches
        # asyncpg literally (which uses `$1`-style params, not `:name`) as a raw, unparsed
        # `:` — "syntax error at or near ':'", the exact failure this construction avoids.
        conn.execute(
            sa.text(
                "UPDATE site_settings SET feeds = CAST(:feeds AS jsonb), "
                "galleries = CAST(:galleries AS jsonb) WHERE id = 1"
            ),
            {"feeds": json.dumps(site_feeds), "galleries": json.dumps(site_galleries)},
        )

    print(
        f"BIND-01: copied {len(site_feeds)} feed(s) and {len(site_galleries)} "
        f"gallery/galleries up to site_settings from {len(rows)} page(s) that had any."
    )
    if collisions:
        print("BIND-01: name collisions resolved by auto-suffix:")
        for c in collisions:
            print(f"  {c}")


def downgrade() -> None:
    op.drop_column("site_settings", "galleries")
    op.drop_column("site_settings", "feeds")
