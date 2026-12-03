"""BACKLOG-0291: a completed password reset activates the account.

`models/users.py` and `UserRead.status` both say an account "flips to 'active' the moment a
password-reset accept succeeds". Nothing did it: every account ever provisioned through ADR-0027
read "inactive" forever, and the failed-send flag keyed on "inactive" went stale.
"""

from __future__ import annotations

import importlib.util
import uuid
from pathlib import Path

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from core.password_reset import create_password_reset
from models import AuditLog, User
from tests.conftest import make_role_client

GOOD = "A-brand-new-correct-horse-battery-1!"


async def _inactive(db_session: AsyncSession, email: str = "new-author@example.test") -> User:
    user = User(id=uuid.uuid4(), email=email, password_hash=None, role="author", status="inactive")
    db_session.add(user)
    await db_session.commit()
    return user


async def _accept(client: httpx.AsyncClient, token: str, password: str) -> httpx.Response:
    return await client.post(
        "/api/auth/password-reset/accept", json={"token": token, "new_password": password}
    )


@pytest.mark.asyncio
async def test_a_completed_reset_activates_the_account(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    user = await _inactive(db_session)
    token = await create_password_reset(db_session, user, ttl_seconds=3600)
    await db_session.commit()
    async with anon_client as client:
        resp = await _accept(client, token, GOOD)
    assert resp.status_code == 200
    await db_session.refresh(user)
    assert user.status == "active"


@pytest.mark.parametrize(
    "password",
    [
        "alllowercaselongenough",  # too simple (a class missing)
        "Aa1!" + "x" * 80,  # over bcrypt's 72 bytes
    ],
)
@pytest.mark.asyncio
async def test_a_refused_password_leaves_the_account_inactive(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, password: str
) -> None:
    user = await _inactive(db_session)
    token = await create_password_reset(db_session, user, ttl_seconds=3600)
    await db_session.commit()
    async with anon_client as client:
        resp = await _accept(client, token, password)
    assert resp.status_code == 422
    await db_session.refresh(user)
    assert user.status == "inactive"
    assert user.password_hash is None


@pytest.mark.asyncio
async def test_a_bad_token_activates_nothing(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    user = await _inactive(db_session)
    async with anon_client as client:
        resp = await _accept(client, "not-a-real-token", GOOD)
    assert resp.status_code == 401
    await db_session.refresh(user)
    assert user.status == "inactive"


@pytest.mark.asyncio
async def test_an_active_account_stays_active_through_a_reset(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    user = User(
        id=uuid.uuid4(),
        email="already@example.test",
        password_hash=hash_password("Old-correct-horse-battery-2!"),
        role="editor",
        status="active",
    )
    db_session.add(user)
    await db_session.commit()
    token = await create_password_reset(db_session, user, ttl_seconds=3600)
    await db_session.commit()
    async with anon_client as client:
        assert (await _accept(client, token, GOOD)).status_code == 200
    await db_session.refresh(user)
    assert user.status == "active"


@pytest.mark.asyncio
async def test_the_failed_send_flag_clears_once_the_account_is_active(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, _override_get_session_dep: None
) -> None:
    user = await _inactive(db_session, "flagged@example.test")
    db_session.add(
        AuditLog(
            action="auth.password_reset_email_failed", target_type="user", target_id=str(user.id)
        )
    )
    token = await create_password_reset(db_session, user, ttl_seconds=3600)
    await db_session.commit()
    async with anon_client as client:
        assert (await _accept(client, token, GOOD)).status_code == 200
    agency = await make_role_client(db_session, "agency", "agency-flag@example.test")
    async with agency:
        rows = (await agency.get("/api/users")).json()
    row = next(r for r in rows if r["email"] == "flagged@example.test")
    assert (row["status"], row["reset_email_failed"]) == ("active", False)


def _backfill_sql() -> str:
    path = next(Path(__file__).resolve().parents[1].glob("migrations/versions/*_0061_*.py"))
    spec = importlib.util.spec_from_file_location("m0061", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return str(mod.BACKFILL_SQL)


@pytest.mark.asyncio
async def test_the_backfill_activates_exactly_the_inactive_rows_that_hold_a_hash(
    db_session: AsyncSession,
) -> None:
    hashed = User(
        id=uuid.uuid4(),
        email="reset-done@example.test",
        role="author",
        status="inactive",
        password_hash=hash_password("Some-correct-horse-3!"),
    )
    never = User(
        id=uuid.uuid4(),
        email="never@example.test",
        role="author",
        status="inactive",
        password_hash=None,
    )
    db_session.add_all([hashed, never])
    await db_session.commit()
    await db_session.execute(text(_backfill_sql()))
    await db_session.commit()
    statuses = dict(
        (
            await db_session.execute(
                select(User.email, User.status).where(
                    User.email.in_(["reset-done@example.test", "never@example.test"])
                )
            )
        ).all()
    )
    assert statuses == {"reset-done@example.test": "active", "never@example.test": "inactive"}
