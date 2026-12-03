"""BACKLOG-0011 #1 (Jony's S1) — remove the three invented reviews migration 0028 seeded.

Migration 0028 (FEEDS-03, 2026-07-12) seeded a static `reviews` feed on every instance:
three 5-star-ish testimonials from people who do not exist ("Ada Whitfield", "Marcus
Bell", "Lena Ortiz"), titled "What clients say". BIND-01 (0043) copied it up into the
site registry, so every cold scaffold hands a paying client a feed of fabricated
customer reviews, presented as their own and ONE placement away from publishing as
schema.org `Review` JSON-LD. John, 2026-09-23: "we can remove those everywhere."

WHAT THIS MIGRATION REMOVES, and nothing more:

1. From `site_settings.feeds` and every `pages.feeds` (the inert pre-BIND-01 copy): each
   review record that matches a seeded one EXACTLY (author_name + rating + text). A
   record a client edited, and every record a client added, is not a seeded record and
   stays.
2. The `reviews` binding itself, only when it is left with no records AND no page places
   it. A binding a page still names is kept, empty, so the page renders the honest empty
   rather than an unresolved-binding notice (BACKLOG-0057).

Order matters: new instances still run 0028 and then this, so the net seed is nothing.
0028 is not edited. It has run on every live database, and history stays as it ran.

Reversibility (DOD-1): `downgrade()` is deliberately a no-op. Restoring the removed rows
would re-publish invented testimonials, which is the defect. The rows are recorded verbatim
in 0028 for anyone who needs to see what was there.
"""

from __future__ import annotations

import json
from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "20260923_0052"
down_revision = "20260921_0051"
branch_labels = None
depends_on = None

_BINDING_NAME = "reviews"

# The three records 0028 seeded, keyed on what makes a record THAT record. `id` is not in
# the key: 0050 minted a random id per instance.
_SEEDED: frozenset[tuple[str, int, str]] = frozenset(
    {
        (
            "Ada Whitfield",
            5,
            "They rebuilt our site by hand and it loads before you blink — "
            "clear, fast, and unmistakably ours. The whole thing felt bespoke.",
        ),
        (
            "Marcus Bell",
            5,
            "The brand work finally made us look like the company we actually "
            "are. People notice, and they say so.",
        ),
        (
            "Lena Ortiz",
            4,
            "Thoughtful, honest, and quick to answer. The content structure "
            "alone doubled the traffic we get from search.",
        ),
    }
)


def _is_seeded(record: Any) -> bool:
    if not isinstance(record, dict):
        return False
    key = (record.get("author_name"), record.get("rating"), record.get("text"))
    return key in _SEEDED


def strip_seeded_reviews(feeds: Any, referenced: set[str]) -> tuple[list[Any], int]:
    """Return `feeds` without the seeded records, and how many were removed.

    Pure, so the rule is tested directly (tests/test_remove_seeded_reviews_migration.py).
    Any binding keeps its records unless they are seeded. The `reviews` binding goes only
    when it is empty afterwards and `referenced` does not name it.
    """
    if not isinstance(feeds, list):
        return feeds, 0
    out: list[Any] = []
    removed = 0
    for binding in feeds:
        records = binding.get("records") if isinstance(binding, dict) else None
        if not isinstance(records, list):
            out.append(binding)
            continue
        kept = [r for r in records if not _is_seeded(r)]
        dropped = len(records) - len(kept)
        removed += dropped
        if dropped == 0:
            out.append(binding)
            continue
        if not kept and binding.get("name") == _BINDING_NAME and _BINDING_NAME not in referenced:
            continue
        out.append({**binding, "records": kept})
    return out, removed


def _referenced_feed_names(conn: sa.engine.Connection) -> set[str]:
    # Conservative on purpose: a name that appears as a block's feed_name, or anywhere in a
    # page's code-mode html (a feed loop token), counts as placed. A false "placed" only
    # keeps an empty binding, which is harmless.
    names: set[str] = set()
    # CAST(... AS TEXT), not `::text`: the same on Postgres, and also valid on SQLite (0304).
    rows = conn.execute(sa.text("SELECT CAST(blocks AS TEXT), coalesce(html, '') FROM pages")).all()
    for blocks_text, html in rows:
        if f'"feed_name": "{_BINDING_NAME}"' in (blocks_text or "") or _BINDING_NAME in html:
            names.add(_BINDING_NAME)
    return names


def _parsed(feeds: Any) -> Any:
    # A jsonb value arrives decoded on Postgres and as its JSON text on SQLite (the import path's
    # test suite, BACKLOG-0304).
    return json.loads(feeds) if isinstance(feeds, str) else feeds


def data_step(conn: sa.engine.Connection) -> int:
    """The removal, as a data step the importer also runs on imported rows (BACKLOG-0304).

    Convergent: it matches the three invented records exactly, and nobody writes those on
    purpose, so rows from any source version end the same. Returns the rows it rewrote.
    """
    pg = conn.dialect.name == "postgresql"
    update_site = (
        "UPDATE site_settings SET feeds = CAST(:f AS JSONB) WHERE id = :id"
        if pg
        else "UPDATE site_settings SET feeds = :f WHERE id = :id"
    )
    update_page = (
        "UPDATE pages SET feeds = CAST(:f AS JSONB) WHERE id = :id"
        if pg
        else "UPDATE pages SET feeds = :f WHERE id = :id"
    )
    referenced = _referenced_feed_names(conn)
    total = 0
    changed = 0

    site = conn.execute(sa.text("SELECT id, feeds FROM site_settings")).all()
    for row_id, feeds in site:
        new, removed = strip_seeded_reviews(_parsed(feeds), referenced)
        if removed:
            total += removed
            changed += 1
            conn.execute(
                sa.text(update_site),
                {"f": json.dumps(new), "id": row_id},
            )

    pages = conn.execute(
        sa.text(
            "SELECT id, feeds FROM pages WHERE CAST(feeds AS TEXT) LIKE '%Ada Whitfield%' "
            "OR CAST(feeds AS TEXT) LIKE '%Marcus Bell%' OR CAST(feeds AS TEXT) LIKE '%Lena Ortiz%'"
        )
    ).all()
    for row_id, feeds in pages:
        # pages.feeds is inert since BIND-01; referenced={} so an emptied copy goes too.
        new, removed = strip_seeded_reviews(_parsed(feeds), set())
        if removed:
            total += removed
            changed += 1
            conn.execute(
                sa.text(update_page),
                {"f": json.dumps(new), "id": row_id},
            )

    print(f"[0052] removed {total} seeded review record(s) (0028's invented testimonials)")
    return changed


def upgrade() -> None:
    data_step(op.get_bind())


def downgrade() -> None:
    # Deliberately a no-op — see the module docstring. Re-inserting invented reviews is the
    # defect this migration exists to remove.
    pass
