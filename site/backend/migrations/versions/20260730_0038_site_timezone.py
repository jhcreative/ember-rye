"""Site timezone — the one core addition ECOM-FRESH-M2e needs (ADR-0058 §4).

Revision ID: 20260730_0038
Revises: 20260728_0037
Create Date: 2026-07-30

WHY CORE AND NOT THE ECOM MODULE. An event sellable stores `starts_at` as a
`timestamptz` — an absolute instant. Rendering "7pm" requires knowing *whose* 7pm, and
core has carried a full postal address with no timezone since the beginning. Without
this, a 7pm Pacific class renders as "2am" to a UTC-clocked server and its
`Event.startDate` JSON-LD is off by the offset.

A timezone is a SITE-level fact, not a commerce concept — a single-location business has
one, and any future scheduling surface (events, opening hours, a booking calendar, a
publish-at) needs the same value. Putting it in core keeps ADR-0047 intact: core names no
module, and the module reads a setting that would exist even if ecom were never installed.

NULLABLE, with no default. A NOT NULL default of 'UTC' would be a LIE for every existing
instance — it would assert a timezone nobody chose, and an event authored as 7pm would
silently render at the wrong hour with no signal that anything was unset. Null means "not
configured", the renderer says so plainly (AC-M2e.07), and the operator is asked once.

The value is an IANA name ('America/Los_Angeles'), not an offset: an offset cannot express
DST, so a site that sets '-08:00' in January is wrong from March. Validation is app-side
(the zone list is a system database, not something a CHECK can hold).
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260730_0038"
down_revision = "20260728_0037"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("site_timezone", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "site_timezone")
