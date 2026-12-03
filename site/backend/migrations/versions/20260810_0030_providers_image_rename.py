"""Providers module — rename `logo_media_id` → `image_media_id` (John, 2026-08-10).

Revision ID: 20260810_0030
Revises: 20260711_0029
Create Date: 2026-08-10

MODULE-OWNED migration (ADR-0029 §2, ADR-0038), the module's FOURTH, chaining onto the
region-vocab migration (0029) and staying on the `providers` branch. It touches only its
own `mod_providers_provider` table, so it declares no `depends_on`; the module head
advances to this revision.

WHY. The module was built as a BUSINESS directory — the column held a company mark, and
"logo" was the honest name for it. As of 2026-08-10 it is a PEOPLE directory (amends
ADR-0029): the field holds a practitioner's portrait, rendered 250–300px tall as the
subject of the card rather than a 48px chip beside the name. "Logo" then appears in the
admin label an author reads, in the JSON payload a developer reads, and in the TypeScript
interface — three places where it now says the wrong thing. Renaming was cheaper than
carrying that: there are two installs.

A RENAME, NOT add-and-backfill. `ALTER TABLE ... RENAME COLUMN` preserves the values, the
NOT NULL/nullable state, and — the part worth being careful about — the existing FOREIGN
KEY to `media.id` with its `ON DELETE SET NULL`, because PostgreSQL renames the column in
place and leaves the constraint attached. No data moves, so there is no window in which a
provider's portrait is unreferenced, and no backfill to get wrong.

REVERSIBILITY is exact: downgrade renames it back. Nothing is dropped in either direction,
which is what makes this safe to run against a live instance holding real portraits.

Note the FK CONSTRAINT NAME is untouched and still reads `..._logo_media_id_fkey`. That is
deliberate — renaming a constraint is a second, riskier operation with no functional
benefit, and a constraint name is not a surface anybody reads. Flagged here so the next
person who greps for "logo" and finds it in `\\d mod_providers_provider` knows it is
expected rather than a missed spot.
"""

from __future__ import annotations

from alembic import op

revision = "20260810_0030"
down_revision = "20260711_0029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column(
        "mod_providers_provider",
        "logo_media_id",
        new_column_name="image_media_id",
    )


def downgrade() -> None:
    op.alter_column(
        "mod_providers_provider",
        "image_media_id",
        new_column_name="logo_media_id",
    )
