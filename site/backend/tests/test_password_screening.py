"""Tests for core.password_screening — known-breached-password screening (BACKLOG-0001).

Two layers, deliberately:

  1. The module itself, against a stubbed transport. This is where the security
     PROPERTIES are asserted — that only five hex characters leave the process, that
     a padding entry cannot manufacture a false breach, and that every failure mode
     lands on UNAVAILABLE rather than on a silent CLEAN.
  2. The route, `POST /api/auth/password-reset/accept`, with `screen_password`
     patched by name. This is where the BEHAVIOUR is asserted — the 422, the
     fail-open, and the fact that a refusal does not burn the caller's reset token.

Nothing here touches the network. `conftest.py` disables screening globally for the
suite; the tests below re-enable it on the cached settings object for their own
duration only.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password, verify_password
from core.config import get_settings
from core.errors import _DEFAULT_MESSAGES
from core.password_reset import create_password_reset
from core.password_screening import ScreenOutcome, screen_password
from models import User

# A password whose digest we compute rather than hardcode — a hardcoded SHA-1 in a
# test is a number nobody can check by eye, and if the split ever changed the test
# would keep passing against its own stale constant.
_CANDIDATE = "correct horse battery staple"
_DIGEST = hashlib.sha1(_CANDIDATE.encode("utf-8")).hexdigest().upper()  # noqa: S324 — the breach corpus is indexed by SHA-1
_PREFIX, _SUFFIX = _DIGEST[:5], _DIGEST[5:]


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


@pytest.fixture
def screening_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """Re-enable screening on the lru_cached settings instance for one test."""
    monkeypatch.setattr(get_settings(), "PASSWORD_SCREENING_ENABLED", True)


def _stub_corpus(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
    seen: list[httpx.Request] | None = None,
) -> None:
    """Point `httpx.AsyncClient` at a MockTransport running `handler`.

    Patches the attribute on the `httpx` module itself — the same module object
    `core.password_screening` imported, so its `httpx.AsyncClient(...)` call picks the
    stub up. (Reaching through `password_screening.httpx` would be the same object at
    runtime but is a re-export mypy --strict refuses.) monkeypatch restores it.

    Records every outgoing request into `seen` so a test can assert on what was actually
    put on the wire — the k-anonymity property is about what LEAVES, so it has to be
    checked against the request, not against the code that built it.
    """

    def _record(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return handler(request)

    class _StubClient(httpx.AsyncClient):
        def __init__(self, **kwargs: Any) -> None:
            kwargs.pop("transport", None)
            super().__init__(transport=httpx.MockTransport(_record), **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _StubClient)


def _body(*entries: tuple[str, int]) -> str:
    return "\r\n".join(f"{suffix}:{count}" for suffix, count in entries)


def _stored_hash(user: User) -> str:
    """The user's password hash, asserted present.

    `User.password_hash` is `str | None` — NULL is the provisioned-but-inactive state
    (ADR-0027). Every caller below has just completed or refused a reset, so a NULL here
    would mean the account was left credential-less, which is worth failing on explicitly
    rather than silently passing `None` into a verify.
    """
    assert user.password_hash is not None, "the account must still have a password set"
    return user.password_hash


# ---- The module: security properties ---------------------------------------


@pytest.mark.asyncio
async def test_only_the_five_char_prefix_ever_leaves_the_process(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The k-anonymity guarantee, asserted against the actual outbound request.

    This is the whole privacy argument for using a remote corpus at all. If the
    suffix, the full digest, or (catastrophically) the password itself ever appeared
    in the URL, the control would be worse than not screening — it would be an
    exfiltration channel wearing a security control's name.
    """
    seen: list[httpx.Request] = []
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(200, text=_body(("F" * 35, 3))), seen)

    await screen_password(_CANDIDATE)

    assert len(seen) == 1
    wire = str(seen[0].url)
    assert wire.endswith(f"/{_PREFIX}")
    assert _SUFFIX not in wire
    assert _DIGEST not in wire
    assert _CANDIDATE not in wire
    # Padding is requested, so response SIZE does not narrow the bucket either.
    assert seen[0].headers.get("Add-Padding") == "true"


@pytest.mark.asyncio
async def test_matching_suffix_with_occurrences_is_breached(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_corpus(
        monkeypatch,
        lambda _r: httpx.Response(200, text=_body(("A" * 35, 1), (_SUFFIX, 42_000))),
    )
    assert await screen_password(_CANDIDATE) is ScreenOutcome.BREACHED


@pytest.mark.asyncio
async def test_absent_suffix_is_clean(screening_on: None, monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_corpus(
        monkeypatch,
        lambda _r: httpx.Response(200, text=_body(("A" * 35, 1), ("B" * 35, 9))),
    )
    assert await screen_password(_CANDIDATE) is ScreenOutcome.CLEAN


@pytest.mark.asyncio
async def test_zero_count_padding_entry_is_not_a_breach(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The trap `Add-Padding: true` sets, and the reason the count is parsed at all.

    Padded responses carry synthetic suffixes with an occurrence count of ZERO. A
    naive implementation matches on the suffix alone and reports a breach that never
    happened — locking a user out of a perfectly good password, with a message
    telling them it was found in a data breach. Confidently, and wrongly.
    """
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(200, text=_body((_SUFFIX, 0))))
    assert await screen_password(_CANDIDATE) is ScreenOutcome.CLEAN


@pytest.mark.asyncio
async def test_lowercase_suffix_in_response_still_matches(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Hex case is not part of the contract — a mirror may serve lowercase."""
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(200, text=_body((_SUFFIX.lower(), 7))))
    assert await screen_password(_CANDIDATE) is ScreenOutcome.BREACHED


@pytest.mark.asyncio
async def test_server_error_is_unavailable_not_clean(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A 503 must never read as "this password is fine" (PQ-5)."""
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(503, text="down"))
    assert await screen_password(_CANDIDATE) is ScreenOutcome.UNAVAILABLE


@pytest.mark.asyncio
async def test_redirect_is_unavailable_not_followed(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`follow_redirects=False` — a 30x is an unexpected answer, not a detour."""
    _stub_corpus(
        monkeypatch,
        lambda _r: httpx.Response(302, headers={"location": "https://elsewhere.test/x"}),
    )
    assert await screen_password(_CANDIDATE) is ScreenOutcome.UNAVAILABLE


@pytest.mark.asyncio
async def test_transport_failure_is_unavailable(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    _stub_corpus(monkeypatch, _boom)
    assert await screen_password(_CANDIDATE) is ScreenOutcome.UNAVAILABLE


@pytest.mark.asyncio
async def test_malformed_count_is_not_a_breach(
    screening_on: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An unparseable line is no evidence — we do not guess a breach into existence."""
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(200, text=f"{_SUFFIX}:notanumber"))
    assert await screen_password(_CANDIDATE) is ScreenOutcome.CLEAN


@pytest.mark.asyncio
async def test_disabled_makes_no_request_at_all(monkeypatch: pytest.MonkeyPatch) -> None:
    """Opting out must be a real opt-out, not a call whose result is discarded."""
    seen: list[httpx.Request] = []
    _stub_corpus(monkeypatch, lambda _r: httpx.Response(200, text=_body((_SUFFIX, 9))), seen)
    monkeypatch.setattr(get_settings(), "PASSWORD_SCREENING_ENABLED", False)

    assert await screen_password(_CANDIDATE) is ScreenOutcome.UNAVAILABLE
    assert seen == []


# ---- The route: behaviour --------------------------------------------------

_USER_EMAIL = "screened@example.test"
_OLD_PASSWORD = "the-original-password"
_BREACHED = "Password1234!"
# Composition-compliant (2026-08-08): the four-class rule is checked BEFORE the corpus,
# so a fresh-but-simple password would 422 as PASSWORD_TOO_SIMPLE and these tests would
# never reach the screening they exist to exercise.
_FRESH = "A perfectly serviceable new one 1!"


@pytest.fixture
async def reset_user(db_session: AsyncSession) -> User:
    import uuid

    user = User(
        id=uuid.uuid4(),
        email=_USER_EMAIL,
        password_hash=hash_password(_OLD_PASSWORD),
        role="client",
    )
    db_session.add(user)
    await db_session.commit()
    return user


def _outcome(monkeypatch: pytest.MonkeyPatch, outcome: ScreenOutcome) -> None:
    """Patch the name the router calls (tests/test_feeds.py's convention)."""

    async def _fake(_plaintext: str) -> ScreenOutcome:
        return outcome

    monkeypatch.setattr("routers.auth.screen_password", _fake)


@pytest.mark.asyncio
async def test_breached_password_is_refused_with_a_reason(
    anon_client: httpx.AsyncClient,
    reset_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw_token = await create_password_reset(db_session, reset_user, ttl_seconds=3600)
    await db_session.commit()
    _outcome(monkeypatch, ScreenOutcome.BREACHED)

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": _BREACHED},
        )

    assert resp.status_code == 422
    assert resp.json() == _envelope("PASSWORD_BREACHED")
    # The message must say WHY — the user has to know what to change.
    assert "data breach" in resp.json()["error"]["message"]

    await db_session.refresh(reset_user)
    assert verify_password(_OLD_PASSWORD, _stored_hash(reset_user)) is True


@pytest.mark.asyncio
async def test_breached_password_does_not_burn_the_token(
    anon_client: httpx.AsyncClient,
    reset_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The claim the route's comment makes, proven rather than asserted.

    `consume_password_reset` marks the row consumed BEFORE the screening runs, so
    whether a refusal costs the user their emailed link depends entirely on
    `core.db.get_session` rolling back on the raised AppError. It does — but that is
    a non-local guarantee two modules away, and the comment that previously sat at
    this spot in the router claimed the opposite ("the token was already consumed
    above; that's fine"). This test is the evidence, and it is what stops a future
    change to the session dependency from quietly making every refusal cost a fresh
    round-trip through the user's inbox.

    Honest limit of this evidence: the suite runs against conftest's
    `_override_get_session_dep`, which REPLICATES production's
    try/yield/commit/except/rollback lifecycle rather than being it. So this proves
    the semantics the app is built on, and would not catch the two copies drifting
    apart. Fixing that means testing the real dependency against a real engine,
    which is a bigger change than this story — recorded here rather than implied
    away.
    """
    raw_token = await create_password_reset(db_session, reset_user, ttl_seconds=3600)
    await db_session.commit()

    # One client for both calls — `anon_client` is a context manager that cannot be
    # reopened once closed, and the point of this test is two requests in sequence.
    async with anon_client as client:
        _outcome(monkeypatch, ScreenOutcome.BREACHED)
        refused = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": _BREACHED},
        )
        assert refused.status_code == 422

        # SAME token, a password that passes. It must still work.
        _outcome(monkeypatch, ScreenOutcome.CLEAN)
        accepted = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": _FRESH},
        )

    assert accepted.status_code == 200
    await db_session.refresh(reset_user)
    assert verify_password(_FRESH, _stored_hash(reset_user)) is True


@pytest.mark.asyncio
async def test_corpus_outage_lets_the_reset_through(
    anon_client: httpx.AsyncClient,
    reset_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fail open. A client locked out of their own site by a third party's downtime
    is the worse outcome, and the one this product would actually have to answer for."""
    raw_token = await create_password_reset(db_session, reset_user, ttl_seconds=3600)
    await db_session.commit()
    _outcome(monkeypatch, ScreenOutcome.UNAVAILABLE)

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": _FRESH},
        )

    assert resp.status_code == 200
    await db_session.refresh(reset_user)
    assert verify_password(_FRESH, _stored_hash(reset_user)) is True
