"""BACKLOG-0291: activate every account that has completed a password reset.

`accept_password_reset` never wrote `status = 'active'`, so every account provisioned through
ADR-0027 still reads "inactive" after its owner set a password and signed in. A password hash can
only have come from a completed reset (or the bootstrap), so an inactive row that holds one is an
active account recorded wrong. This repairs those rows through the normal deploy: no hand-edit of
a production row.

BACKLOG-0304: the backfill is this module's `data_step`, so the importer runs it again on the rows a
deploy's import writes. On rockstarblends.com it ran over an empty database and the `--replace`
import then restored `inactive` (0291 AC-3). See `core/portability/data_steps.py` and ADR-0109.

Downgrade is a no-op on purpose: the old state was wrong, and after the upgrade the rows it would
restore can't be told apart from accounts that activated legitimately.

Revision ID: 20260930_0061
Revises: 20260930_0060
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260930_0061"
down_revision = "20260930_0060"
branch_labels = None
depends_on = None

BACKFILL_SQL = (
    "UPDATE users SET status = 'active' WHERE status = 'inactive' AND password_hash IS NOT NULL"
)


def data_step(conn: sa.engine.Connection) -> int:
    """Idempotent and convergent: no code path writes a hash onto an account it leaves inactive."""
    return conn.execute(sa.text(BACKFILL_SQL)).rowcount


def upgrade() -> None:
    data_step(op.get_bind())


def downgrade() -> None:
    """No-op: see the module docstring."""
