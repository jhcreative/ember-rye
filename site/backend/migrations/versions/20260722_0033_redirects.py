"""REDIRECTS-01 — redirects: the data-driven 301 map (B-4 URL preservation).

Revision ID: 20260722_0033
Revises: 20260720_0032
Create Date: 2026-07-22

Creates:
  - `redirects` — id (uuid pk), old_path (text NOT NULL UNIQUE — the upsert key;
    stored normalized: leading `/`, no trailing slash), new_path (text NOT NULL —
    relative site path only; the open-redirect/chain/header-injection rejections
    live at the write boundary, see schemas/redirects.py), created_at / updated_at
    (timestamptz). Unique index on old_path is the lookup path (the resolve
    endpoint is consulted only where a public request would otherwise 404, so this
    read is off the hot path by construction — AC-R1.03).

First consumer: the ECOM-M1 BigCommerce importer emits its old→new map into this
table via the bulk upsert (AC-M1.10 / AC-R1.06) so every migrated product's flat
BigCommerce URL 301s to /shop/<slug> (AC-M1.09).

CORE migration — ships in every instance regardless of installed modules (redirects
are a core capability, not an ecom-module surface), and it advances the core head
from 0032 to this rev. Under ADR-0038 this forces no module rebase.

Reversibility (DOD-1): downgrade drops the table + index. The redirect map is
importer-emitted data (AC-M1.10) and is regenerable by re-running the importer, so
a downgrade loses nothing irrecoverable.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260722_0033"
down_revision = "20260720_0032"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "redirects",
        sa.Column(
            "id",
            UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("old_path", sa.String(), nullable=False),
        sa.Column("new_path", sa.String(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.create_index("ix_redirects_old_path", "redirects", ["old_path"], unique=True)
    op.create_index("ix_redirects_new_path", "redirects", ["new_path"])


def downgrade() -> None:
    op.drop_index("ix_redirects_new_path", table_name="redirects")
    op.drop_index("ix_redirects_old_path", table_name="redirects")
    op.drop_table("redirects")
