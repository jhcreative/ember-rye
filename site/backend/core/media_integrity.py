"""Reconcile `media` rows against the bytes they name (BACKLOG-0118).

WHY THIS EXISTS. `tools/clienttest/spinup.sh` on a slug that has been used before does not
produce a cold instance, and the runbook's word "cold" said otherwise. Two deliberate
decisions combine to make it so: `docker-compose.local.yml` mounts Postgres data OUTSIDE the
instance tree, keyed only by slug (`09ede26e`, whose own comment reads "DATA SURVIVES A
RESCAFFOLD OF THE SAME SLUG" — locally that is the right call), while media bytes live in a
named Docker volume that `down -v` wipes. So a rescaffold of the same slug keeps every media
ROW and destroys the BYTES those rows point at.

WHAT IT COST, MEASURED ON THE 0.9.45 GATE. `gatecheck`, rebuilt twice, carried 42 media rows
against 2 stored files — 40 orphans. Every orphaned row is a 404 on any editor surface that
renders the media library, and a large share of the e2e suite asserts `expect(errors)
.toEqual([])` on the console. Four Tier 3 runs:

    run 1  (fresh slug)          16 failed  — 2 real, since fixed
    run 2  (slug reused)         21 failed  — 7 extra
    run 3  (slug reused)         19 failed  — 5 of those 7 RECURRED
    run 4  (db dir wiped first)  14 failed  — ZERO delta against develop

Runs 2 and 3 agreeing on five failures is the part worth remembering. **Two consecutive runs
agreeing is the evidence normally used to rule OUT flake**, and here it was an artefact of the
harness. An hour and two 25-minute runs went to it.

WHY A CHECK AND NOT A COLDER TEARDOWN. Deleting the persisted DB directory at teardown would
fix exactly one cause, and it would silently reverse a feature someone chose on purpose. This
catches that cause and every other one — a half-finished import, a restored bundle whose bytes
were not carried, a `down -v` run by hand — in one question asked before 25 minutes are spent.
Whether the slug should ALSO be made genuinely cold is a separate decision, deferred to an ADR
(John, 2026-09-10).

ON REUSING WHAT ALREADY KNOWS THIS. The condition is not new to the codebase: the portability
exporter already models it as `media_missing_bytes` and reports it per row, and
`core.bootstrap.backfill_media_dimensions` counts it as its `missing` outcome. This module is
the cheap form of the same question, and it deliberately borrows the exporter's descriptor
shape so the product describes the condition one way everywhere. The exporter is NOT
refactored to call this: it must read every file to hash it regardless, so `exists()` would be
a redundant round-trip on a path that already has the answer.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.storage import Storage
from models.media import Media


async def find_media_missing_bytes(session: AsyncSession, storage: Storage) -> list[str]:
    """Return one descriptor per `media` row whose `storage_key` has no bytes.

    Empty list means the library is consistent. Ordered by `created_at` so repeated runs
    produce a stable, diffable report rather than whatever order the planner chose.

    Uses `Storage.exists`, not a filesystem walk: `LocalStorage` resolves keys under
    MEDIA_ROOT and refuses any that escape it, and the network backend answers the same
    question about a bucket. A `find | wc -l` in the shell would hard-code what
    `core.storage` encapsulates and be quietly wrong on any instance that is not local.

    Never raises for a single bad row — a storage backend that errors on one key still
    answers for the rest, and reporting nine problems is more useful than raising on the
    first. That is the same stance the exporter takes a few lines from where it builds
    `media_missing_bytes`.
    """
    rows = (await session.execute(select(Media).order_by(Media.created_at))).scalars().all()

    missing: list[str] = []
    for row in rows:
        try:
            present = storage.exists(row.storage_key)
        except OSError:
            # Treat an unanswerable key as missing. A backend that cannot say whether the
            # bytes are there is not evidence that they are, and this check exists to refuse
            # to proceed on an unclear answer.
            present = False
        if not present:
            missing.append(f"{row.id} ({row.filename}, key={row.storage_key})")
    return missing
