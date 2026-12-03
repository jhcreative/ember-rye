"""GA measurement ID — the Commerce tab's third integration field (GA-01).

Revision ID: 20260826_0044
Revises: 20260817_0043
Create Date: 2026-08-26

Adds `site_settings.ga_measurement_id`, nullable, no default. NOT a secret (it identifies
a GA4 property, the same trust level as the site's own domain) so — unlike the email
module's provider keys — it needs no AEAD encryption and no credential-vault machinery,
just a plain column, the same pattern `contact_email` / `site_timezone` already use.

NULLABLE, no default. A fresh instance has GA unconfigured, and null is the ONLY state in
which the public render path may emit no gtag script at all (GA-02) — a default of "" would
blur that signal. Shape validation (`^G-[A-Z0-9]{10}$`) lives at the API edge
(schemas/site_settings.py), same split as site_timezone's IANA-name check.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260826_0044"
down_revision = "20260817_0043"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("site_settings", sa.Column("ga_measurement_id", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("site_settings", "ga_measurement_id")
