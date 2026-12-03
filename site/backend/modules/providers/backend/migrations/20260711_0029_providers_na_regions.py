"""Providers module — extend the region vocab to PR + Canadian provinces (John, 2026-07-11).

Revision ID: 20260711_0029
Revises: 20260711_0028
Create Date: 2026-07-11

MODULE-OWNED migration (ADR-0029 §2, ADR-0038), the module's THIRD, chaining onto the
placement join migration (0028) and staying on the `providers` branch. It touches only
its own `mod_providers_region` table (no core reference), so it declares no `depends_on`;
the module head advances to this revision.

0023 seeded the 50 US states + DC. This adds **Puerto Rico + the 10 Canadian provinces**
so the module's `region` vocab matches the shared StatesSelect / na-regions list the
Providers form and the site-config Contact field both use — the bounded North-American
set (no long US-territory names, no Canadian territories, no international). Keep this in
lockstep with `templates/frontend-react/app/lib/na-regions.ts`.

Read-only vocab still (no CRUD). Reversibility: downgrade removes exactly the codes it
added (leaves the 0023 states intact).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260711_0029"
down_revision = "20260711_0028"
branch_labels = None
depends_on = None

# Puerto Rico + the 10 Canadian provinces (territories deliberately excluded).
_REGIONS: tuple[tuple[str, str], ...] = (
    ("PR", "Puerto Rico"),
    ("AB", "Alberta"),
    ("BC", "British Columbia"),
    ("MB", "Manitoba"),
    ("NB", "New Brunswick"),
    ("NL", "Newfoundland and Labrador"),
    ("NS", "Nova Scotia"),
    ("ON", "Ontario"),
    ("PE", "Prince Edward Island"),
    ("QC", "Quebec"),
    ("SK", "Saskatchewan"),
)


def upgrade() -> None:
    region_table = sa.table(
        "mod_providers_region",
        sa.column("code", sa.String),
        sa.column("name", sa.String),
    )
    op.bulk_insert(
        region_table,
        [{"code": code, "name": name} for code, name in _REGIONS],
    )


def downgrade() -> None:
    codes = ", ".join(f"'{code}'" for code, _ in _REGIONS)
    op.execute(sa.text(f"DELETE FROM mod_providers_region WHERE code IN ({codes})"))
