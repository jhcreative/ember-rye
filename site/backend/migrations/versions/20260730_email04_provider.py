"""Email-sync module — the site's active ESP (EMAIL-F2d).

Revision ID: 20260730_email04
Revises: 20260729_email03
Create Date: 2026-07-30

WHY. email03 stored WHICH LIST a signup goes to but not WHICH PROVIDER, because there was only
one — the router pinned `_PROVIDER = "kit"` as a module constant. With a second ESP the
destination is a pair, and half a destination is worse than none: a Kit form id is not an
address at Mailchimp, it is a *different id that may well exist there*.

NULLABLE, AND NO DEFAULT FOR NEW SITES. A server_default would pick a third party for the site
owner and then quietly ship their subscribers' addresses to it. Absent is the honest state, and
the signup route refuses on it exactly as it already refuses a missing list.

THE BACKFILL IS NOT A DEFAULT. Existing rows are set to 'kit' because they ARE Kit — every row
that can exist at this revision was written by a build in which Kit was the only provider. That
is a statement of fact about stored data, not a policy about future rows, which is why it is a
one-shot UPDATE rather than a column default.

Reversibility: downgrade drops the column. Configuration, not a consent record — the mirror
jobs and consent rows carry their own provider, so a rollback loses only the site's selection
and the operator re-picks. No audit history is destroyed.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260730_email04"
down_revision = "20260729_email03"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mod_email_config", sa.Column("provider", sa.String(), nullable=True))
    # Every pre-existing row is a Kit configuration by construction — see the module docstring.
    # Scoped to rows that actually have a list configured AND no provider, so it can never
    # invent a selection for a row that was sitting unconfigured.
    op.execute(
        sa.text(
            "UPDATE mod_email_config SET provider = 'kit' "
            "WHERE provider IS NULL AND default_list_ref IS NOT NULL"
        )
    )


def downgrade() -> None:
    op.drop_column("mod_email_config", "provider")
