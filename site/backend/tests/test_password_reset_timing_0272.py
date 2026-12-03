"""BACKLOG-0272 — forgot-password answers the same, in the same time, for any email.

WHAT THIS DEFENDS AGAINST. The body of POST /api/auth/password-reset was already identical for a
real address and an unknown one (T-I5). The TIMING was not: for a real account the route minted a
token, committed it and sent the email (a blocking POST to Resend, up to 8 s) before it answered,
so an attacker who timed the request learned which addresses hold accounts on the site (Orly S-4,
PR #240).

The fix answers first and does the account-dependent work after: the route checks the rate limit
and the reset-link base (both identical for every address), queues one background job, and
answers. The job opens its own session, looks the address up, mints and commits the token, closes
the session, then sends from the threadpool; a failed send is logged and audited there.

HOW TIMING IS MEASURED. httpx's ASGITransport returns only after the whole ASGI call, background
tasks included, so a client-side stopwatch would include the send and prove nothing. These tests
drive the app directly and timestamp the moment the LAST body chunk is handed to the server: that
is when the caller has its answer. The email stub sleeps with a BLOCKING `time.sleep` (Orly,
2026-10-01): an `asyncio.sleep` would hide a send that ran on the event loop.

No test here prints or asserts on a real token beyond using it once to prove it works.
"""

from __future__ import annotations

import asyncio
import json
import logging
import statistics
import time
import uuid
from collections.abc import MutableMapping
from dataclasses import dataclass, field
from typing import Any, cast

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import PASSWORD_RESET_EMAIL_FAILED_ACTION
from core.auth import hash_password
from core.email import EmailSendError
from core.password_reset import create_password_reset
from core.rate_limit import password_reset_limiter
from main import app
from models import AuditLog, PasswordReset, User

_EMAIL = "has-an-account@example.test"
_UNKNOWN = "nobody-here@example.test"
_URL = "/api/auth/password-reset"
_SEND_DELAY = 0.200  # deliberate, so a send on the answer path is unmistakable
_TOLERANCE = 0.050  # the most the two answers' median times may differ by


@pytest.fixture
async def account(db_session: AsyncSession) -> User:
    user = User(id=uuid.uuid4(), email=_EMAIL, password_hash=hash_password("x" * 24), role="client")
    db_session.add(user)
    await db_session.commit()
    return user


@dataclass
class _Run:
    status: int = 0
    body: bytes = b""
    answered: float = 0.0  # seconds from the call to the last body chunk (the caller's answer)
    finished: float = 0.0  # seconds from the call to the end of the ASGI call (background done)
    started_at: float = 0.0  # perf_counter when the call began
    answered_at: float = 0.0  # perf_counter when the answer went out


@dataclass
class _Probe:
    """What the account-dependent work did, and when (perf_counter)."""

    sent_to: list[str] = field(default_factory=list)
    texts: list[str] = field(default_factory=list)
    send_started_at: list[float] = field(default_factory=list)
    minted_at: list[float] = field(default_factory=list)


async def _post(email: str) -> _Run:
    """One POST through the ASGI app, timestamped at the answer and at the end of the call."""
    payload = json.dumps({"email": email}).encode()
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": _URL,
        "raw_path": _URL.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [
            (b"host", b"test"),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(payload)).encode()),
        ],
        "client": ("127.0.0.1", 50000),
        "server": ("test", 80),
        "extensions": {},
    }
    run = _Run()
    answered = asyncio.Event()
    request_sent = False

    async def receive() -> dict[str, object]:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": payload, "more_body": False}
        await answered.wait()  # as a server does: the client stays until it has its answer
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, Any]) -> None:
        # An ASGI message is untyped at this layer; the two keys read here are an int and bytes
        # by the ASGI spec, so they are cast, not ignored.
        if message["type"] == "http.response.start":
            run.status = cast(int, message["status"])
        elif message["type"] == "http.response.body":
            run.body += cast(bytes, message.get("body", b""))
            if not message.get("more_body", False):
                run.answered_at = time.perf_counter()
                answered.set()

    run.started_at = time.perf_counter()
    await app(scope, receive, send)
    end = time.perf_counter()
    run.answered = run.answered_at - run.started_at
    run.finished = end - run.started_at
    return run


def _stub(monkeypatch: pytest.MonkeyPatch, *, fail: bool = False) -> _Probe:
    probe = _Probe()

    def _send(settings: object, *, to: str, subject: str, html: str, text: str) -> None:
        probe.send_started_at.append(time.perf_counter())
        time.sleep(_SEND_DELAY)  # BLOCKING on purpose — see the module docstring
        if fail:
            raise EmailSendError("simulated Resend outage")
        probe.sent_to.append(to)
        probe.texts.append(text)

    real_mint = create_password_reset

    async def _mint(session: AsyncSession, user: Any, ttl_seconds: int) -> str:
        probe.minted_at.append(time.perf_counter())
        return await real_mint(session, user, ttl_seconds)

    monkeypatch.setattr("routers.auth.send_email", _send)
    monkeypatch.setattr("routers.auth.create_password_reset", _mint)
    return probe


@pytest.mark.asyncio
async def test_a_real_and_an_unknown_address_are_answered_alike_and_in_the_same_time(
    _override_get_session_dep: None,
    account: User,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """AC-1 + AC-2. Same status, same body, and the answer does not wait for the token write
    or the send: the real address's answer is no slower than the unknown one's (medians within
    50 ms) and arrives before a 200 ms send could have finished."""
    probe = _stub(monkeypatch)
    await _post(_UNKNOWN)  # warm-up: first-request costs belong to neither branch
    real: list[_Run] = []
    unknown: list[_Run] = []
    for _ in range(3):
        password_reset_limiter.reset()  # the timing is the subject here, not the budget
        real.append(await _post(_EMAIL))
        unknown.append(await _post(_UNKNOWN))

    real_ms = [round(r.answered * 1000, 1) for r in real]
    unknown_ms = [round(r.answered * 1000, 1) for r in unknown]
    with capsys.disabled():
        print(f"\n0272 answered (ms) real={real_ms} unknown={unknown_ms}")

    assert {(r.status, r.body) for r in real + unknown} == {(real[0].status, real[0].body)}
    assert real[0].status == 200
    gap = abs(
        statistics.median(r.answered for r in real) - statistics.median(r.answered for r in unknown)
    )
    assert gap < _TOLERANCE, f"real {real_ms} ms vs unknown {unknown_ms} ms"
    assert all(r.answered < _SEND_DELAY for r in real), real_ms
    # The work still happened — after the answer, for the real address only.
    assert probe.sent_to == [_EMAIL] * 3


@pytest.mark.asyncio
async def test_no_account_dependent_step_runs_before_the_answer(
    _override_get_session_dep: None,
    account: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-1, order of operations: the token is minted and the email sent only after the
    caller has its answer; and the job did run (one row, one email) once the call ended."""
    probe = _stub(monkeypatch)
    run = await _post(_EMAIL)
    assert run.status == 200
    assert len(probe.minted_at) == 1 and probe.minted_at[0] > run.answered_at
    assert len(probe.send_started_at) == 1 and probe.send_started_at[0] > run.answered_at
    rows = (
        await db_session.execute(
            select(func.count())
            .select_from(PasswordReset)
            .where(PasswordReset.user_id == account.id)
        )
    ).scalar_one()
    assert rows == 1


@pytest.mark.asyncio
async def test_the_emailed_link_works_and_an_unknown_address_gets_nothing(
    anon_client: httpx.AsyncClient,
    account: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probe = _stub(monkeypatch)
    async with anon_client as client:
        assert (await client.post(_URL, json={"email": _UNKNOWN})).status_code == 200
        assert probe.sent_to == []
        assert (await client.post(_URL, json={"email": _EMAIL})).status_code == 200
        assert probe.sent_to == [_EMAIL]
        link = next(w for w in probe.texts[0].split() if "/reset-password?token=" in w)
        token = link.split("token=", 1)[1]
        accepted = await client.post(
            f"{_URL}/accept",
            json={"token": token, "new_password": "A-brand-new-password-0272!"},
        )
    assert accepted.status_code == 200
    total = (await db_session.execute(select(func.count()).select_from(PasswordReset))).scalar_one()
    assert total == 1  # the unknown address minted nothing


@pytest.mark.asyncio
async def test_a_failed_send_after_the_answer_is_audited_and_logged_without_address_or_token(
    _override_get_session_dep: None,
    account: User,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """AC-3 and BACKLOG-0094's signal: the send fails after the caller was answered 200; the
    failure is logged (no address, no token in the line) and audited against the user's id, so
    the users list can still flag `reset_email_failed`."""
    _stub(monkeypatch, fail=True)
    with caplog.at_level(logging.ERROR, logger="routers.auth"):
        run = await _post(_EMAIL)
    assert run.status == 200
    assert run.answered < _SEND_DELAY

    events = (
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == PASSWORD_RESET_EMAIL_FAILED_ACTION)
            )
        )
        .scalars()
        .all()
    )
    assert [(e.target_type, e.target_id) for e in events] == [("user", str(account.id))]

    lines = [r for r in caplog.records if r.name == "routers.auth" and r.levelno >= logging.ERROR]
    assert lines, "a failed reset send must be logged"
    token_hash = (await db_session.execute(select(PasswordReset.token_hash))).scalar_one()
    assert any(str(account.id) in r.getMessage() for r in lines)
    assert _EMAIL not in caplog.text
    assert token_hash not in caplog.text and "token=" not in caplog.text
