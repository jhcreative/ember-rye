"""Tests for /api/users* — the ADR-0027 role-hierarchy matrix.

Covers:
  - GET /api/users: any authenticated role can list; never leaks password_hash;
    flags `reset_email_failed` for an inactive account with a logged send
    failure (BACKLOG-0094 item 3), defaults False everywhere else.
  - POST /api/users: agency/admin can create; editor/author cannot; only
    agency may create an 'admin'; duplicate email -> EMAIL_TAKEN.
  - DELETE /api/users/{id}: agency/admin can delete; editor/author cannot;
    nobody can delete themselves; admin cannot delete another admin/agency.
  - authenticate_user tolerates a NULL password_hash (inactive account) —
    same uniform INVALID_CREDENTIALS as any other login failure, no crash.
  - GET /api/auth/me: reflects the caller's own email + role; 401 anonymous.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import authenticate_user
from core.errors import _DEFAULT_MESSAGES
from models import User
from tests.conftest import make_role_client


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


# ---- GET /api/users — shared visibility ------------------------------------


@pytest.mark.asyncio
async def test_list_users_answers_every_role(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    for role in ("agency", "admin", "editor", "author"):
        client = await make_role_client(db_session, role, f"{role}-lister@example.test")
        async with client:
            resp = await client.get("/api/users")
        assert resp.status_code == 200, f"role={role} gets an answer, not a 403"


# BACKLOG-0288 (John, 2026-09-30): "authors can only see their own work - editors can see
# everything". An author's roster is its own row; editor, admin and agency see every account. A
# filter, not a 403: the Users screen treats any non-OK answer as an error.
@pytest.mark.asyncio
async def test_an_author_reads_only_its_own_account(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    await make_role_client(db_session, "agency", "agency-roster@example.test")
    await make_role_client(db_session, "admin", "admin-roster@example.test")
    author = await make_role_client(
        db_session, "author", "pipeline@example.test", first_name="Blog", last_name="Pipeline"
    )
    async with author:
        resp = await author.get("/api/users")
    assert resp.status_code == 200
    rows = resp.json()
    assert [(r["email"], r["role"]) for r in rows] == [("pipeline@example.test", "author")]
    assert (rows[0]["first_name"], rows[0]["last_name"]) == ("Blog", "Pipeline")


@pytest.mark.asyncio
async def test_admin_and_agency_read_the_whole_roster(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    emails = {f"{r}-all@example.test" for r in ("agency", "admin", "editor", "author")}
    clients = {
        r: await make_role_client(db_session, r, f"{r}-all@example.test")
        for r in ("agency", "admin", "editor", "author")
    }
    for role in ("agency", "admin"):
        async with clients[role] as client:
            resp = await client.get("/api/users")
        assert emails <= {r["email"] for r in resp.json()}, f"{role} sees every account"


# BACKLOG-0296 R-2 (John, 2026-09-30): "remove admin user roles from editor view". An editor's
# roster is editors and authors; no admin or agency row reaches it, its own row does.
@pytest.mark.asyncio
async def test_an_editor_reads_editors_and_authors_only(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    await make_role_client(db_session, "agency", "agency-ed@example.test")
    await make_role_client(db_session, "admin", "admin-ed@example.test")
    await make_role_client(db_session, "author", "author-ed@example.test")
    editor = await make_role_client(db_session, "editor", "editor-ed@example.test")
    async with editor:
        resp = await editor.get("/api/users")
    assert resp.status_code == 200
    rows = resp.json()
    assert {r["role"] for r in rows} <= {"editor", "author"}
    emails = {r["email"] for r in rows}
    assert {"editor-ed@example.test", "author-ed@example.test"} <= emails
    assert not {"agency-ed@example.test", "admin-ed@example.test"} & emails


@pytest.mark.asyncio
async def test_list_users_never_includes_password_hash(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    client = await make_role_client(db_session, "agency", "agency-checker@example.test")
    async with client:
        resp = await client.get("/api/users")
    body = resp.json()
    assert body, "expected at least the bootstrap + newly-created rows"
    for row in body:
        assert "password_hash" not in row


@pytest.mark.asyncio
async def test_list_users_reset_email_failed_defaults_false(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """Additive schema change (RTS-2 discipline): every existing roster row still
    carries the field, defaulted False — nothing pre-existing regresses."""
    client = await make_role_client(db_session, "agency", "agency-default-checker@example.test")
    async with client:
        resp = await client.get("/api/users")
    body = resp.json()
    assert body
    for row in body:
        assert row["reset_email_failed"] is False


@pytest.mark.asyncio
async def test_list_users_flags_inactive_account_with_a_failed_reset_send(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """BACKLOG-0094 item 3: the Users screen must distinguish "never activated"
    from "activation email never arrived" — both look identical (inactive, no
    password) without this flag."""
    from core.email import EmailSendError

    target = User(
        email="stuck-inactive@example.test", role="editor", status="inactive"
    )
    db_session.add(target)
    await db_session.commit()

    def _boom(*_a, **_k):
        raise EmailSendError("simulated Resend refusal")

    monkeypatch.setattr("routers.auth.send_email", _boom)
    async with anon_client as client:
        reset_resp = await client.post(
            "/api/auth/password-reset", json={"email": "stuck-inactive@example.test"}
        )
    assert reset_resp.status_code == 200  # T-I5 — unaffected by the failure

    agency_client = await make_role_client(
        db_session, "agency", "agency-flag-checker@example.test"
    )
    async with agency_client as client:
        resp = await client.get("/api/users")
    body = resp.json()

    by_email = {row["email"]: row for row in body}
    assert by_email["stuck-inactive@example.test"]["reset_email_failed"] is True
    # A never-touched inactive account (agency-flag-checker itself is active via the
    # role helper, so use the bootstrap admin's own untouched neighbor instead — any
    # OTHER row in the roster with no logged failure must read False).
    others = [row for row in body if row["email"] != "stuck-inactive@example.test"]
    assert others, "expected at least one other roster row to compare against"
    for row in others:
        assert row["reset_email_failed"] is False


# ADR-0105 canon rule 5 (John, 2026-10-01: "always make default sort with most recent item first
# like we did in images"). The roster reads newest account first, by created_at; the Users screen
# is this endpoint's only reader, so the order is the server's, as the Images library's is. Red on
# the old `ORDER BY created_at` (oldest first).
@pytest.mark.asyncio
async def test_the_roster_reads_newest_account_first(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    now = datetime.now(UTC)
    for email, days_ago in (
        ("middle-0299@example.test", 10),
        ("oldest-0299@example.test", 30),
        ("newest-0299@example.test", 1),
    ):
        db_session.add(
            User(
                email=email,
                role="editor",
                status="active",
                created_at=now - timedelta(days=days_ago),
            )
        )
    await db_session.commit()
    client = await make_role_client(db_session, "agency", "reader-0299@example.test")
    async with client:
        resp = await client.get("/api/users")
    assert resp.status_code == 200, resp.text
    # The fixture's own accounts (the reader, the bootstrap admin) are created now, within the
    # same instant as each other; the three dated accounts are the ones whose order is pinned.
    dated = [u["email"] for u in resp.json() if u["email"].endswith("-0299@example.test")]
    assert dated[0] == "reader-0299@example.test"
    assert dated[1:] == [
        "newest-0299@example.test",
        "middle-0299@example.test",
        "oldest-0299@example.test",
    ]


# ---- POST /api/users — create permission matrix ----------------------------


@pytest.mark.asyncio
async def test_editor_and_author_cannot_create_users(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    for role in ("editor", "author"):
        client = await make_role_client(db_session, role, f"{role}-blocked@example.test")
        async with client:
            resp = await client.post(
                "/api/users",
                json={
                    "first_name": "New",
                    "last_name": "Person",
                    "email": f"nobody-{role}@example.test",
                    "role": "author",
                },
            )
        assert resp.status_code == 403, f"role={role} should not be able to create accounts"


@pytest.mark.asyncio
async def test_admin_can_create_editor_and_author_but_not_admin(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    admin_client = await make_role_client(db_session, "admin", "admin-creator@example.test")

    async with admin_client as client:
        editor_resp = await client.post(
            "/api/users",
            json={
                "first_name": "New",
                "last_name": "Editor",
                "email": "new-editor@example.test",
                "role": "editor",
            },
        )
        assert editor_resp.status_code == 201
        assert editor_resp.json()["status"] == "inactive"

        author_resp = await client.post(
            "/api/users",
            json={
                "first_name": "New",
                "last_name": "Author",
                "email": "new-author@example.test",
                "role": "author",
            },
        )
        assert author_resp.status_code == 201

        admin_attempt = await client.post(
            "/api/users",
            json={
                "first_name": "Should",
                "last_name": "Fail",
                "email": "should-not-exist@example.test",
                "role": "admin",
            },
        )
    assert admin_attempt.status_code == 403


@pytest.mark.asyncio
async def test_agency_can_create_an_admin(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    agency_client = await make_role_client(db_session, "agency", "agency-creator@example.test")
    async with agency_client as client:
        resp = await client.post(
            "/api/users",
            json={
                "first_name": "New",
                "last_name": "Admin",
                "email": "new-admin@example.test",
                "role": "admin",
            },
        )
    assert resp.status_code == 201
    assert resp.json()["role"] == "admin"


@pytest.mark.asyncio
async def test_create_duplicate_email_returns_email_taken(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    agency_client = await make_role_client(db_session, "agency", "agency-dup@example.test")
    payload = {
        "first_name": "Dup",
        "last_name": "One",
        "email": "duplicate-target@example.test",
        "role": "author",
    }
    async with agency_client as client:
        first = await client.post("/api/users", json=payload)
        assert first.status_code == 201
        second = await client.post("/api/users", json=payload)
    assert second.status_code == 409
    assert second.json() == _envelope("EMAIL_TAKEN")


@pytest.mark.asyncio
async def test_new_account_starts_inactive_with_no_password(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    agency_client = await make_role_client(db_session, "agency", "agency-inactive@example.test")
    async with agency_client as client:
        resp = await client.post(
            "/api/users",
            json={
                "first_name": "Fresh",
                "last_name": "Account",
                "email": "fresh-account@example.test",
                "role": "editor",
            },
        )
    assert resp.status_code == 201
    assert resp.json()["status"] == "inactive"

    result = await db_session.execute(
        select(User).where(User.email == "fresh-account@example.test")
    )
    user = result.scalar_one()
    assert user.password_hash is None


# ---- DELETE /api/users/{id} — delete permission matrix + self-delete guard --


@pytest.mark.asyncio
async def test_editor_and_author_cannot_delete_users(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    target = User(email="delete-target-1@example.test", role="author", status="active")
    db_session.add(target)
    await db_session.commit()

    for role in ("editor", "author"):
        client = await make_role_client(db_session, role, f"{role}-deleter@example.test")
        async with client:
            resp = await client.delete(f"/api/users/{target.id}")
        assert resp.status_code == 403


@pytest.mark.asyncio
async def test_nobody_can_delete_their_own_account(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    for role in ("agency", "admin"):
        client = await make_role_client(db_session, role, f"{role}-self-delete@example.test")
        result = await db_session.execute(
            select(User.id).where(User.email == f"{role}-self-delete@example.test")
        )
        own_id = result.scalar_one()
        async with client:
            resp = await client.delete(f"/api/users/{own_id}")
        assert resp.status_code == 403, f"{role} must not be able to delete itself"


@pytest.mark.asyncio
async def test_admin_cannot_delete_another_admin_or_agency(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    other_admin = User(email="other-admin@example.test", role="admin", status="active")
    db_session.add(other_admin)
    await db_session.commit()
    other_admin_id = other_admin.id

    result = await db_session.execute(select(User.id).where(User.role == "agency"))
    agency_id = result.scalars().first()

    admin_client = await make_role_client(db_session, "admin", "admin-attacker@example.test")
    async with admin_client as client:
        resp_admin = await client.delete(f"/api/users/{other_admin_id}")
        resp_agency = await client.delete(f"/api/users/{agency_id}")
    assert resp_admin.status_code == 403
    assert resp_agency.status_code == 403


@pytest.mark.asyncio
async def test_admin_can_delete_editor_and_author(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    editor = User(email="deletable-editor@example.test", role="editor", status="active")
    author = User(email="deletable-author@example.test", role="author", status="active")
    db_session.add_all([editor, author])
    await db_session.commit()
    editor_id, author_id = editor.id, author.id

    admin_client = await make_role_client(db_session, "admin", "admin-remover@example.test")
    async with admin_client as client:
        resp1 = await client.delete(f"/api/users/{editor_id}")
        resp2 = await client.delete(f"/api/users/{author_id}")
    assert resp1.status_code == 204
    assert resp2.status_code == 204


@pytest.mark.asyncio
async def test_delete_unknown_id_returns_404(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    agency_client = await make_role_client(db_session, "agency", "agency-404@example.test")
    async with agency_client as client:
        resp = await client.delete(f"/api/users/{uuid.uuid4()}")
    assert resp.status_code == 404


# ---- authenticate_user tolerates a NULL password_hash ----------------------


@pytest.mark.asyncio
async def test_authenticate_user_with_null_password_hash_returns_none(
    db_session: AsyncSession,
) -> None:
    """An 'inactive' account (no password set yet) must fail login exactly
    like an unknown email — no crash, no distinct signal (T-I5)."""
    inactive = User(email="inactive-login@example.test", role="author", status="inactive")
    db_session.add(inactive)
    await db_session.commit()

    result = await authenticate_user("inactive-login@example.test", "anything", db_session)
    assert result is None


@pytest.mark.asyncio
async def test_login_against_inactive_account_returns_uniform_invalid_credentials(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    inactive = User(email="inactive-http@example.test", role="editor", status="inactive")
    db_session.add(inactive)
    await db_session.commit()

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": "inactive-http@example.test", "password": "whatever-123"},
        )
    assert resp.status_code == 401
    assert resp.json() == _envelope("INVALID_CREDENTIALS")


# ---- GET /api/auth/me ------------------------------------------------------


@pytest.mark.asyncio
async def test_whoami_reflects_caller_email_and_role(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    for role in ("agency", "admin", "editor", "author"):
        client = await make_role_client(db_session, role, f"whoami-{role}@example.test")
        async with client:
            resp = await client.get("/api/auth/me")
        assert resp.status_code == 200
        assert resp.json() == {"email": f"whoami-{role}@example.test", "role": role}


@pytest.mark.asyncio
async def test_whoami_requires_authentication(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/auth/me")
    assert resp.status_code == 401


# DOD-3 L-2 (Cesar/Orly, 2026-10-01): the roster filter is an ALLOW-list. A role the code has never
# heard of reads its own row only, never the whole roster by default.
@pytest.mark.asyncio
async def test_an_unknown_role_reads_only_its_own_row(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    from routers.users import list_users

    await make_role_client(db_session, "agency", "agency-l2@example.test")
    await make_role_client(db_session, "admin", "admin-l2@example.test")
    await make_role_client(db_session, "author", "future-role-l2@example.test")  # the caller's row
    rows = await list_users(
        session=db_session, _claims={"role": "a-future-role", "sub": "future-role-l2@example.test"}
    )
    assert [r.email for r in rows] == ["future-role-l2@example.test"]
