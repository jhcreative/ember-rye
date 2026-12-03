"""BLOCKS-01 / ADR-0023 — add `pages.blocks` jsonb + `pages.content_mode` discriminator.

Revision ID: 20260622_0014
Revises: 20260618_0013
Create Date: 2026-06-22

Adds the Blocks content model's two storage primitives to `pages`, additively and
reversibly — WITHOUT changing the behavior of a single existing page (every current
page is Code/html today and stays byte-for-byte identical after upgrade):

  - `blocks` jsonb NOT NULL DEFAULT '[]'::jsonb — the page's Blocks-mode ordered
    typed stack (Section/Image/Media/Code), shape-enforced at the API edge by
    schemas/blocks.PageBlock; an opaque jsonb document at the DB layer, the same
    posture as `galleries`/`feeds`. Mirror of migration 0012 (page_galleries):
    NOT NULL with a server default backfills every existing row with `[]` cleanly —
    no data-migration step — and inserts that omit the column still satisfy NOT NULL.

  - `content_mode` text NOT NULL DEFAULT 'code' — the Code-vs-Blocks exclusivity
    discriminator (ADR-0023 Decision 4). Added with the 'code' default (NOT NULL-safe
    for any concurrent insert) and then EXPLICITLY backfilled to 'code' for every
    existing row — the self-documenting backfill, exactly as migration 0013 did for
    `layout='child'`. Every existing page is therefore Code mode with an empty blocks
    list: today's behavior, exactly. A page becomes Blocks mode only when an operator
    flips the toggle. A CHECK constraint `content_mode IN ('code','blocks')` is the
    DB-layer backstop (Orly's standard: invariants in the database, not only the app —
    mirroring the `status`/`layout` CHECKs from migrations 0006/0013).

Reversibility (DOD-1 / AC-6): `downgrade` drops the CHECK and both columns. NO Code-mode
page content is touched (html/js/scss are untouched). The only data lost is any Blocks
authoring — and a page authored in Blocks mode retains its last system-compiled `html`
(ADR-0023 Decision 4), so a downgrade degrades it to that last compiled render rather
than blanking it: an honest, lossy-but-not-catastrophic rollback.

This is the same one-small-additive-migration story shipped four times now
(page_feeds 0007, page_galleries 0012, page_layout_search_phrase 0013). No new table,
no relational model, no row-by-row content backfill, no backfill risk. Single alembic
head (down_revision = the prior head 0013).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260622_0014"
down_revision = "20260618_0013"
branch_labels = None
depends_on = None

_CONTENT_MODE_CHECK = "pages_content_mode_valid"


def upgrade() -> None:
    # 1. blocks — jsonb NOT NULL DEFAULT '[]'. The server default backfills every
    #    existing row with an empty stack; no data-migration step (mirror of 0012).
    op.add_column(
        "pages",
        sa.Column(
            "blocks",
            JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )

    # 2. content_mode — text NOT NULL DEFAULT 'code'. Added with the 'code' default
    #    (NOT NULL-safe for any concurrent insert), then explicitly backfilled to
    #    'code' for every existing row. The default already covers them; the UPDATE
    #    makes the backfill intent unambiguous and self-documenting (mirror of 0013):
    #    every pre-existing page is Code mode — i.e. byte-for-byte today's behavior.
    op.add_column(
        "pages",
        sa.Column(
            "content_mode",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'code'"),
        ),
    )
    op.execute(sa.text("UPDATE pages SET content_mode = 'code'"))

    # 3. DB-layer backstop on the content_mode value set (the app also validates).
    #    Orly's invariants-in-the-DB standard — mirrors the status/layout CHECKs.
    op.create_check_constraint(
        _CONTENT_MODE_CHECK,
        "pages",
        "content_mode IN ('code', 'blocks')",
    )


def downgrade() -> None:
    op.drop_constraint(_CONTENT_MODE_CHECK, "pages", type_="check")
    op.drop_column("pages", "content_mode")
    op.drop_column("pages", "blocks")
