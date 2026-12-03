"""Tests for ADR-0026 — self-serve password reset (request + accept).

Covers:
  - Uniform response shape for existing vs. unknown email (T-I5 anti-enumeration
    — the core property this endpoint exists to guarantee).
  - Email is actually attempted for a real account, never for an unknown one.
  - A Resend failure never changes the response the caller sees.
  - Rate limiting trips after the per-IP budget (core.rate_limit).
  - Accept: valid token succeeds, invalidates existing sessions, and sets a
    working new password. Unknown/expired/consumed tokens collapse to the SAME
    uniform error (T-I5-family).
  - Over-length password is rejected as PASSWORD_TOO_LONG, not silently truncated
    and not as a bare VALIDATION_ERROR (BACKLOG-0001).

Breach screening has its own file, tests/test_password_screening.py — including
the route-level cases (422 on a hit, fail-open on an outage, and the proof that a
refusal does not burn the caller's token).

Follows this repo's established httpx-outbound mocking convention
(`monkeypatch.setattr` on the imported name, see tests/test_feeds.py's
`_patch_connector`) rather than introducing a new HTTP-mocking dependency —
`send_email` is patched at `routers.auth.send_email`, the name the router
actually calls.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password, verify_password
from core.errors import _DEFAULT_MESSAGES
from core.password_reset import create_password_reset
from core.sessions import session_exists, start_session
from models import PasswordReset, User

_OTHER_EMAIL = "client@example.test"
_OTHER_PASSWORD = "another-correct-horse-battery"


def _envelope(code: str) -> dict[str, object]:
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}


# Rate-limiter reset moved to conftest.py's global `_reset_rate_limiters`
# (autouse) — login_limiter needed the same treatment (closing C-1) and a
# file-local fixture only covering one limiter/one file no longer matched
# the actual blast radius. See that fixture's docstring.


@pytest.fixture
async def other_user(db_session: AsyncSession) -> User:
    """A second account, distinct from the bootstrap admin — proves the flow
    works for any user, not just the one `_test_engine` seeds automatically."""
    user = User(
        id=uuid.uuid4(),
        email=_OTHER_EMAIL,
        password_hash=hash_password(_OTHER_PASSWORD),
        role="client",
    )
    db_session.add(user)
    await db_session.commit()
    return user


# ---- Request — uniform response (T-I5) -------------------------------------


@pytest.mark.asyncio
async def test_request_reset_existing_and_unknown_email_return_identical_body(
    anon_client: httpx.AsyncClient,
    other_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The core property: nothing in the response distinguishes the two cases."""
    monkeypatch.setattr("routers.auth.send_email", lambda *a, **k: None)

    async with anon_client as client:
        existing = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
        unknown = await client.post(
            "/api/auth/password-reset", json={"email": "nobody@example.test"}
        )

    assert existing.status_code == unknown.status_code == 200
    assert existing.json() == unknown.json()
    assert existing.json() == {
        "status": "ok",
        "message": "If that email is registered, a reset link is on its way.",
    }


@pytest.mark.asyncio
async def test_request_reset_sends_email_only_for_a_real_account(
    anon_client: httpx.AsyncClient,
    other_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent_to: list[str] = []
    monkeypatch.setattr(
        "routers.auth.send_email",
        lambda settings, *, to, subject, html, text: sent_to.append(to),
    )

    async with anon_client as client:
        await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
        await client.post("/api/auth/password-reset", json={"email": "nobody@example.test"})

    assert sent_to == [_OTHER_EMAIL]


@pytest.mark.asyncio
async def test_request_reset_creates_a_token_row_for_the_matched_user(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("routers.auth.send_email", lambda *a, **k: None)

    async with anon_client as client:
        resp = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
    assert resp.status_code == 200

    result = await db_session.execute(
        select(PasswordReset).where(PasswordReset.user_id == other_user.id)
    )
    rows = result.scalars().all()
    assert len(rows) == 1
    assert rows[0].consumed_at is None


@pytest.mark.asyncio
async def test_request_reset_email_send_failure_still_returns_uniform_200(
    anon_client: httpx.AsyncClient,
    other_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A Resend outage must never surface to the caller — see routers/auth.py's
    comment on why (it would leak account existence at the exact moment the
    provider fails, the worst possible time for a new information leak)."""
    from core.email import EmailSendError

    def _boom(*args: object, **kwargs: object) -> None:
        raise EmailSendError("simulated Resend outage")

    monkeypatch.setattr("routers.auth.send_email", _boom)

    async with anon_client as client:
        resp = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
    assert resp.status_code == 200
    assert resp.json() == {
        "status": "ok",
        "message": "If that email is registered, a reset link is on its way.",
    }


# ---- Request — rate limiting -------------------------------------------------


@pytest.mark.asyncio
async def test_request_reset_rate_limited_after_budget(
    anon_client: httpx.AsyncClient,
    other_user: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """5 requests/min/IP (core.rate_limit.password_reset_limiter); the 6th 429s."""
    monkeypatch.setattr("routers.auth.send_email", lambda *a, **k: None)

    async with anon_client as client:
        for _ in range(5):
            resp = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
            assert resp.status_code == 200
        sixth = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})

    assert sixth.status_code == 429
    assert sixth.json() == _envelope("RATE_LIMITED")


# ---- Accept -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_accept_valid_token_changes_password_and_invalidates_sessions(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    raw_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    # Give the account a live session — accept must kill it (forced re-login).
    await start_session(db_session, other_user.email, uuid.uuid4())
    await db_session.commit()

    new_password = "A-brand-new-correct-horse-battery-1!"
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": new_password},
        )

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "sessions_invalidated": True}

    await db_session.refresh(other_user)
    assert other_user.password_hash is not None
    assert verify_password(new_password, other_user.password_hash)
    assert not verify_password(_OTHER_PASSWORD, other_user.password_hash)
    assert not await session_exists(db_session, other_user.email)


@pytest.mark.asyncio
async def test_accept_rejects_unknown_expired_and_consumed_tokens_identically(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    # Unknown: never issued.
    garbage_token = "this-token-was-never-issued"

    # Expired: issued with a negative TTL, so it's already past `expires_at`.
    expired_token = await create_password_reset(db_session, other_user, ttl_seconds=-1)
    await db_session.commit()

    # Consumed: issued normally, then used once successfully.
    consumed_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()

    async with anon_client as client:
        first_use = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": consumed_token, "new_password": "First-use-password-1!"},
        )
        assert first_use.status_code == 200

        unknown_resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": garbage_token, "new_password": "Whatever-password-1!"},
        )
        expired_resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": expired_token, "new_password": "Whatever-password-2!"},
        )
        reused_resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": consumed_token, "new_password": "Whatever-password-3!"},
        )

    for resp in (unknown_resp, expired_resp, reused_resp):
        assert resp.status_code == 401
        assert resp.json() == _envelope("RESET_TOKEN_INVALID")


@pytest.mark.asyncio
async def test_accept_rejects_password_over_bcrypt_byte_limit(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    raw_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()

    # 100 ASCII chars = 100 bytes, over bcrypt's 72-byte limit but under the schema's
    # 128-char cap — must fail on the PASSWORD, not on the token. It satisfies the four
    # composition classes deliberately (2026-08-08): that rule is checked FIRST, so a
    # password missing one would 422 as PASSWORD_TOO_SIMPLE and this test would pass
    # while proving nothing about the byte limit.
    over_limit_password = "Xx1!" + "x" * 96

    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": over_limit_password},
        )
    # Was a bare 400 VALIDATION_ERROR ("Request did not pass validation") until
    # BACKLOG-0001. The rejection is real and correct, but the old envelope told a
    # user who had just typed a long passphrase absolutely nothing about what to do
    # next — the code now names the actual limit, in the unit that actually applies.
    assert resp.status_code == 422
    assert resp.json() == _envelope("PASSWORD_TOO_LONG")


@pytest.mark.asyncio
async def test_accept_rejects_password_under_minimum_length(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    """H-2, docs/security/reviews/ADR-0027-rbac-user-surface-review.md — this
    endpoint is the ONLY path any non-bootstrap account ever gets a password;
    previously `min_length=1` here let an account end up with a 1-character
    password. Schema-level `min_length=8` (NIST SP 800-63B) rejects a
    too-short password before the route body runs — 422, not 400, since this
    is Pydantic's own validation layer, not `core.password_reset`'s.
    """
    raw_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()

    # Single `async with` block — httpx.AsyncClient cannot be reopened once
    # closed, so both requests (the rejected attempt and the retry) share it.
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "Sh0rt!x"},
        )
        assert resp.status_code == 422

        # The token must NOT have been consumed by the rejected attempt — a
        # schema-validation failure never reaches `consume_password_reset`,
        # so a retry with a valid password on the SAME token still succeeds.
        retry = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "A-fine-eight-plus-char-password-1!"},
        )
    assert retry.status_code == 200


@pytest.mark.asyncio
async def test_accept_response_identical_across_all_invalid_reasons(
    anon_client: httpx.AsyncClient,
) -> None:
    """T-I5-family pin, mirroring test_auth_min's login-failure-shape test:
    the accept endpoint's error body must not vary with WHY the token failed."""
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": "totally-unknown", "new_password": "Whatever-password-4!"},
        )
    assert resp.json() == _envelope("RESET_TOKEN_INVALID")


@pytest.mark.asyncio
async def test_accept_rejects_a_password_missing_a_character_class(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    """The composition rule (John, 2026-08-08), one class missing at a time.

    Each of these is long enough, not breached, and inside the byte limit — the ONLY
    thing wrong with it is the missing class, so a 422 here can mean nothing else.
    """
    cases = {
        "no upper": "lower-case-only-1!",
        "no lower": "UPPER-CASE-ONLY-1!",
        "no digit": "No-Digits-Here!",
        "no symbol": "NoSymbolsHere1",
    }
    tokens = {}
    for label in cases:
        tokens[label] = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()

    # One `async with`, four requests: the client cannot be reopened once closed, so a
    # `with` inside the loop passes on the first case and dies on the second.
    async with anon_client as client:
        for label, password in cases.items():
            resp = await client.post(
                "/api/auth/password-reset/accept",
                json={"token": tokens[label], "new_password": password},
            )
            assert resp.status_code == 422, label
            # Names the rule rather than saying "invalid" — a rule the user cannot see is
            # one they can only satisfy by guessing (DOD-5, PQ-5).
            assert resp.json() == _envelope("PASSWORD_TOO_SIMPLE"), label


@pytest.mark.asyncio
async def test_composition_is_checked_before_the_breach_corpus(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Order, asserted rather than commented.

    Screening is a NETWORK call. A password that cannot pass the local rule must not pay
    for one, so composition runs first — and the only way to prove an ordering is to make
    the second step explode and show it was never reached.
    """
    import routers.auth as auth_router

    async def _must_not_run(_: str) -> object:  # pragma: no cover - the point is it isn't
        raise AssertionError("the breach corpus was consulted for a password that could not pass")

    monkeypatch.setattr(auth_router, "screen_password", _must_not_run)

    raw_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()
    async with anon_client as client:
        resp = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "nosymbolsordigitshere"},
        )
    assert resp.status_code == 422
    assert resp.json() == _envelope("PASSWORD_TOO_SIMPLE")


@pytest.mark.asyncio
async def test_a_rejected_password_leaves_the_reset_link_usable(
    anon_client: httpx.AsyncClient,
    other_user: User,
    db_session: AsyncSession,
) -> None:
    """The retry loop, for the composition rule specifically.

    Someone who trips a rule they were not told about must get to try again with the SAME
    emailed link. Burning the token here would send them back for a fresh email every
    time we refuse — which is the loop that teaches a person to give up and pick
    something worse. Proven for the breach path already; this pins it for the new rule.
    """
    raw_token = await create_password_reset(db_session, other_user, ttl_seconds=3600)
    await db_session.commit()

    async with anon_client as client:
        refused = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "all-lower-case-and-nothing-else"},
        )
        assert refused.status_code == 422
        assert refused.json() == _envelope("PASSWORD_TOO_SIMPLE")

        accepted = await client.post(
            "/api/auth/password-reset/accept",
            json={"token": raw_token, "new_password": "Second-attempt-is-fine-1!"},
        )
    assert accepted.status_code == 200


# ---- BACKLOG-0305 sweep — the request ends its write before the send ------------


@pytest.mark.asyncio
async def test_request_reset_holds_no_connection_and_no_event_loop_during_the_send(
    anon_client: httpx.AsyncClient,
    other_user: User,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Public route, outbound call (Resend, up to 8 s). Before the 0305 sweep the send ran
    synchronously ON the event loop with the token row still uncommitted on the request's
    connection: one slow send stalled every request on the worker and held a pooled
    connection while it did. The send must see no open transaction and run off the loop."""
    import threading

    probe: dict[str, object] = {}

    def _send(*_a: object, **_k: object) -> None:
        probe["held"] = any(s.in_transaction() for s in recorded_sessions)
        probe["on_loop_thread"] = threading.current_thread() is threading.main_thread()

    # Since BACKLOG-0272 the route takes no session and the job opens its own: record those too,
    # so "held" covers every session this request's work opened.
    import routers.auth as auth_router

    job_factory = auth_router.async_session_factory

    def _recording_factory() -> AsyncSession:
        session = job_factory()
        recorded_sessions.append(session)
        return session

    monkeypatch.setattr(auth_router, "async_session_factory", _recording_factory)
    monkeypatch.setattr("routers.auth.send_email", _send)
    async with anon_client as client:
        resp = await client.post("/api/auth/password-reset", json={"email": _OTHER_EMAIL})
    assert resp.status_code == 200
    assert recorded_sessions, "the job opened no session: the probe is looking at nothing"
    assert probe == {"held": False, "on_loop_thread": False}, probe
