"""Flip `pages.content_mode` server-default 'code' → 'blocks' (new pages default to Blocks).

Revision ID: 20260626_0015
Revises: 20260622_0014
Create Date: 2026-06-26

Blocks is now the PRIMARY authoring surface — the Editor opens new pages in the Blocks
stack, not the Code (html/js/scss) buffers. So a freshly created page should be Blocks
mode by default. This migration moves ONLY the column's default; nothing else changes:

  - `pages.content_mode` server_default flips from 'code' to 'blocks' (a Postgres
    `ALTER COLUMN ... SET DEFAULT`). After this, an INSERT that omits content_mode lands
    in Blocks mode — the new house style (John, 2026-06-26).

What this migration deliberately does NOT do (the narrow-change discipline of 0014):

  - It does NOT touch a single existing row. Every page authored before today keeps its
    stored content_mode byte-for-byte — Code-mode pages stay Code, Blocks-mode pages stay
    Blocks. A default only governs *future* inserts that omit the column; it never
    rewrites history. (Contrast with 0014, which DID run a one-time backfill UPDATE — but
    that established the column's initial value for pre-existing rows; here the column is
    long since populated, so any UPDATE would be a destructive mode-flip we must not do.)

  - It does NOT drop or recreate the CHECK constraint `content_mode IN ('code','blocks')`
    from 0014. The value set is unchanged — both 'code' and 'blocks' remain legal — so the
    constraint already covers the new default. Touching it would be churn with no effect.

Reversibility (DOD-1): `downgrade` restores the original 'code' default. It too leaves all
rows untouched; only the default for future inserts reverts. Pure, symmetric, lossless —
no data is created or destroyed in either direction. Single alembic head
(down_revision = the prior head 0014).

Note on the application side: the ORM model `Page.content_mode` carries the matching
Python-side `default` (models/pages.py). The create path builds `Page(...)` WITHOUT
content_mode, so SQLAlchemy emits that model default in the INSERT — it, not the DB
server_default, is what a new page actually receives. Both are flipped together so the
DB-layer default and the ORM-layer default agree (no autogenerate drift, and the SQLite
test path reflects production behavior).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260626_0015"
down_revision = "20260622_0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ALTER COLUMN ... SET DEFAULT 'blocks'. sa.text() carries the SQL-literal quotes so
    # Postgres stores the string default 'blocks' (not the bareword identifier blocks).
    # existing_type/existing_nullable are passed only to keep the column's other
    # attributes explicit and unchanged — this statement touches the default and nothing
    # else, and no existing row is read or written.
    op.alter_column(
        "pages",
        "content_mode",
        existing_type=sa.Text(),
        existing_nullable=False,
        server_default=sa.text("'blocks'"),
    )


def downgrade() -> None:
    op.alter_column(
        "pages",
        "content_mode",
        existing_type=sa.Text(),
        existing_nullable=False,
        server_default=sa.text("'code'"),
    )
