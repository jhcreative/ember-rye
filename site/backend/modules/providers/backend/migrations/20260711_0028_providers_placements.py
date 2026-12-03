"""Providers module — add the provider↔core-tag placement join (MOD-03, ADR-0034).

Revision ID: 20260711_0028
Revises: 20260702_0023
Create Date: 2026-07-11

MODULE-OWNED migration (ADR-0029 §2, ADR-0038), the module's SECOND migration. It
chains onto the module's own first migration (`20260702_0023`, the providers branch
root), staying entirely on the `providers` branch — it never touches the core chain.
The module head advances 0023 → this revision.

Because this table FKs to core `tags` (below) and the providers branch no longer
inherits the whole core chain via a core-head down_revision (ADR-0038), this migration
declares `depends_on = "20260601_0004"` (tags) so `alembic upgrade heads` is guaranteed
to create the core `tags` table before this join.

Creates the ONE new table this story needs: `mod_providers_provider_tag`, the join
that places a provider into a core Page Tag (a "placement" — where the provider
PUBLISHES, distinct from its service/region facets which are what it IS, ADR-0034).

Isolation (ADR-0029): the table is `mod_providers_`-prefixed (drops with the module),
and its `tag_id` FKs OUT to the core `tags` table — the sanctioned cross-reference
pattern (like `logo_media_id → media`), NOT a column added to `tags` and NOT a
revision written into the core chain. Both FKs ON DELETE CASCADE: deleting a provider
or a core tag removes the binding and orphans neither side.

Reversibility (DOD-1): downgrade drops the single table. 0023's own tables are
untouched — a downgrade past THIS revision leaves a working MOD-01 instance.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20260711_0028"
down_revision = "20260702_0023"
branch_labels = None
depends_on = "20260601_0004"  # core tags — the placement join FKs to tags.id (ADR-0038)


def upgrade() -> None:
    op.create_table(
        "mod_providers_provider_tag",
        sa.Column(
            "provider_id",
            UUID(as_uuid=True),
            sa.ForeignKey("mod_providers_provider.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "tag_id",
            UUID(as_uuid=True),
            # FK OUT to the core tags table (ADR-0029-permitted cross-reference).
            sa.ForeignKey("tags.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )


def downgrade() -> None:
    op.drop_table("mod_providers_provider_tag")
