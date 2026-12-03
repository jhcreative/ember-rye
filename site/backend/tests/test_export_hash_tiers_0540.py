"""BACKLOG-0540: an export carries no password hash above its caller's own tier (John, 2026-12-02).

ADR-0053 constraint 4 ports every user's bcrypt hash so a rebuilt site needs no re-invite. John's
ruling bounds who may carry them: an admin's export leaves out every hash above the admin's tier
(the agency's), and keeps its own, its peers' and every tier below. An agency export, and the
operator's CLI export on the box, still carry every hash, so the top tier's round trip is unchanged.

An omitted hash travels as null: the account ports, provisioned and without a password, and its
owner sets one through the reset flow on the rebuilt site.
"""

from __future__ import annotations

import io
import json
import tarfile
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password, require_account_manager
from core.config import get_settings
from core.password_screening import ScreenOutcome
from core.portability.export import (
    CLI_OPERATOR,
    build_export,
    report_accounts_without_password,
    write_export,
)
from core.portability.importer import apply_import
from core.portability.sealed import MAGIC, unseal
from main import app
from models.users import User
from tests.conftest import make_role_client

PASSPHRASE = "a-long-enough-passphrase-0540"
# make_role_client's account password (tests/conftest.py).
ROLE_CLIENT_PASSWORD = "not-exercised-password-123"
AGENCY_PASSWORD = "Agency-0540-password!"

_ADMIN = "admin-0540@example.test"
_PEER = "peer-admin-0540@example.test"
_EDITOR = "editor-0540@example.test"


async def _seed(db_session: AsyncSession) -> dict[str, str]:
    """A peer admin and an editor beside the bootstrap agency account; their stored hashes."""
    for email, role in ((_PEER, "admin"), (_EDITOR, "editor")):
        db_session.add(
            User(
                email=email,
                password_hash=hash_password(f"Seeded-{role}-0540!"),
                role=role,
                status="active",
            )
        )
    await db_session.commit()
    rows = (await db_session.execute(select(User.email, User.password_hash))).all()
    return {email: pw for email, pw in rows if pw}


def _users_in(blob: bytes) -> dict[str, dict[str, Any]]:
    opened = unseal(blob, PASSPHRASE)
    with tarfile.open(fileobj=io.BytesIO(opened), mode="r:gz") as archive:
        member = archive.extractfile("./export.json")
        assert member is not None
        export = json.loads(member.read())
    return {u["email"]: u for u in export["content"]["users"]}


async def test_an_admin_export_carries_no_hash_above_the_admin_tier(
    _override_get_session_dep: None, db_session: AsyncSession
) -> None:
    admin = await make_role_client(db_session, "admin", _ADMIN)
    stored = await _seed(db_session)
    agency_email = get_settings().ADMIN_EMAIL.strip().lower()

    async with admin as client:
        response = await client.post(
            "/api/portability/export",
            json={"password": ROLE_CLIENT_PASSWORD, "passphrase": PASSPHRASE},
        )
    assert response.status_code == 200, response.text
    users = _users_in(response.content)

    # Every account still ports; only the agency's credential stays home.
    assert set(users) == set(stored)
    assert users[agency_email]["password_hash"] is None
    assert users[agency_email]["role"] == "agency"
    # Its own tier and every tier below travel intact.
    for email in (_ADMIN, _PEER, _EDITOR):
        assert users[email]["password_hash"] == stored[email], email


async def test_an_agency_export_still_carries_every_hash(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    agency_email = get_settings().ADMIN_EMAIL.strip().lower()
    agency = (await db_session.execute(select(User).where(User.email == agency_email))).scalar_one()
    agency.password_hash = hash_password(AGENCY_PASSWORD)
    await db_session.commit()
    db_session.add(
        User(
            email=_ADMIN,
            password_hash=hash_password("Seeded-admin-0540!"),
            role="admin",
            status="active",
        )
    )
    await db_session.commit()
    stored = await _seed(db_session)

    async with admin_client as client:
        response = await client.post(
            "/api/portability/export",
            json={"password": AGENCY_PASSWORD, "passphrase": PASSPHRASE},
        )
    assert response.status_code == 200, response.text
    users = _users_in(response.content)
    assert {email: u["password_hash"] for email, u in users.items()} == stored


@pytest.mark.parametrize("caller", [CLI_OPERATOR, "agency"])
async def test_the_operator_and_agency_build_carries_every_hash(
    db_session: AsyncSession, caller: str
) -> None:
    """The CLI on the box (no caller) and the agency tier: ADR-0053 constraint 4 as written."""
    stored = await _seed(db_session)
    export = await build_export(db_session, caller_role=caller)
    carried = {u["email"]: u["password_hash"] for u in export["content"]["users"]}
    assert carried == stored


@pytest.mark.parametrize("caller", ["editor", "author", "client", "no-such-role"])
async def test_a_caller_below_admin_carries_no_hash_at_all(
    db_session: AsyncSession, caller: str
) -> None:
    """Fail closed: the route admits only agency and admin, so any other caller is a new door
    someone opened later, and it carries no credential until someone decides it should."""
    await _seed(db_session)
    export = await build_export(db_session, caller_role=caller)
    assert all(u["password_hash"] is None for u in export["content"]["users"])


# --- Cesar's cold review (2026-12-02): no role is never the operator ---------------------------


async def test_a_build_with_no_caller_role_carries_no_hash(db_session: AsyncSession) -> None:
    """Fail closed: a caller whose role is missing (None) is nobody, not the CLI operator."""
    await _seed(db_session)
    nobody: Any = None
    export = await build_export(db_session, caller_role=nobody)
    assert all(u["password_hash"] is None for u in export["content"]["users"])


async def test_a_route_caller_whose_claims_carry_no_role_exports_no_hash(
    _override_get_session_dep: None, db_session: AsyncSession
) -> None:
    """The route reads the role it was given, never a default. Claims without a role (a gate
    written later that forgets it) must not reach the export as the operator."""
    admin = await make_role_client(db_session, "admin", _ADMIN)
    await _seed(db_session)

    async def roleless() -> dict[str, Any]:
        return {"sub": _ADMIN}

    app.dependency_overrides[require_account_manager] = roleless
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test", cookies=admin.cookies
        ) as client:
            response = await client.post(
                "/api/portability/export",
                json={"password": ROLE_CLIENT_PASSWORD, "passphrase": PASSPHRASE},
            )
    finally:
        app.dependency_overrides.pop(require_account_manager, None)
    assert response.status_code != 200
    assert MAGIC not in response.content


async def test_an_account_ported_without_its_hash_signs_in_after_a_reset(
    _override_get_session_dep: None,
    db_session: AsyncSession,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Import, reset, sign in: the path John's ruling promises the agency account. The import
    names every account that arrived without a password, so the operator knows whom to tell."""
    await _seed(db_session)
    agency_email = get_settings().ADMIN_EMAIL.strip().lower()

    export = await write_export(db_session, tmp_path / "out", caller_role="admin")
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    report_accounts_without_password(export["content"]["users"])  # as _main does, after commit
    report = capsys.readouterr().err
    assert agency_email in report, report
    assert _PEER not in report and _EDITOR not in report, report

    db_session.expire_all()
    agency = (await db_session.execute(select(User).where(User.email == agency_email))).scalar_one()
    assert agency.password_hash is None

    sent: list[str] = []
    monkeypatch.setattr(
        "routers.auth.send_email",
        lambda settings, *, to, subject, html, text: sent.append(text),
    )
    monkeypatch.setattr("routers.auth.screen_password", _clean)
    new_password = "Rebuilt-site-0540-pass!"
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        asked = await client.post("/api/auth/password-reset", json={"email": agency_email})
        assert asked.status_code == 200
        assert len(sent) == 1, "no reset mail for the ported account"
        token = sent[0].split("token=")[1].split()[0]
        accepted = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": token, "new_password": new_password},
        )
        assert accepted.status_code == 200, accepted.text
        signed_in = await client.post(
            "/api/auth/login", json={"email": agency_email, "password": new_password}
        )
    assert signed_in.status_code == 200, signed_in.text


async def test_an_import_names_no_account_before_its_commit(
    db_session: AsyncSession, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Cesar's re-review: the NO PASSWORD report runs after the commit (in `_main`), never inside
    `apply_import`, so an import that rolls back names no account as having arrived."""
    await _seed(db_session)
    export = await write_export(db_session, tmp_path / "out", caller_role="admin")
    capsys.readouterr()
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.rollback()
    assert "NO PASSWORD" not in capsys.readouterr().err


async def _clean(_: str) -> ScreenOutcome:
    return ScreenOutcome.CLEAN
