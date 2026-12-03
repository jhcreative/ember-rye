"""BACKLOG-0304 — a data backfill survives the deploy's import (ADR-0109).

A deploy migrates an EMPTY database and then imports the production export with `--replace`, so a
migration that changes rows runs over nothing and the import writes the old rows back. 0061 did
exactly that on rockstarblends.com (0291 AC-3). Three things are held here:

* AC-2, the guard: a migration whose `upgrade()` changes rows registers a `data_step` the importer
  re-runs, or is declared below by revision with the reason it needs none. A real scan of the
  migrations folder, so it also covers the module migrations a scaffolded instance vendors in.
* Every registered step runs at the head schema and is idempotent — what the import path needs.
* AC-3: the deploy's order (schema at head, no rows; then the import) ends with the backfilled
  value, not the exported one. Red against an importer without the hook (story file, evidence).
"""

from __future__ import annotations

import ast
import re
import uuid
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from core.portability.data_steps import (
    MIGRATIONS_DIR,
    apply_step,
    registered_steps,
    steps_to_run,
)
from core.portability.importer import apply_import, verify_importable
from models.site_settings import SiteSettings
from models.users import User
from tests.test_portability_import import _minimal_export, _write_export_dir

# Row-changing SQL. `UPDATE x [alias] SET`, not bare UPDATE: trigger DDL says `BEFORE UPDATE ON`.
_DML = re.compile(r"\b(UPDATE\s+\w+(\s+\w+)?\s+SET|INSERT\s+INTO|DELETE\s+FROM)\b", re.IGNORECASE)

_PRE_EXPORTER = (
    "ran before any exporter existed (core DEPLOY-08 2026-07-29, after 0036; providers' exporter "
    "the same day; ecom/email PORT-03 2026-08-06), so no export can carry rows from before it "
    "and no import can undo it"
)

# Every migration that changes rows in upgrade() and registers no data step, with the reason.
# ADR-0109 carries the full audit table. A stale entry (no row changes left, or a step since
# registered) fails too, so this list stays the truth.
DECLARED: dict[str, str] = {
    "20260505_0001": "seed (home page). " + _PRE_EXPORTER,
    "20260601_0005": "search_vector backfill. " + _PRE_EXPORTER,
    "20260603_0006": "status backfill. " + _PRE_EXPORTER,
    "20260609_0010": "site_settings singleton seed. " + _PRE_EXPORTER,
    "20260618_0013": "layout backfill. " + _PRE_EXPORTER,
    "20260622_0014": "content_mode backfill. " + _PRE_EXPORTER,
    "20260626_0016": "hero_layout backfill. " + _PRE_EXPORTER,
    "20260626_0017": "home blocks seed. " + _PRE_EXPORTER,
    "20260627_0018": "brand colour seed. " + _PRE_EXPORTER,
    "20260709_0025": "about/privacy seed. " + _PRE_EXPORTER,
    "20260710_0027": "services example seed. " + _PRE_EXPORTER,
    "20260712_0028": "home reviews seed (0052 removes it). " + _PRE_EXPORTER,
    "20260715_0029": "home blockquote seed. " + _PRE_EXPORTER,
    "20260716_0030": "home video seed. " + _PRE_EXPORTER,
    "20260726_0035": "client seed reshaped. " + _PRE_EXPORTER,
    "20260727_0036": "published_at backfill. " + _PRE_EXPORTER,
    "20260702_0023": "providers regions + pillar seed. " + _PRE_EXPORTER,
    "20260711_0029": "providers NA regions seed. " + _PRE_EXPORTER,
    "20260730_ecom01": "shop pillar seed (WHERE NOT EXISTS). " + _PRE_EXPORTER,
    "20260730_email04": "provider='kit' backfill. " + _PRE_EXPORTER,
    "20260812_0042": (
        "LOUD, not silent: an export from before it carries `heading`/`body` on a signup block, "
        "and SignupBlock forbids extra keys, so verify_importable refuses it before any write"
    ),
    "20260817_0043": (
        "not convergent: re-run on a post-0043 export it would overwrite the site registry with "
        "the inert pages.feeds copy. Every export since 2026-08-17 carries site_settings.feeds; "
        "only an export older than that would arrive without bindings (ADR-0109, open item)"
    ),
    "20260929_0059": (
        "carried importer-side: decanon_page applies 0059's rule when the export has no "
        "first_published_at key. Its SQL is not convergent (it would overwrite real dates)"
    ),
    "20260905_ecom08": (
        "carried importer-side: ecom's import_module seeds the free tier when the bundle has no "
        "shipping_tiers key. Not convergent (a shop may hold no tiers on purpose)"
    ),
    "20260812_0032": (
        "not convergent: `served` is the editor's choice since 0032. Only a providers export from "
        "2026-07-29..08-12 lacks it; no live source is that old (ADR-0109, open item)"
    ),
}


def _migration_files() -> list[Path]:
    return sorted(p for p in (MIGRATIONS_DIR / "versions").glob("*.py") if p.name != "__init__.py")


def _without_docstring(body: list[ast.stmt]) -> list[ast.stmt]:
    first = body[0] if body else None
    if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
        return body[1:]
    return body


def _scan(path: Path) -> tuple[str, list[str], bool, bool]:
    """(revision, row-changing evidence outside downgrade, defines data_step, upgrade calls it)."""
    tree = ast.parse(path.read_text())
    revision, evidence, calls_step = "", [], False
    defines_step = any(isinstance(n, ast.FunctionDef) and n.name == "data_step" for n in tree.body)
    for node in _without_docstring(tree.body):
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "revision" for t in node.targets
        ):
            revision = str(ast.literal_eval(node.value))
        if isinstance(node, ast.FunctionDef):
            if node.name == "downgrade":
                continue  # a downgrade changing rows is a rollback, not a transform to replay
            parts: list[ast.stmt] = _without_docstring(node.body)
        else:
            parts = [node]
        for part in parts:
            for sub in ast.walk(part):
                if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
                    if hit := _DML.search(sub.value):
                        evidence.append(f"line {sub.lineno}: {' '.join(hit.group(0).split())}")
                if isinstance(sub, ast.Call) and isinstance(sub.func, ast.Attribute):
                    if sub.func.attr == "bulk_insert" or (
                        sub.func.attr in ("insert", "update", "delete")
                        and isinstance(sub.func.value, ast.Name)
                        and sub.func.value.id in ("sa", "sqlalchemy")
                    ):
                        evidence.append(f"line {sub.lineno}: {sub.func.attr}()")
                if (
                    isinstance(node, ast.FunctionDef)
                    and node.name == "upgrade"
                    and isinstance(sub, ast.Call)
                    and isinstance(sub.func, ast.Name)
                    and sub.func.id == "data_step"
                ):
                    calls_step = True
    return revision, evidence, defines_step, calls_step


def test_every_row_changing_migration_registers_a_data_step_or_is_declared() -> None:
    offenders, stale = [], []
    for path in _migration_files():
        revision, evidence, defines_step, calls_step = _scan(path)
        if defines_step and not calls_step:
            offenders.append(f"{path.name}: defines data_step but upgrade() never calls it")
        if evidence and not defines_step and revision not in DECLARED:
            offenders.append(
                f"{path.name} ({revision}): changes rows ({evidence[0]}) with no data_step"
            )
        if revision in DECLARED and (defines_step or not evidence):
            now = "registers a step" if defines_step else "changes no rows"
            stale.append(f"{revision}: declared, but it now {now}")
    assert not offenders, (
        "A migration changes rows that a deploy's import would write straight back (BACKLOG-0304). "
        "Move the change into `def data_step(conn) -> int`, call it from upgrade(), or declare the "
        "revision in DECLARED with the reason it is safe:\n  " + "\n  ".join(offenders)
    )
    assert not stale, "stale DECLARED entries:\n  " + "\n  ".join(stale)


def test_the_guard_sees_a_backfill_with_no_step(tmp_path: Path) -> None:
    """The scan itself, on a migration that would repeat 0291 — and on its fixed form."""
    bad = tmp_path / "bad.py"
    bad.write_text(
        '"""UPDATE in a docstring is prose."""\nrevision = "x1"\n'
        "def upgrade():\n    op.execute(\"UPDATE users SET status = 'active'\")\n"
        'def downgrade():\n    op.execute("DELETE FROM users")\n'
    )
    assert _scan(bad) == ("x1", ["line 4: UPDATE users SET"], False, False)
    good = tmp_path / "good.py"
    good.write_text(
        'revision = "x2"\ndef data_step(conn):\n    return conn.execute(sa.text('
        "\"UPDATE users SET status = 'active'\")).rowcount\n"
        "def upgrade():\n    data_step(op.get_bind())\n"
    )
    assert _scan(good)[2:] == (True, True)


def test_0061_is_registered() -> None:
    assert "20260930_0061" in {s.revision for s in registered_steps()}


@pytest.mark.asyncio
async def test_every_data_step_runs_at_head_and_is_idempotent(db_session: AsyncSession) -> None:
    """The import path runs each step on the HEAD schema: a step naming a column a later
    migration dropped fails here, not on a client's deploy. Rows each registered step should
    change are seeded first, so the first run does work and the second run must do none."""
    db_session.add(
        User(
            id=uuid.uuid4(),
            email="reset-done@example.test",
            role="author",
            status="inactive",
            password_hash=hash_password("Some-correct-horse-3!"),
        )
    )
    seeded = {
        "author_name": "Ada Whitfield",
        "rating": 5,
        "text": "They rebuilt our site by hand and it loads before you blink — "
        "clear, fast, and unmistakably ours. The whole thing felt bespoke.",
    }
    real = {"author_name": "A real client", "rating": 5, "text": "Kind words."}
    feeds = [
        {
            "name": "testimonials",
            "kind": "static",
            "feed_type": "reviews",
            "records": [seeded, real],
        }
    ]
    db_session.add(SiteSettings(id=1, feeds=feeds))
    await db_session.commit()

    first: dict[str, int] = {}
    for step in registered_steps():
        first[step.revision] = await apply_step(db_session, step)
        again = await apply_step(db_session, step)
        assert again == 0, f"{step.revision} changed {again} row(s) on its second run"
    assert first["20260930_0061"] == 1
    assert first["20260918_0050"] == 1 and first["20260923_0052"] == 1
    await db_session.commit()
    db_session.expire_all()
    settings = (await db_session.execute(select(SiteSettings))).scalar_one()
    (records,) = [b["records"] for b in cast(list[dict[str, Any]], settings.feeds)]
    assert [r["author_name"] for r in records] == ["A real client"]
    assert records[0]["id"], "0050 stamped the id the schema promises"


def test_steps_skip_what_the_source_already_ran() -> None:
    """An export that says it came from 0061 needs none of the steps up to 0061; one from 0060
    needs 0061's; one that says nothing (older than 0304) gets every step."""
    every = [s.revision for s in registered_steps()]
    assert [s.revision for s in steps_to_run(None)] == every
    assert "20260930_0061" in [s.revision for s in steps_to_run(["20260930_0060"])]
    assert "20260930_0061" not in [s.revision for s in steps_to_run(["20260930_0061"])]
    assert "20260918_0050" not in [s.revision for s in steps_to_run(["20260930_0060"])]


async def _deploy_import(
    db_session: AsyncSession, tmp_path: Path, **extra: object
) -> tuple[User, dict[str, int]]:
    """Deploy's order: the schema is at head with no rows (the backfill ran over nothing), then
    the production export is imported with --replace. The export carries the 0291 account: a
    completed reset (a hash) recorded `inactive`, exactly as the pre-0061 source held it."""
    user_id = uuid.uuid4()
    export = _minimal_export(**extra)
    export["content"]["users"] = [
        {
            "id": str(user_id),
            "email": "blog-pipeline@example.test",
            "role": "author",
            "status": "inactive",
            "password_hash": hash_password("Some-correct-horse-3!"),
        }
    ]
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src, replace=True)
    written = await apply_import(db_session, export, src, replace=True)
    await db_session.commit()
    user = (await db_session.execute(select(User).where(User.id == user_id))).scalar_one()
    return user, written


@pytest.mark.asyncio
async def test_0061_backfill_survives_the_deploy_import(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    user, written = await _deploy_import(db_session, tmp_path)
    assert user.status == "active", (
        "the import restored the exported `inactive` over 0061's backfill (BACKLOG-0304)"
    )
    assert written["data_step:20260930_0061"] == 1, "the step is named in the import's counts"


@pytest.mark.asyncio
async def test_a_source_past_0061_is_not_re_backfilled(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Scoping: rows from a database that already ran 0061 are taken as they are."""
    user, written = await _deploy_import(db_session, tmp_path, migration_heads=["20260930_0061"])
    assert user.status == "inactive"
    assert not any(k.startswith("data_step:") for k in written)
