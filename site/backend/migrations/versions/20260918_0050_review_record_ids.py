"""review record ids — every stored reviews record gets the `id` the schema always promised.

Revision ID: 20260918_0050
Revises: 20260917_0049
Create Date: 2026-09-18

`ReviewItem.id` has read "stable dedupe key; auto-generated if absent" since 03c, and nothing
generated it: every record a reviews import wrote is id-less, and only an on-site record
(given its submission's uuid at approval, ECOM-REV-01) can be found by identity. ECOM-REV-02's
Reviews tab lists the WHOLE dataset — imported records beside on-site ones — and deletes by
id, so the stored records need ids before anything reads them. The schema now generates one
for any record validated without it; this migration stamps the records already in the ground.

Data only, in `site_settings.feeds` (jsonb), static reviews bindings only — every other feed
kind, and every record already carrying an id, passes through byte-for-byte. Idempotent: a
second run stamps nothing. Reversibility (DOD-1): the downgrade is a deliberate no-op — an id
is inert data every reader ignores, and stripping ids would re-break identity for records the
tab has since acted on.
"""

from __future__ import annotations

import json
import uuid

import sqlalchemy as sa
from alembic import op

revision = "20260918_0050"
down_revision = "20260917_0049"
branch_labels = None
depends_on = None


def _stamp(feeds: list[dict[str, object]]) -> tuple[list[dict[str, object]], int]:
    """A frozen copy of `core.reviews.stamp_record_ids` — a migration imports no app code
    (0043 set the precedent), so the rule it applied stays readable here after core moves on.
    The live helper is the one unit-tested; this one is exercised by the same fixture in
    `test_feeds_reviews_submit.py` to keep the two from drifting."""
    out: list[dict[str, object]] = []
    stamped = 0
    for binding in feeds:
        records = binding.get("records")
        if (
            binding.get("kind") != "static"
            or binding.get("feed_type") != "reviews"
            or not isinstance(records, list)
        ):
            out.append(binding)
            continue
        new_records: list[object] = []
        for rec in records:
            if isinstance(rec, dict) and not rec.get("id"):
                new_records.append({**rec, "id": str(uuid.uuid4())})
                stamped += 1
            else:
                new_records.append(rec)
        out.append({**binding, "records": new_records})
    return out, stamped


def data_step(conn: sa.engine.Connection) -> int:
    """BACKLOG-0304: also run by the importer on imported rows (core/portability/data_steps.py).

    Convergent: it stamps only records with no id, so rows from any source version end the same.
    The cast is Postgres's; the import path also runs on SQLite in the test suite.
    """
    update = (
        "UPDATE site_settings SET feeds = CAST(:feeds AS jsonb) WHERE id = :id"
        if conn.dialect.name == "postgresql"
        else "UPDATE site_settings SET feeds = :feeds WHERE id = :id"
    )
    changed = 0
    rows = conn.execute(sa.text("SELECT id, feeds FROM site_settings")).all()
    for row_id, feeds in rows:
        parsed = feeds if isinstance(feeds, list) else json.loads(feeds or "[]")
        stamped, count = _stamp(parsed)
        if count == 0:
            continue
        conn.execute(
            sa.text(update),
            {"feeds": json.dumps(stamped), "id": row_id},
        )
        changed += 1
    return changed


def upgrade() -> None:
    data_step(op.get_bind())


def downgrade() -> None:
    # Deliberate no-op — see the module docstring.
    pass
