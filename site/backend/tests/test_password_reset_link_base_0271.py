"""BACKLOG-0271 — the password-reset link must name a host.

WHAT THIS DEFENDS AGAINST. The link was `f"{APP_BASE_URL}/reset-password?token=…"`, and
APP_BASE_URL defaults to "" and sits commented out in the scaffold's .env. Every box that never
set it — rockstarblends.com since its cutover — emailed `http:///reset-password?token=…`: a
link no mail client can open, sent with a 200, so the route reported success while the person
locked out stayed locked out. Found in production 2026-09-30.

The fix resolves the base from APP_BASE_URL, else ORIGIN (the public origin every instance's
.env already carries for the frontend's CSRF check), and REFUSES loudly when neither names a
host — before the account lookup, so the refusal is identical for every email (T-I5 holds).

No test here prints or asserts on a real token: the captured link is checked up to `token=`.
"""

from __future__ import annotations

import logging
import uuid

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from core.config import get_settings, public_base_url
from core.errors import _DEFAULT_MESSAGES
from models import PasswordReset, User

_EMAIL = "locked-out@example.test"
_URL = "/api/auth/password-reset"


@pytest.fixture
async def locked_out(db_session: AsyncSession) -> User:
    user = User(id=uuid.uuid4(), email=_EMAIL, password_hash=hash_password("x" * 24), role="client")
    db_session.add(user)
    await db_session.commit()
    return user


def _base(monkeypatch: pytest.MonkeyPatch, *, app_base_url: str, origin: str) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "APP_BASE_URL", app_base_url)
    monkeypatch.setattr(settings, "ORIGIN", origin)


def _capture(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    links: list[str] = []

    def _send(settings: object, *, to: str, subject: str, html: str, text: str) -> None:
        links.extend(line for line in text.split() if "/reset-password?token=" in line)

    monkeypatch.setattr("routers.auth.send_email", _send)
    return links


def _prefix(link: str) -> str:
    """The link up to and including `token=` — never the token itself."""
    return link.split("token=", 1)[0] + "token="


@pytest.mark.parametrize(
    ("app_base_url", "origin", "expected"),
    [
        ("", "https://example.com", "https://example.com"),  # the RSB case: ORIGIN only
        ("", "https://example.com/", "https://example.com"),  # a trailing slash is stripped
        ("https://app.example.com/", "https://example.com", "https://app.example.com"),
        ("  ", "https://example.com", "https://example.com"),  # blank is unset
    ],
)
def test_public_base_url_resolves_app_base_url_then_origin(
    monkeypatch: pytest.MonkeyPatch, app_base_url: str, origin: str, expected: str
) -> None:
    _base(monkeypatch, app_base_url=app_base_url, origin=origin)
    assert public_base_url(get_settings()) == expected


@pytest.mark.parametrize(
    ("app_base_url", "origin"),
    [
        ("", ""),
        ("", "https://"),
        ("/reset", ""),
        ("", "example.com"),
        # PR #240 S-1: netloc is not a host. Each of these has a netloc and no clickable host,
        # or would carry the token somewhere a link must not put it.
        ("https://@", ""),  # empty userinfo, no host
        ("https://:443", ""),  # a port, no host
        ("https://user@evil.example", ""),  # userinfo: the host a reader sees is not the host
        ("https://x.com/#", ""),  # fragment: the token would land after the '#'
        ("https://x.com/?a=b", ""),  # query: the path would land inside a query value
    ],
)
def test_no_host_is_no_base(
    monkeypatch: pytest.MonkeyPatch, app_base_url: str, origin: str
) -> None:
    """`https://` alone is what ORIGIN renders to when DOMAIN was blank; a bare host has no
    scheme; userinfo, a query or a fragment each make the joined link say something other than
    "this host, this path". None of them is a base."""
    _base(monkeypatch, app_base_url=app_base_url, origin=origin)
    assert public_base_url(get_settings()) is None


async def test_the_emailed_link_uses_origin_when_app_base_url_is_empty(
    anon_client: httpx.AsyncClient, locked_out: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    _base(monkeypatch, app_base_url="", origin="https://example.com")
    links = _capture(monkeypatch)
    async with anon_client as client:
        resp = await client.post(_URL, json={"email": _EMAIL})
    assert resp.status_code == 200
    assert [_prefix(link) for link in links] == ["https://example.com/reset-password?token="]


@pytest.mark.parametrize("email", [_EMAIL, "nobody@example.test"])
async def test_no_base_refuses_before_anything_is_sent_or_stored(
    anon_client: httpx.AsyncClient,
    locked_out: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    email: str,
) -> None:
    """Both empty: no email, no token row, and an honest 503 — the SAME for a real account and
    an unknown one, because the check runs before the lookup (T-I5)."""
    _base(monkeypatch, app_base_url="", origin="")
    links = _capture(monkeypatch)
    async with anon_client as client:
        resp = await client.post(_URL, json={"email": email})
    assert resp.status_code == 503
    assert resp.json() == {
        "error": {"code": "RESET_UNAVAILABLE", "message": _DEFAULT_MESSAGES["RESET_UNAVAILABLE"]}
    }
    assert links == []
    assert await db_session.scalar(select(func.count()).select_from(PasswordReset)) == 0


async def test_the_refusal_is_logged_without_any_config_value_or_email(
    anon_client: httpx.AsyncClient,
    locked_out: User,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """PR #240 J-1. The ERROR line is the operator's only signal that resets are refused, so it
    must exist — and it names the missing settings, never their values or the address asked
    for (a rejected value can still be a secret-bearing URL, e.g. userinfo)."""
    _base(monkeypatch, app_base_url="https://user:hunter2@evil.example", origin="")
    _capture(monkeypatch)
    with caplog.at_level(logging.ERROR, logger="routers.auth"):
        async with anon_client as client:
            resp = await client.post(_URL, json={"email": _EMAIL})
    assert resp.status_code == 503
    records = [r for r in caplog.records if r.name == "routers.auth" and r.levelno == logging.ERROR]
    assert len(records) == 1
    line = records[0].getMessage()
    assert "APP_BASE_URL" in line and "ORIGIN" in line
    for leaked in ("hunter2", "evil.example", "user", _EMAIL):
        assert leaked not in line
