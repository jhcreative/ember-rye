"""BACKLOG-0218 — deleting or demoting an account ends what its live session may do.

Orly O-4 / T-1: the `role` claim was a login-time snapshot that `renew` copied forward, and
deleting an account left its `user_sessions` row in place. So a removed person kept a working
cookie — and a demoted one kept its OLD privileges — for up to the 12-hour absolute ceiling.

What these pin:
  AC-1  delete via the API → the account's session row is gone and its next request is 401.
  AC-1b an account row removed any OTHER way (SQL, a restore) → 401 too (require_user's
        second wall: no `users` row, no session).
  AC-2  a role change takes effect on the NEXT request: /me reports the new role and an
        editor-tier route refuses a demoted editor.
  AC-3  renew never re-issues a role the account no longer holds.
"""

from __future__ import annotations

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import SESSION_COOKIE_NAME, decode_jwt
from core.config import get_settings
from core.sessions import session_exists
from models import User
from tests.conftest import make_role_client


@pytest.mark.asyncio
async def test_ac1_deleting_an_account_ends_its_session_now(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    victim_email = "leaver-author@example.test"
    victim = await make_role_client(db_session, "author", victim_email)
    operator = await make_role_client(db_session, "agency", "operator-0218@example.test")
    async with victim:
        assert (await victim.get("/api/auth/me")).status_code == 200

        victim_id = (
            await db_session.execute(select(User.id).where(User.email == victim_email))
        ).scalar_one()
        async with operator:
            assert (await operator.delete(f"/api/users/{victim_id}")).status_code == 204

        assert not await session_exists(db_session, victim_email)
        # Same cookie, one request later: refused, not honoured until the 12-hour ceiling.
        assert (await victim.get("/api/auth/me")).status_code == 401
        assert (await victim.post("/api/auth/renew")).status_code == 401


@pytest.mark.asyncio
async def test_ac1b_an_account_removed_outside_the_api_cannot_use_its_session(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    email = "sql-removed@example.test"
    client = await make_role_client(db_session, "editor", email)
    # Removed the way the route does NOT: a direct delete leaves the session row behind.
    await db_session.execute(delete(User).where(User.email == email))
    await db_session.commit()
    assert await session_exists(db_session, email)  # the row really is still there
    async with client:
        assert (await client.get("/api/auth/me")).status_code == 401


@pytest.mark.asyncio
async def test_ac2_a_demotion_takes_effect_on_the_next_request(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    email = "demoted-editor@example.test"
    client = await make_role_client(db_session, "editor", email)
    async with client:
        # Editor tier today: site settings (require_editor) accepts an empty PATCH.
        assert (await client.put("/api/site-settings", json={})).status_code == 200

        await db_session.execute(update(User).where(User.email == email).values(role="author"))
        await db_session.commit()

        me = await client.get("/api/auth/me")
        assert me.status_code == 200
        assert me.json()["role"] == "author"
        # The token still SAYS editor; the account no longer is one.
        assert (await client.put("/api/site-settings", json={})).status_code == 403


@pytest.mark.asyncio
async def test_ac3_renew_reissues_the_accounts_current_role_not_the_tokens(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    email = "renew-demoted@example.test"
    client = await make_role_client(db_session, "admin", email)
    await db_session.execute(update(User).where(User.email == email).values(role="editor"))
    await db_session.commit()
    async with client:
        resp = await client.post("/api/auth/renew")
        assert resp.status_code == 200
        token = resp.cookies.get(SESSION_COOKIE_NAME)
        assert token, "renew must set a fresh session cookie"
        assert decode_jwt(token, get_settings().JWT_SECRET)["role"] == "editor"


@pytest.mark.asyncio
async def test_a_promotion_also_takes_effect_without_a_new_login(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The symmetric case, pinned so nobody 'fixes' 0218 by refusing any role mismatch:
    the account's role is the truth in both directions."""
    email = "promoted-author@example.test"
    client = await make_role_client(db_session, "author", email)
    async with client:
        assert (await client.put("/api/site-settings", json={})).status_code == 403
        await db_session.execute(update(User).where(User.email == email).values(role="editor"))
        await db_session.commit()
        assert (await client.put("/api/site-settings", json={})).status_code == 200


@pytest.mark.asyncio
async def test_a_reprovisioned_address_does_not_inherit_a_stale_session(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Orly's L-1 on 0218: an account removed OUTSIDE the API leaves its session row, and
    re-provisioning the same address must not revive the old cookie under the new account."""
    email = "returning@example.test"
    stale = await make_role_client(db_session, "author", email)
    await db_session.execute(delete(User).where(User.email == email))
    await db_session.commit()
    assert await session_exists(db_session, email)

    operator = await make_role_client(db_session, "agency", "provisioner@example.test")
    async with operator:
        created = await operator.post(
            "/api/users",
            json={"email": email, "first_name": "New", "last_name": "Person", "role": "editor"},
        )
        assert created.status_code == 201
    assert not await session_exists(db_session, email)
    async with stale:
        assert (await stale.get("/api/auth/me")).status_code == 401
