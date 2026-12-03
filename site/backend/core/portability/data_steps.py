"""Migration data steps, run again on rows that arrive by import (BACKLOG-0304, ADR-0109).

THE TRAP THIS CLOSES. A deploy builds the new stack on an EMPTY database, runs `alembic upgrade
heads`, then imports the production export with `--replace`. Schema changes are right in that
order. A migration that changes DATA is not: it runs before the rows exist, so it changes
nothing, and the import then writes every row back exactly as the old version left it. 0061
(BACKLOG-0291) backfilled `users.status`; on rockstarblends.com the import put `inactive` back
and nothing said so.

THE CONTRACT. A migration that changes rows defines, at module level,

    def data_step(conn: sa.engine.Connection) -> int:   # rows changed

and its `upgrade()` calls `data_step(op.get_bind())`. The importer calls the same function again
after it has written an export's rows (`run_data_steps`, from `apply_import`), so imported rows
get the transform an in-place upgrade would have given them. One function, two callers: the
step cannot drift from itself. A data step:

* is IDEMPOTENT — running it twice changes nothing the second time;
* runs against the HEAD schema on the import path, so it names only columns that still exist
  (`test_every_data_step_runs_at_head` holds that);
* is portable SQL — the import path runs on SQLite in the test suite and Postgres in production;
* imports no app code, like every migration here (0043's precedent): the rule it applied stays
  readable after core moves on.

WHICH STEPS RUN. An export records the migration heads of the database it came from
(`migration_heads`). A step runs only when its revision is NOT already in that history: the
source's rows already carry its transform, and re-applying an old transform to new rows is not
safe in general (0059's backfill would overwrite real first-publish dates). An export with no
`migration_heads` predates this module, so its history is unknown and every registered step runs
— which is why every step registered at or before 0304 had to be CONVERGENT (true for rows from
any source version), and was audited for it (ADR-0109's table). Steps added later need only be
idempotent: any export that lacks the key is older than they are.

`tests/test_migration_data_steps.py` is the guard: a migration whose upgrade changes rows and
registers no data step fails the suite unless it is declared there, by revision, with a reason.
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from alembic.script import ScriptDirectory
from alembic.util.exc import CommandError
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "migrations"


@dataclass(frozen=True)
class DataStep:
    revision: str
    run: Callable[[Connection], int]


def _scripts() -> ScriptDirectory:
    return ScriptDirectory(str(MIGRATIONS_DIR))


def registered_steps(scripts: ScriptDirectory | None = None) -> list[DataStep]:
    """Every migration's data step, base → head (the order an upgrade ran them in)."""
    scripts = scripts or _scripts()
    ordered = reversed(list(scripts.walk_revisions()))
    return [
        DataStep(s.revision, s.module.data_step)
        for s in ordered
        if callable(getattr(s.module, "data_step", None))
    ]


def steps_to_run(source_heads: list[str] | None) -> list[DataStep]:
    """The steps the source's rows have NOT been through. None = unknown history = all."""
    scripts = _scripts()
    steps = registered_steps(scripts)
    if source_heads is None:
        return steps
    known = []
    for head in source_heads:
        try:
            scripts.get_revision(head)
            known.append(head)
        except CommandError:
            # A head this tree doesn't have: a module the target dropped (reported by the
            # module checks) or a newer source. Its branch has no steps here to skip.
            print(f"  note: source migration head {head} is not in this tree", file=sys.stderr)
    applied = {
        s.revision
        for s in scripts.revision_map.iterate_revisions(tuple(known), "base", inclusive=True)
    }
    return [s for s in steps if s.revision not in applied]


async def apply_step(session: AsyncSession, step: DataStep) -> int:
    """One step on the session's own connection, inside its transaction."""

    def call(s: Session) -> int:
        return step.run(s.connection())

    return await session.run_sync(call)


async def run_data_steps(session: AsyncSession, source_heads: list[str] | None) -> dict[str, int]:
    """Apply the outstanding data steps to the rows just imported, in the import's transaction.

    Each step is NAMED with its count on stderr and in the returned counts, which reach the
    `portability.import` audit row: a transform the deploy applied is a fact the operator can
    read, not a side effect (PQ-5).
    """
    await session.flush()
    counts: dict[str, int] = {}
    for step in steps_to_run(source_heads):
        changed = await apply_step(session, step)
        counts[f"data_step:{step.revision}"] = changed
        print(f"  DATA STEP {step.revision}: {changed} row(s) changed", file=sys.stderr)
    if any(counts.values()):
        # Raw SQL bypasses the identity map: rows this session added are stale until reloaded.
        session.expire_all()
    return counts


async def current_heads(session: AsyncSession) -> list[str] | None:
    """This database's migration heads, for the export. None where Alembic never ran (tests)."""

    def read(s: Session) -> list[str] | None:
        conn = s.connection()
        if not inspect(conn).has_table("alembic_version"):
            return None
        return sorted(r[0] for r in conn.execute(text("SELECT version_num FROM alembic_version")))

    return await session.run_sync(read)
