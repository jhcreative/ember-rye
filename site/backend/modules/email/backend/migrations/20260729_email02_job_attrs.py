"""Email-sync module — carry the consumer's merge fields on the mirror job (ECOM-FRESH-M1a2).

Revision ID: 20260729_email02
Revises: 20260724_email01
Create Date: 2026-07-29

WHY THIS EXISTS. `ConsentInput.attrs` (a small flat map of merge fields — first name, source)
was accepted at the seam from F2a but had nowhere to live: `enqueue_mirror` dropped it and
`process_job` passed `attrs={}` to the provider. That was an honest deferral while no adapter
consumed it. The Kit adapter (M1a) does consume it, so the column lands now.

`attrs` on the JOB, not the consent row, deliberately: the consent record is a legal
proof-of-consent artifact whose fields are fixed by ADR-0056 §5, and merge fields are not part
of what the user consented to — they are payload for the outbound push. Keeping them on the job
means they are evicted with the job's lifecycle rather than retained on the consent proof
(which outlives it).

PII NOTE (ADR-0056 §2 — the local rows are a floor, not a customer database). A merge field can
be personal data (`first_name` is). Storing it locally is unavoidable if we are to send it, and
it stays minimal by contract: the seam documents `attrs` as a SMALL, FLAT map of NON-SENSITIVE
merge fields, and the adapter drops keys the provider does not model rather than forwarding
anything handed to it. This column widens the local PII floor by exactly the fields a consumer
chose to send — no more — and it inherits the same tenant scoping and retention as the job.

JSON, not JSONB: the column is written once and read once by key at push time. It is never
queried, filtered, or indexed on, so JSONB's GIN-indexable representation would buy nothing
(and the table is SQLite-testable, where the distinction does not exist). If a future story
needs to query inside it, that story adds JSONB + an index with a reason.

NOT NULL with a server default of `{}` so every pre-existing job reads as "no merge fields"
rather than NULL — the push path then never branches on None.

Reversibility (DOD-1): downgrade drops the column. Lossless for the mirror's own state machine;
merge fields for un-pushed jobs are discarded, which is why it is not a routine rollback.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20260729_email02"
down_revision = "20260724_email01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mod_email_mirror_job",
        sa.Column(
            "attrs",
            sa.JSON(),
            nullable=False,
            server_default=sa.text("'{}'"),
        ),
    )


def downgrade() -> None:
    op.drop_column("mod_email_mirror_job", "attrs")
