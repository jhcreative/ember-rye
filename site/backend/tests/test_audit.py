"""SEC-03 Part B — the audit trail records security events; the write path is fail-soft.

Proves the seam end-to-end through the real login route (the event is written, carries
the actor + the middleware's correlation id, and — for a failed login — survives the
401 that follows it), plus the fail-soft guarantee of `core.audit.record_event`.
"""

from __future__ import annotations

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from core.password_reset import create_password_reset
from models import AuditLog, User
from tests._test_admin import TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD


async def _rows(db_session: AsyncSession, action: str) -> list[AuditLog]:
    result = await db_session.execute(select(AuditLog).where(AuditLog.action == action))
    return list(result.scalars().all())


@pytest.mark.asyncio
async def test_successful_login_is_audited(anon_client, db_session) -> None:
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": TEST_ADMIN_PASSWORD},
        )
    assert resp.status_code == 200

    rows = await _rows(db_session, "auth.login")
    assert len(rows) == 1
    assert rows[0].actor == TEST_ADMIN_EMAIL
    assert rows[0].request_id  # correlation id stamped by RequestGuardMiddleware


@pytest.mark.asyncio
async def test_failed_login_is_audited_and_survives_the_401(anon_client, db_session) -> None:
    """The failed-login audit is committed BEFORE the uniform 401 is raised, so it
    persists even though the request ends in an error (T-R1)."""
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
        )
    assert resp.status_code == 401

    rows = await _rows(db_session, "auth.login_failed")
    assert len(rows) == 1
    assert rows[0].actor == TEST_ADMIN_EMAIL  # the ATTEMPTED identity
    # No successful-login row was written for this attempt.
    assert await _rows(db_session, "auth.login") == []


@pytest.mark.asyncio
async def test_record_event_is_fail_soft(db_session, monkeypatch) -> None:
    """A broken audit write returns False and never raises — a security-log outage
    cannot take down the user's action (AC-SEC03.B4)."""
    from core import audit

    def _boom(*_a, **_k):
        raise RuntimeError("audit store down")

    monkeypatch.setattr(db_session, "add", _boom)
    ok = await audit.record_event(db_session, action="auth.login", actor="x@example.test")
    assert ok is False


@pytest.mark.asyncio
async def test_user_create_is_audited(admin_client, db_session) -> None:
    """Privileged write recorded (AC-B2, T-R1): provisioning an account audits it with
    the operator, the target, and the granted role."""
    async with admin_client as client:
        resp = await client.post(
            "/api/users",
            json={
                "first_name": "New",
                "last_name": "Person",
                "email": "newperson@example.test",
                "role": "author",
            },
        )
    assert resp.status_code == 201

    rows = await _rows(db_session, "user.create")
    assert len(rows) == 1
    assert rows[0].target_id == "newperson@example.test"
    assert rows[0].detail == {"role": "author"}
    assert rows[0].actor  # the operator's email


@pytest.mark.asyncio
async def test_user_delete_is_audited(admin_client, db_session) -> None:
    async with admin_client as client:
        created = await client.post(
            "/api/users",
            json={
                "first_name": "Temp",
                "last_name": "Doomed",
                "email": "doomed@example.test",
                "role": "author",
            },
        )
        assert created.status_code == 201
        deleted = await client.delete(f"/api/users/{created.json()['id']}")
    assert deleted.status_code == 204

    rows = await _rows(db_session, "user.delete")
    assert len(rows) == 1
    assert rows[0].target_id == "doomed@example.test"
    assert rows[0].detail == {"role": "author"}


@pytest.mark.asyncio
async def test_password_reset_accept_is_audited(anon_client, db_session) -> None:
    """AC-B2: a completed password reset (a credential change / account-takeover-relevant
    event) is recorded as `auth.password_reset`."""
    user = (
        await db_session.execute(select(User).where(User.email == TEST_ADMIN_EMAIL))
    ).scalar_one()
    raw_token = await create_password_reset(
        db_session, user, get_settings().PASSWORD_RESET_TTL_SECONDS
    )
    await db_session.commit()

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "A-brand-new-correct-horse-1!"},
        )
    assert resp.status_code == 200

    rows = await _rows(db_session, "auth.password_reset")
    assert len(rows) == 1
    assert rows[0].actor == TEST_ADMIN_EMAIL


@pytest.mark.asyncio
async def test_password_reset_email_failure_is_audited(
    anon_client, db_session, monkeypatch
) -> None:
    """BACKLOG-0094 item 3: a Resend failure on the password-reset request must
    leave a durable, operator-visible trace — it used to exist ONLY as a log
    line. Proves the audit row exists AND that the uniform 200 (T-I5) is
    completely unchanged by the failure."""
    from core.email import EmailSendError

    def _boom(*_a, **_k):
        raise EmailSendError("simulated Resend 403 — shared sender refuses this recipient")

    monkeypatch.setattr("routers.auth.send_email", _boom)

    user = (
        await db_session.execute(select(User).where(User.email == TEST_ADMIN_EMAIL))
    ).scalar_one()

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset", json={"email": TEST_ADMIN_EMAIL}
        )

    # The requester-facing contract is untouched by the failure.
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "message": "If that email is registered, a reset link is on its way.",
    }

    rows = await _rows(db_session, "auth.password_reset_email_failed")
    assert len(rows) == 1
    assert rows[0].target_type == "user"
    assert rows[0].target_id == str(user.id)
    # Data-minimized: no email content, no Resend response body, no secret.
    assert rows[0].detail is None


@pytest.mark.asyncio
async def test_audit_model_is_append_only(db_session) -> None:
    """Append-only contract (PQ-5): the row has one timestamp (occurred_at) and no
    updated_at — nothing in the model invites a mutation path."""
    assert hasattr(AuditLog, "occurred_at")
    assert not hasattr(AuditLog, "updated_at")
