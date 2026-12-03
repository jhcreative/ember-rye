"""Ecom module — the sellable's PITCH: the authored copy beside the cover (v0.9.83 item 2).

Revision ID: 20260920_ecom11
Revises: 20260917_ecom10
Create Date: 2026-09-20

WHAT IT IS. `sellable_ext.pitch` holds the fold copy — the words a buyer reads beside the
product's picture, above the price and the buy row. Stored as the Section CONTENT node list
(paragraphs with inline runs, bulleted lists, subheadings, CTAs — core's `SectionContentNode`
union, the same shape a Section's body already uses), so it is authored with the same prose
tool and rendered by the same renderer as every other paragraph on the site. No new format.

WHY A FIELD. ECOM-PDP-01 (2026-09-17) derived the fold copy from the page's LEAD Section:
core split that section into an "opening" shown beside the cover under a character budget and
a "remainder" rendered below. One authored block, two display places, a budget the author
could not see — John, 2026-09-20: "total anti-pattern. product pages should have a product
hero text dedicated block." This column is that block. Every Section now renders once, below,
in the author's order; the split retires.

Nullable: a sellable with no pitch renders its fold exactly as a pitchless one did — picture,
price, controls. Nothing is inferred from the body.

Reversibility (DOD-1): downgrade drops the column. What is lost is every author's pitch; the
page's Sections are core data and untouched.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260920_ecom11"
down_revision = "20260917_ecom10"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "sellable_ext",
        sa.Column("pitch", JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("sellable_ext", "pitch")
