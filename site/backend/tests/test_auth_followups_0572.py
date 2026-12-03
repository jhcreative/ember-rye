"""BACKLOG-0572: the auth follow-ups from Cesar's review of 0528 and 0529.

O1. Reset-accept holds no database connection while it screens the new password and while the
    bcrypt hash waits on the pool. Under 0529's bounded KDF pool a hash can queue for seconds; a
    request holding a pooled connection through that wait starves every other request.
O3. A KDF refused because the pool's queue is full leaves a record: one structured log line
    naming the route, the pool's size and the wait it advised, and a counter an operator can read.
    Without it, load and a fault look the same from outside.

(O2, the recognition row's email, is in the module suite: modules/ecom/backend/tests.)
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import QueuePool

import core.auth as auth
import core.kdf_pool as kdf_pool
from core.password_reset import create_password_reset
from core.password_screening import ScreenOutcome
from models import PasswordReset, User

_NEW_PASSWORD = "A-fresh-correct-horse-0572!"


@pytest.fixture
async def reset_token(db_session: AsyncSession) -> tuple[uuid.UUID, str]:
    user = User(
        id=uuid.uuid4(),
        email="reset-0572@example.test",
        password_hash=auth.hash_password("Old-horse-battery-0572!"),
        role="author",
        status="active",
    )
    db_session.add(user)
    await db_session.commit()
    raw = await create_password_reset(db_session, user, ttl_seconds=3600)
    await db_session.commit()
    return user.id, raw


@pytest.fixture
def holds(
    monkeypatch: pytest.MonkeyPatch,
    recorded_sessions: list[AsyncSession],
    _test_engine: AsyncEngine,
) -> Iterator[dict[str, list[tuple[bool, int | None]]]]:
    """Probe the two slow steps from inside them: is any request session in a transaction, and
    (Postgres) how many pooled connections are checked out. SQLite's in-memory engine has one
    static connection, so the pool count reads None there."""
    seen: dict[str, list[tuple[bool, int | None]]] = {"screen": [], "hash": []}
    pool = _test_engine.sync_engine.pool
    real_hash = auth.hash_password

    def snapshot() -> tuple[bool, int | None]:
        held = any(s.in_transaction() for s in recorded_sessions)
        return held, pool.checkedout() if isinstance(pool, QueuePool) else None

    async def screening(_: str) -> ScreenOutcome:
        seen["screen"].append(snapshot())
        return ScreenOutcome.CLEAN

    def hashing(plaintext: str) -> str:
        seen["hash"].append(snapshot())
        return real_hash(plaintext)

    monkeypatch.setattr("routers.auth.screen_password", screening)
    monkeypatch.setattr(auth, "hash_password", hashing)
    yield seen


async def test_reset_accept_holds_no_connection_while_it_screens_and_hashes(
    anon_client: httpx.AsyncClient,
    holds: dict[str, list[tuple[bool, int | None]]],
    reset_token: tuple[uuid.UUID, str],
    db_session: AsyncSession,
) -> None:
    user_id, raw = reset_token
    for probes in holds.values():
        probes.clear()  # the fixture's own seeding hashed a password
    async with anon_client as client:
        response = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw, "new_password": _NEW_PASSWORD},
        )
    assert response.status_code == 200, response.text
    assert len(holds["screen"]) == 1 and len(holds["hash"]) == 1, "the probes saw nothing"
    # Not in a transaction, and on Postgres no pooled connection checked out: the pool is free
    # for every other request while this one waits.
    for step in ("screen", "hash"):
        held, checked_out = holds[step][0]
        assert held is False, (step, holds)
        assert checked_out in (None, 0), (step, holds)

    # And the reset still did its whole job, once.
    user = (await db_session.execute(select(User).where(User.id == user_id))).scalar_one()
    await db_session.refresh(user)
    assert auth.verify_password(_NEW_PASSWORD, user.password_hash or "")
    assert user.status == "active"
    row = (
        await db_session.execute(select(PasswordReset).where(PasswordReset.user_id == user_id))
    ).scalar_one()
    assert row.consumed_at is not None


async def test_a_token_spent_while_the_hash_waited_sets_no_password(
    anon_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    reset_token: tuple[uuid.UUID, str],
    db_session: AsyncSession,
) -> None:
    """Releasing the connection between the check and the write must not reopen single use: the
    write claims the token again, so a token spent in the gap (a second tab, a second request)
    refuses this one, and the password set by the other stands."""
    user_id, raw = reset_token

    async def spend_in_the_gap(_: str) -> ScreenOutcome:
        row = (
            await db_session.execute(select(PasswordReset).where(PasswordReset.user_id == user_id))
        ).scalar_one()
        row.consumed_at = datetime.now(UTC)
        await db_session.commit()
        return ScreenOutcome.CLEAN

    monkeypatch.setattr("routers.auth.screen_password", spend_in_the_gap)
    before = (
        await db_session.execute(select(User.password_hash).where(User.id == user_id))
    ).scalar_one()

    async with anon_client as client:
        response = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw, "new_password": _NEW_PASSWORD},
        )
    assert response.status_code == 401, response.text
    assert response.json()["error"]["code"] == "RESET_TOKEN_INVALID"
    db_session.expire_all()
    after = (
        await db_session.execute(select(User.password_hash).where(User.id == user_id))
    ).scalar_one()
    assert after == before


async def test_a_full_kdf_queue_is_logged_and_counted(
    anon_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(kdf_pool, "_bcrypt_pending", kdf_pool.BCRYPT_MAX_PENDING)
    before = kdf_pool.bcrypt_refusals()
    with caplog.at_level(logging.WARNING, logger="core.kdf_pool"):
        async with anon_client as client:
            response = await client.post(
                "/api/auth/login",
                json={"email": "nobody-0572@example.test", "password": "x"},
                headers={"X-Forwarded-For": "198.51.100.72"},
            )
    assert response.status_code == 429
    assert kdf_pool.bcrypt_refusals() == before + 1

    lines = [r for r in caplog.records if r.name == "core.kdf_pool"]
    assert len(lines) == 1, [r.getMessage() for r in lines]
    line = lines[0].getMessage()
    assert "route=/api/auth/login" in line, line
    assert f"workers={kdf_pool.BCRYPT_CONCURRENCY}" in line, line
    assert f"pending={kdf_pool.BCRYPT_MAX_PENDING}" in line, line
    assert f"max_pending={kdf_pool.BCRYPT_MAX_PENDING}" in line, line
    assert "retry_after_s=1" in line, line
    # The record is about load, never about a person: no address in it.
    assert "nobody-0572" not in line and "198.51.100.72" not in line, line
