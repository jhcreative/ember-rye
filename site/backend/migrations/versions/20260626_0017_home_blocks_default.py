"""Seed the home row in BLOCKS mode — blocks is the default, always (John, 2026-06-26).

The home row is bootstrapped by migration 0001 in the legacy CODE mode and backfilled
to 'code' by 0014 — leaving it the lone code-mode page on a fresh scaffold. Blocks is
the product's default authoring surface (0015); home should not be the exception. This
flips the home row to 'blocks' and authors a minimal default Section so it is a valid,
publishable Blocks page (h2 + p) even on an instance that never runs the test seed.

The stored `html` is left as-is — in Blocks mode it is only the render cache (the
frontend rebuilds the body from `blocks`), so its staleness is inert.

Reversibility (DOD-1): downgrade returns the home row to code mode with an empty
blocks list. No other rows are touched (scoped to is_home).
"""

from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "20260626_0017"
down_revision = "20260626_0016"
branch_labels = None
depends_on = None

# A minimal valid Blocks home: one Section (h2 + a paragraph). Mirrors the placeholder
# copy the code-mode seed used, so an unseeded instance keeps real default content.
_HOME_BLOCKS = json.dumps(
    [
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Welcome"}]},
            "content": [
                {
                    "type": "p",
                    "inlines": [
                        {"text": "This is the seeded home page. Edit it through /workbench."}
                    ],
                }
            ],
        }
    ]
)


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE pages SET content_mode = 'blocks', blocks = CAST(:b AS JSONB) "
            "WHERE is_home IS TRUE"
        ).bindparams(b=_HOME_BLOCKS)
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE pages SET content_mode = 'code', blocks = CAST('[]' AS JSONB) "
            "WHERE is_home IS TRUE"
        )
    )
