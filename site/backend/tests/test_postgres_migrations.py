"""The real migrations and the real roles, on a real Postgres (BACKLOG-0260 AC-4).

Everything else in this suite builds its schema with `Base.metadata.create_all`, which is a
faithful mirror of the columns and nothing more: no triggers, no Postgres-only indexes, no seed
rows, no roles. Those were proven only on a cold instance. This test runs what `migrate` runs in
production (`alembic upgrade heads && python -m core.db_roles`) against its own scratch database,
then checks what 0237 promised as the app role, then walks every migration back down and up again.

It skips on SQLite, which has no roles and cannot run the migrations (gen_random_uuid, partial
indexes, triggers). Run it with TAILOR_TEST_DATABASE_URL set (tools/postgres-suite/check.sh).
From a scaffolded instance the module migrations are in the same history, so this covers them too.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest

_URL = os.environ.get("TAILOR_TEST_DATABASE_URL", "")
_BACKEND = Path(__file__).resolve().parent.parent

pytestmark = pytest.mark.skipif(
    not _URL.startswith("postgresql"),
    reason="needs TAILOR_TEST_DATABASE_URL on Postgres (SQLite has no roles and cannot migrate)",
)


def _with(
    url: str, *, user: str | None = None, password: str | None = None, db: str | None = None
) -> str:
    p = urlsplit(url)
    user = user or p.username or ""
    password = p.password if password is None else password
    host = f"{p.hostname}:{p.port}" if p.port else (p.hostname or "")
    auth = f"{user}:{password}@" if password else f"{user}@"
    return urlunsplit((p.scheme, auth + host, f"/{db}" if db else p.path, p.query, p.fragment))


def _plain(url: str) -> str:
    """asyncpg.connect wants a libpq URL, not SQLAlchemy's `postgresql+asyncpg://`."""
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


@pytest.fixture
async def scratch() -> AsyncIterator[dict[str, str]]:
    """A database and an app role of our own, dropped afterwards whatever happens."""
    import asyncpg

    tag = uuid.uuid4().hex[:10]
    db, app, pw = f"tailor_mig_{tag}", f"tmig_{tag}_app", f"pw{tag}"
    admin = await asyncpg.connect(_plain(_URL))
    await admin.execute(f'CREATE DATABASE "{db}"')
    owner_url = _with(_URL, db=db)
    try:
        yield {
            "db": db,
            "app": app,
            "owner_url": owner_url,
            "app_url": _with(owner_url, user=app, password=pw),
            "password": pw,
        }
    finally:
        await admin.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", db
        )
        await admin.execute(f'DROP DATABASE IF EXISTS "{db}"')
        await admin.execute(f'DROP ROLE IF EXISTS "{app}"')
        await admin.close()


def _run(env: dict[str, str], *args: str) -> str:
    done = subprocess.run(
        [sys.executable, "-m", *args], cwd=_BACKEND, env=env, capture_output=True, text=True
    )
    assert done.returncode == 0, f"{' '.join(args)} failed:\n{done.stdout}\n{done.stderr}"
    return done.stdout


async def test_migrations_and_roles_on_postgres(scratch: dict[str, str]) -> None:
    import asyncpg

    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }

    # One head PER BRANCH. Core is unlabelled; each installed module is its own labelled branch
    # (`20260924_ecom17 (ecom) (head)`), which is why migrate runs `upgrade heads`. Two heads in
    # one branch is the defect: an unmerged fork that `upgrade heads` would run in either order.
    heads = [line for line in _run(env, "alembic", "heads").splitlines() if line.strip()]
    branches = [
        line.split("(")[1].split(")")[0] if line.count("(") > 1 else "core" for line in heads
    ]
    forked = sorted({b for b in branches if branches.count(b) > 1})
    assert not forked, f"more than one head in {forked}: {heads}"

    # What the migrate container runs, in order.
    _run(env, "alembic", "upgrade", "heads")
    _run(env, "core.db_roles")

    app = await asyncpg.connect(_plain(scratch["app_url"]))
    try:
        # The app role can do its job...
        await app.execute(
            "INSERT INTO audit_log (id, action) VALUES ($1, 'test.0260')", uuid.uuid4()
        )
        assert await app.fetchval("SELECT count(*) FROM pages") >= 1, "the migration seeds home"
        # ...and nothing 0237 took away from it.
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await app.execute("UPDATE audit_log SET action = 'rewritten'")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await app.execute("DELETE FROM audit_log")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await app.execute("UPDATE alembic_version SET version_num = 'x'")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await app.execute("CREATE TABLE smuggled (id int)")
        # BACKLOG-0265 O-10 (test_closed_statement_is_immutable_by_grant): the app role closes a
        # month (INSERT) and reads it, and can never change or remove it.
        await app.execute(
            "INSERT INTO traffic_statements (month, closed_at, taxonomy_version, body_json,"
            " csv_text, csv_sha256) VALUES ('2026-10-01', now(), 't', '{}'::jsonb, 'x', 'y')"
        )
        assert await app.fetchval("SELECT count(*) FROM traffic_statements") == 1
        for sql in (
            "UPDATE traffic_statements SET csv_text = 'rewritten'",
            "DELETE FROM traffic_statements",
            "TRUNCATE traffic_statements",
        ):
            with pytest.raises(asyncpg.InsufficientPrivilegeError):
                await app.execute(sql)
        # ...while the aggregates it prunes at close stay writable (retention is a DELETE).
        await app.execute("DELETE FROM traffic_hourly WHERE hour < now() - interval '90 days'")
    finally:
        await app.close()

    # Every migration walks back down and up again as the owner. A downgrade nobody has run
    # is a rollback nobody can count on.
    _run(env, "alembic", "downgrade", "base")
    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        left = await owner.fetch(
            "SELECT tablename FROM pg_tables"
            " WHERE schemaname = 'public' AND tablename <> 'alembic_version'"
        )
        assert [r["tablename"] for r in left] == [], "downgrade base left tables behind"
    finally:
        await owner.close()
    _run(env, "alembic", "upgrade", "heads")


async def test_create_then_put_on_the_migrated_schema_as_the_app_role(
    scratch: dict[str, str],
) -> None:
    """BACKLOG-0255 / 0260 AC-5 — the provisioning sequence on the schema production has.

    The rest of the suite runs the app on `create_all` tables as the owner. An instance runs it
    on the MIGRATED schema (the `pages` BEFORE UPDATE trigger, partial unique indexes, seeded
    home) as the least-privilege app role. SQLAlchemy 2.1.1 broke POST 201 → PUT 404 on a cold
    instance and nowhere in pytest; this is the in-process sequence closest to that instance.
    """
    import time

    import httpx
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from core.auth import SESSION_COOKIE_NAME, encode_jwt
    from core.bootstrap import ensure_bootstrap_user
    from core.config import get_settings
    from core.db import get_session
    from main import app
    from models import User, UserSession

    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }
    _run(env, "alembic", "upgrade", "heads")
    _run(env, "core.db_roles")

    engine = create_async_engine(scratch["app_url"])
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    settings = get_settings()
    async with factory() as s:
        await ensure_bootstrap_user(s, settings)
        user = (
            await s.execute(select(User).where(User.email == settings.ADMIN_EMAIL.strip().lower()))
        ).scalar_one()
        jti = uuid.uuid4()
        s.add(UserSession(sub=user.email, current_jti=jti))
        await s.commit()
        role = user.role

    async def _session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    token = encode_jwt(
        {"sub": user.email, "jti": str(jti), "role": role, "sst": int(time.time())},
        settings.JWT_SECRET,
    )
    body = {
        "title": "Provisioned",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": [
            {
                "type": "section",
                "headline": {"type": "h2", "inlines": [{"text": "Below the hero"}]},
                "content": [{"type": "p", "inlines": [{"text": "Body content."}]}],
            }
        ],
        "nav_area": "private",
        "status": "published",
    }
    app.dependency_overrides[get_session] = _session
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            client.cookies.set(SESSION_COOKIE_NAME, token)
            assert (await client.get("/api/pages/provisioned?preview=1")).status_code == 404
            created = await client.post("/api/pages", json={"slug": "provisioned", **body})
            assert created.status_code == 201, created.text
            put = await client.put("/api/pages/provisioned", json=body)
            assert put.status_code == 200, put.text
            public = await client.get("/api/pages/provisioned")
            assert public.status_code == 200 and public.json()["status"] == "published", public.text
    finally:
        app.dependency_overrides.pop(get_session, None)
        await engine.dispose()


# ---- BACKLOG-0265: two processes, one advisory lock (Orly's S2 note, O-6 / O-13) ---------------

# The worker is a real OS process with its own interpreter, engine and in-process lock, which is
# what the daily catch-up (`docker compose exec backend python -m core.traffic.ingest --catch-up`)
# and a uvicorn worker serving `POST …/traffic/ingest` are to each other on a box. Inside one
# process `_LOCAL_LOCK` answers first, so the suite's in-process single-flight tests never reach
# the Postgres lock; only a second process does.
#
# WHAT THIS DEFENDS AGAINST. Two passes reading from the same cursor both commit the same hours,
# and the additive upsert (`count = traffic_hourly.count + excluded.count`) then DOUBLES them:
# no constraint fails, the numbers are simply wrong, forever (finalized hours are never
# rewritten). The try-lock is the only thing between the cron line and the Analytics tab.
#
# The holder is made slow on purpose: after it takes the lock (its `_run` is entered only then)
# it writes a marker and sleeps, so the second process arrives while the lock is held on every
# run, not on a lucky one. The lock logic itself is untouched.
_CONTENTION_WORKER = """
import asyncio, json, sys, time
from datetime import UTC, datetime
from pathlib import Path

import core.traffic.ingest as m
from core.db import async_session_factory
from core.traffic.classify import parse_ops_nets

log_dir, marker, hold = Path(sys.argv[1]), Path(sys.argv[2]), float(sys.argv[3])
real_run = m._run


async def held_run(*args, **kwargs):
    marker.write_text("locked")
    await asyncio.sleep(hold)
    return await real_run(*args, **kwargs)


m._run = held_run


async def main():
    cfg = m.TrafficConfig(
        log_dir=log_dir,
        hosts=frozenset({"site.example", "www.site.example"}),
        ops_nets=parse_ops_nets("192.0.2.10"),
    )
    async with async_session_factory() as session:
        t0 = time.monotonic()
        r = await m.ingest(session, cfg=cfg, now=datetime(2026, 10, 9, tzinfo=UTC))
        print(json.dumps({"state": r.state, "hours": r.hours_committed, "bytes": r.bytes_read,
                          "elapsed": time.monotonic() - t0}))


asyncio.run(main())
"""


async def test_ingest_advisory_lock_holds_across_two_processes(
    scratch: dict[str, str], tmp_path: Path
) -> None:
    import asyncio
    import json
    import time

    import asyncpg

    from core.traffic.ingest import _ADVISORY_KEY
    from tests._traffic import line, write_live

    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }
    _run(env, "alembic", "upgrade", "heads")
    _run(env, "core.db_roles")

    # A synthetic day (documentation addresses only): 10 requests an hour for 24 hours.
    lines = [
        line(f"2026-10-05T{h:02d}:{m * 5:02d}:00", f"/page-{m}", ip=f"198.51.100.{m + 1}")
        for h in range(24)
        for m in range(10)
    ]
    log_dir = tmp_path / "log"
    write_live(log_dir, *lines)

    async def start(tag: str, hold: str) -> asyncio.subprocess.Process:
        return await asyncio.create_subprocess_exec(
            sys.executable,
            "-c",
            _CONTENTION_WORKER,
            str(log_dir),
            str(tmp_path / tag),
            hold,
            cwd=_BACKEND,
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

    first = await start("first.locked", "3")
    deadline = time.monotonic() + 30
    while not (tmp_path / "first.locked").exists():
        assert first.returncode is None, "the first worker exited before it took the lock"
        assert time.monotonic() < deadline, "the first worker never took the lock"
        await asyncio.sleep(0.05)
    second = await start("second.locked", "0")  # arrives while the first holds the lock

    results = []
    for proc in (first, second):
        out, err = await proc.communicate()
        assert proc.returncode == 0, err.decode()
        results.append(json.loads(out.decode().strip().splitlines()[-1]))
    holder, other = results

    assert holder["state"] == "current" and holder["hours"] == 24
    assert other["state"] == "catching_up", other
    assert other["hours"] == 0 and other["bytes"] == 0, "the second process parsed too"
    assert not (tmp_path / "second.locked").exists(), "the second process entered the pass"
    assert other["elapsed"] < 2.0, f"the second process waited ({other['elapsed']:.2f}s)"

    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        # Every line counted exactly once: one pass's worth, not two.
        assert await owner.fetchval("SELECT coalesce(sum(count), 0) FROM traffic_hourly") == 240
        # ...and the lock went back: a third party takes it at once, then gives it back.
        assert await owner.fetchval("SELECT pg_try_advisory_lock($1)", _ADVISORY_KEY) is True
        await owner.fetchval("SELECT pg_advisory_unlock($1)", _ADVISORY_KEY)
    finally:
        await owner.close()


# ---- BACKLOG-0259 — first_published_at, on the schema production has -----------------------


async def test_0259_backfill_counts_anything_that_may_have_been_public(
    scratch: dict[str, str],
) -> None:
    """Migration 0058. Nothing recorded a first publish before it, so the backfill is
    conservative: a published page, or a draft carrying a date (unpublished, or backdated — the
    two are indistinguishable now), counts as having been public. Wrongly counting a backdated
    draft keeps its placeholder, which a Rename fixes; wrongly counting a once-public page as
    new would move a live address. Only a draft that never had a date stays NULL."""
    from datetime import UTC, datetime

    import asyncpg

    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }
    _run(env, "alembic", "upgrade", "20260925_0057")
    dated = datetime(2025, 3, 1, 9, tzinfo=UTC)
    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        for slug, state, published_at in (
            ("live", "published", dated),
            ("live-undated", "published", None),
            ("was-live", "draft", dated),
            ("never", "draft", None),
        ):
            await owner.execute(
                "INSERT INTO pages (slug, title, status, published_at) VALUES ($1, $1, $2, $3)",
                slug,
                state,
                published_at,
            )
    finally:
        await owner.close()
    _run(env, "alembic", "upgrade", "heads")
    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        got = {
            r["slug"]: r["first_published_at"]
            for r in await owner.fetch("SELECT slug, first_published_at FROM pages")
        }
    finally:
        await owner.close()
    assert got["live"] == dated
    assert got["was-live"] == dated
    assert got["live-undated"] is not None
    assert got["home"] is not None, "the seeded home is published"
    assert got["never"] is None


async def test_0259_two_sessions_publishing_one_title_get_the_next_suffix(
    scratch: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-3 with two real transactions, on the migrated schema (the real
    `pages_child_slug_uniq`) as the app role. Both derive `tampa` before either writes — a
    barrier holds each at that point — so the second write waits on the first's uncommitted
    index entry and then fails on it. It must come back `tampa-2`, not a 422 on Publish."""
    import asyncio
    import time

    import httpx
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    import core.post_slug as post_slug
    from core.auth import SESSION_COOKIE_NAME, encode_jwt
    from core.bootstrap import ensure_bootstrap_user
    from core.config import get_settings
    from core.db import get_session
    from main import app
    from models import Page, User, UserSession

    env = {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }
    _run(env, "alembic", "upgrade", "heads")
    _run(env, "core.db_roles")

    engine = create_async_engine(scratch["app_url"])
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    settings = get_settings()
    async with factory() as s:
        await ensure_bootstrap_user(s, settings)
        user = (
            await s.execute(select(User).where(User.email == settings.ADMIN_EMAIL.strip().lower()))
        ).scalar_one()
        jti = uuid.uuid4()
        s.add(UserSession(sub=user.email, current_jti=jti))
        await s.commit()
        role = user.role

    async def _session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    token = encode_jwt(
        {"sub": user.email, "jti": str(jti), "role": role, "sst": int(time.time())},
        settings.JWT_SECRET,
    )
    real = post_slug.slug_from_title
    barrier = asyncio.Barrier(2)
    calls = 0

    async def _derive_then_wait(session: AsyncSession, page: Page) -> str | None:
        nonlocal calls
        calls += 1
        derived = await real(session, page)
        if calls <= 2:
            await asyncio.wait_for(barrier.wait(), timeout=10)
        return derived

    def _body(title: str, **extra: str) -> dict[str, str]:
        return {
            "title": title,
            "html": "<p>x</p>",
            "js": "",
            "scss": "",
            "content_mode": "code",
            **extra,
        }

    app.dependency_overrides[get_session] = _session
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            client.cookies.set(SESSION_COOKIE_NAME, token)
            news = await client.post("/api/pages", json={"slug": "news", "title": "News"})
            assert news.status_code == 201, news.text
            placeholders = ("untitled-post-ab12cd", "untitled-post-ef34gh")
            for slug in placeholders:
                made = await client.post(
                    "/api/pages",
                    json={"slug": slug, "title": "Untitled post", "parent_slug": "news"},
                )
                assert made.status_code == 201, made.text
            monkeypatch.setattr(post_slug, "slug_from_title", _derive_then_wait)
            a, b = await asyncio.gather(
                *(
                    client.put(f"/api/pages/news/{slug}", json=_body("Tampa", status="published"))
                    for slug in placeholders
                )
            )
    finally:
        app.dependency_overrides.pop(get_session, None)
        await engine.dispose()
    assert (a.status_code, b.status_code) == (200, 200), (a.text, b.text)
    assert sorted([a.json()["slug"], b.json()["slug"]]) == ["tampa", "tampa-2"]
    assert calls == 3, "exactly one of the two retried"


async def test_a_backfill_survives_the_deploy_import_on_the_migrated_schema(
    scratch: dict[str, str], tmp_path: Path
) -> None:
    """BACKLOG-0304 AC-3, in the deploy's real order on the real schema.

    `alembic upgrade heads` on an EMPTY database (0061's backfill runs over no rows), then the
    production export is imported with --replace. The export carries the 0291 account — a
    completed reset recorded `inactive` — and the account must come out `active`, as an in-place
    upgrade would have left it. Before 0304 it came out `inactive` (rockstarblends.com, 2026-10-01).
    The export this database then writes names its migration heads, so the next import knows the
    rows have been through 0061.
    """
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from core.auth import hash_password
    from core.portability.export import CLI_OPERATOR, build_export
    from core.portability.importer import apply_import, verify_importable
    from models import User
    from tests.test_portability_import import _minimal_export, _write_export_dir

    env = {**os.environ, "MIGRATION_DATABASE_URL": scratch["owner_url"]}
    _run(env, "alembic", "upgrade", "heads")

    user_id = uuid.uuid4()
    export = _minimal_export()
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

    engine = create_async_engine(scratch["owner_url"])
    try:
        factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
        async with factory() as s:
            await verify_importable(s, export, src, replace=True)
            written = await apply_import(s, export, src, replace=True)
            await s.commit()
        async with factory() as s:
            status = (await s.execute(select(User.status).where(User.id == user_id))).scalar_one()
            again = await build_export(s, caller_role=CLI_OPERATOR)
        assert status == "active", "the import restored `inactive` over 0061 (BACKLOG-0304)"
        assert written["data_step:20260930_0061"] == 1
        # The heads it names cover 0061, so the next import does not run its step again. Asserted as
        # that, not as "0061 is a head": the head moves with every migration (it is 0062 in 1.0.1).
        from core.portability.data_steps import steps_to_run

        assert "20260930_0061" not in {st.revision for st in steps_to_run(again["migration_heads"])}
    finally:
        await engine.dispose()


# ---- v1.1.6 review M-1: migration 0069, one top-level page mounts a module ----------------
#
# The SQLite suite proves the routes' 409 (`test_module_single_mount.py`); the index is
# migration-only, so only a migrated Postgres can show it. Three things, each red without 0069 or
# without the route's `no_autoflush`:
#
#   * the index refuses a second top-level mount, and leaves child mounts and other modules alone;
#   * the upgrade refuses a database that already holds two, naming them, and writes nothing;
#   * on the migrated schema the route answers 409, not the IntegrityError 500 an autoflush
#     into the index would raise (a child mount promoted to top-level: the reparent assigns
#     `parent_id` before the check reads).

_INSERT = (
    "INSERT INTO pages (slug, title, page_mode, module_key, parent_id)"
    " VALUES ($1, $1, $2, $3, $4) RETURNING id"
)


def _env(scratch: dict[str, str]) -> dict[str, str]:
    return {
        **os.environ,
        "MIGRATION_DATABASE_URL": scratch["owner_url"],
        "DATABASE_URL": scratch["app_url"],
        "APP_DB_PASSWORD": scratch["password"],
    }


async def test_the_index_refuses_a_second_top_level_mount(scratch: dict[str, str]) -> None:
    import asyncpg

    _run(_env(scratch), "alembic", "upgrade", "20261124_0069")
    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        pillar = await owner.fetchval(_INSERT, "blog", "module", "blog", None)
        with pytest.raises(asyncpg.UniqueViolationError):
            await owner.execute(_INSERT, "portfolio", "module", "blog", None)
        # Only a top-level mount is a pillar: a child mount and another module both pass.
        await owner.execute(_INSERT, "nested", "module", "blog", pillar)
        await owner.execute(_INSERT, "shop", "module", "ecom", None)
        await owner.execute(_INSERT, "notes", "navigation", None, None)
    finally:
        await owner.close()


async def test_the_upgrade_refuses_a_database_holding_two_mounts(scratch: dict[str, str]) -> None:
    import asyncpg

    env = _env(scratch)
    _run(env, "alembic", "upgrade", "20261123_0068")
    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        await owner.execute(_INSERT, "blog", "module", "blog", None)
        await owner.execute(_INSERT, "portfolio", "module", "blog", None)
    finally:
        await owner.close()

    done = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "20261124_0069"],
        cwd=_BACKEND, env=env, capture_output=True, text=True,
    )
    assert done.returncode != 0
    assert "'blog' on blog, portfolio" in done.stderr, done.stderr

    owner = await asyncpg.connect(_plain(scratch["owner_url"]))
    try:
        assert await owner.fetchval("SELECT version_num FROM alembic_version") == "20261123_0068"
    finally:
        await owner.close()


async def test_the_route_answers_409_on_the_migrated_schema(
    scratch: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    import time

    import httpx
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from core.auth import SESSION_COOKIE_NAME, encode_jwt
    from core.bootstrap import ensure_bootstrap_user
    from core.config import get_settings
    from core.db import get_session
    from main import app
    from models import Page, User, UserSession

    monkeypatch.setattr("routers._pages._common.is_module_installed", lambda k: k == "stubmod")
    env = _env(scratch)
    _run(env, "alembic", "upgrade", "heads")
    _run(env, "core.db_roles")

    engine = create_async_engine(scratch["app_url"])
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    settings = get_settings()
    async with factory() as s:
        await ensure_bootstrap_user(s, settings)
        user = (
            await s.execute(select(User).where(User.email == settings.ADMIN_EMAIL.strip().lower()))
        ).scalar_one()
        jti = uuid.uuid4()
        s.add(UserSession(sub=user.email, current_jti=jti))
        work = Page(slug="work", title="Work", nav_area="header")
        s.add(work)
        s.add(Page(slug="portfolio", title="Portfolio", page_mode="module", module_key="stubmod",
                   nav_area="footer"))
        await s.flush()
        s.add(Page(slug="nested", title="Nested", page_mode="module", module_key="stubmod",
                   parent_id=work.id))
        await s.commit()
        role = user.role

    async def _session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    token = encode_jwt(
        {"sub": user.email, "jti": str(jti), "role": role, "sst": int(time.time())},
        settings.JWT_SECRET,
    )
    body = {"title": "Nested", "html": "", "js": "", "scss": ""}
    app.dependency_overrides[get_session] = _session
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            client.cookies.set(SESSION_COOKIE_NAME, token)
            promoted = await client.put(
                "/api/pages/work/nested", json={**body, "parent_slug": None, "nav_area": "footer"}
            )
            assert promoted.status_code == 409, promoted.text
            assert promoted.json()["error"]["code"] == "MODULE_ALREADY_MOUNTED"
            created = await client.post(
                "/api/pages",
                json={"slug": "journal", "title": "Journal", "page_mode": "module",
                      "module_key": "stubmod"},
            )
            assert created.status_code == 409, created.text
    finally:
        app.dependency_overrides.pop(get_session, None)
        await engine.dispose()
