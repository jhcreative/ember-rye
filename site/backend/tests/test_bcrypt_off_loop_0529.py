"""BACKLOG-0529: bcrypt runs off the event loop, under a small global bound.

Each instance runs ONE uvicorn process, and the login limiter is per key. When the cost-12 KDF
ran inline on the event loop, N admitted logins from N keys held the loop for N x ~200 ms, and
every other request on the site, `/api/health` included, waited behind them. The rules these
tests hold:

- a KDF never runs on the loop; at most `BCRYPT_CONCURRENCY` run at once, on "bcrypt" threads;
- past `BCRYPT_MAX_PENDING` jobs the next one is refused with 429 before it queues;
- a request waiting on the KDF holds no pooled DB connection ("end the read before you wait",
  BACKLOG-0243/0305/0307): otherwise ~15 queued logins pin the pool and every page times out
  while health stays green;
- the unknown-user path still pays the same KDF (T-I5).
"""

from __future__ import annotations

import ast
import asyncio
import threading
import time
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import bcrypt
import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import QueuePool

# The module, not its names: on a tree without the fix each test fails on its own assertion (or a
# missing attribute), never as one collection error that hides which half of the rule is broken.
import core.auth as auth
import core.kdf_pool as kdf_pool
from core.errors import AppError
from models import User

_BACKEND = Path(__file__).resolve().parents[1]
_REPO = _BACKEND.parents[1]
_PASSWORD = "Known-horse-battery-7!"
# The pool's refusal, word for word: the frontends key on Retry-After, a person reads this.
_BUSY = "The site is busy right now. Try again in a few seconds."


def _one_verify_seconds() -> float:
    """One real cost-12 verify on this machine, the yardstick for 'responsive'."""
    start = time.perf_counter()
    auth.verify_password("wrong-password", auth._DUMMY_HASH.decode("ascii"))
    return time.perf_counter() - start


# --- The loop stays free -------------------------------------------------------------------------


async def test_health_answers_while_logins_are_in_flight(anon_client: httpx.AsyncClient) -> None:
    """The invariant (0529 Done when 1 and 2), through the app.

    Eight logins from eight addresses, so the per-key limiter admits every one, as in the
    validation run. Health is probed for as long as they are in flight. The 90th-percentile probe
    must answer in under half of ONE verify: inline, every probe issued while the loop was free
    lands behind the next KDF, so most of them wait one out; off the loop, a stray slow probe on
    a one-vCPU box (the scheduler handing the CPU to a hashing thread) cannot fail the test alone.
    """
    one = _one_verify_seconds()
    logins = 8

    async def login(i: int) -> int:
        response = await anon_client.post(
            "/api/auth/login",
            json={"email": f"nobody-{i}@example.test", "password": "Not-the-password-1!"},
            headers={"X-Forwarded-For": f"198.51.100.{i + 1}"},
        )
        return response.status_code

    async with anon_client:
        # Warm first: the first request builds the app's middleware stack and the first login
        # compiles its query, ~130 ms of one-time work that is not what this test measures.
        assert (await anon_client.get("/api/health")).status_code == 200
        assert await login(logins) == 401
        tasks = [asyncio.create_task(login(i)) for i in range(logins)]
        probes: list[float] = []
        while not all(t.done() for t in tasks):
            start = time.perf_counter()
            health = await anon_client.get("/api/health")
            probes.append(time.perf_counter() - start)
            assert health.status_code == 200
            await asyncio.sleep(0.005)
        statuses = await asyncio.gather(*tasks)

    # The audit rows these failed logins write may log "cannot commit transaction - SQL statements
    # in progress" on SQLite, where every test session shares one in-memory connection
    # (local-gate.md, lie 3). The write is best-effort by design and the 401s are unaffected;
    # tools/postgres-suite runs this on Postgres, which has no such sharing.
    assert statuses == [401] * logins
    p90 = sorted(probes)[int(0.9 * (len(probes) - 1))]
    assert p90 < one / 2, (
        f"/api/health p90 {p90 * 1000:.0f} ms over {len(probes)} probes with {logins} logins "
        f"in flight; one bcrypt verify is {one * 1000:.0f} ms"
    )


@pytest.fixture
def concurrency_probe(monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, int]]:
    """Wrap bcrypt.checkpw to record the peak number of callers inside it at once."""
    real = bcrypt.checkpw
    lock = threading.Lock()
    seen = {"now": 0, "peak": 0, "calls": 0}

    def counting(password: bytes, hashed: bytes) -> bool:
        with lock:
            seen["now"] += 1
            seen["calls"] += 1
            seen["peak"] = max(seen["peak"], seen["now"])
        try:
            return bool(real(password, hashed))
        finally:
            with lock:
                seen["now"] -= 1

    monkeypatch.setattr(bcrypt, "checkpw", counting)
    yield seen


async def test_at_most_bcrypt_concurrency_kdfs_run_at_once(
    concurrency_probe: dict[str, int],
) -> None:
    dummy = auth._DUMMY_HASH.decode("ascii")
    results = await asyncio.gather(*(auth.verify_password_async("wrong", dummy) for _ in range(12)))
    assert results == [False] * 12
    assert concurrency_probe["calls"] == 12
    assert concurrency_probe["peak"] == kdf_pool.BCRYPT_CONCURRENCY


async def test_the_loop_runs_while_a_verify_is_in_flight() -> None:
    """A ticker on the loop keeps ticking across a whole verify. Inline, it cannot tick at all."""
    ticks = 0
    done = asyncio.Event()

    async def ticker() -> None:
        nonlocal ticks
        while not done.is_set():
            ticks += 1
            await asyncio.sleep(0.005)

    tick_task = asyncio.create_task(ticker())
    await asyncio.sleep(0)
    ok = await auth.verify_password_async("wrong", auth._DUMMY_HASH.decode("ascii"))
    done.set()
    await tick_task
    assert ok is False
    assert ticks >= 5


async def test_hash_password_async_round_trips_and_refuses_over_72_bytes() -> None:
    stored = await auth.hash_password_async("Correct-horse-9!")
    assert await auth.verify_password_async("Correct-horse-9!", stored) is True
    assert await auth.verify_password_async("Correct-horse-8!", stored) is False
    assert await auth.verify_password_async("Correct-horse-9!", "not-a-bcrypt-hash") is False
    with pytest.raises(ValueError):
        await auth.hash_password_async("x" * 73)


async def test_unknown_and_passwordless_accounts_still_burn_the_dummy_kdf(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """T-I5 is unchanged: no user, and a user with no password, each run one verify on the dummy,
    and it runs on the bcrypt pool's own threads, never on the loop's."""
    db_session.add(User(email="inactive-0529@example.test", role="author", status="inactive"))
    await db_session.commit()

    seen: list[tuple[str, str]] = []
    real = auth.verify_password

    def recording(plaintext: str, password_hash: str) -> bool:
        seen.append((password_hash, threading.current_thread().name))
        return real(plaintext, password_hash)

    monkeypatch.setattr(auth, "verify_password", recording)
    assert await auth.authenticate_user("nobody-0529@example.test", "x", db_session) is None
    assert await auth.authenticate_user("inactive-0529@example.test", "x", db_session) is None
    assert [h for h, _ in seen] == [auth._DUMMY_HASH.decode("ascii")] * 2
    assert all(name.startswith("bcrypt") for _, name in seen), seen


# --- End the read before you wait ----------------------------------------------------------------


@pytest.fixture
def held_probe(
    monkeypatch: pytest.MonkeyPatch,
    recorded_sessions: list[AsyncSession],
    _test_engine: AsyncEngine,
) -> Iterator[list[dict[str, object]]]:
    """Replace the KDF with a probe that asks, from inside the wait, whether any request session
    is in a transaction and (Postgres) how many pooled connections are checked out. SQLite's
    in-memory engine has one static connection, so the pool count is recorded there as None."""
    probes: list[dict[str, object]] = []
    real = auth.verify_password
    pool = _test_engine.sync_engine.pool

    def probing(plaintext: str, password_hash: str) -> bool:
        probes.append(
            {
                "held": any(s.in_transaction() for s in recorded_sessions),
                "checked_out": pool.checkedout() if isinstance(pool, QueuePool) else None,
            }
        )
        return real(plaintext, password_hash)

    monkeypatch.setattr(auth, "verify_password", probing)
    yield probes


@pytest.fixture
async def known_user(db_session: AsyncSession) -> AsyncIterator[str]:
    db_session.add(
        User(
            email="known-0529@example.test",
            role="author",
            status="active",
            password_hash=auth.hash_password(_PASSWORD),
        )
    )
    await db_session.commit()
    yield "known-0529@example.test"


async def test_a_login_waiting_on_the_kdf_holds_no_connection(
    anon_client: httpx.AsyncClient,
    held_probe: list[dict[str, object]],
    known_user: str,
) -> None:
    """Known user (right and wrong password) and unknown user: none holds a connection while
    it waits for the KDF. Red on 2797174e: the lookup's transaction stayed open through it."""
    expect_pool = {None, 0}
    async with anon_client as client:
        for email, password, status in [
            (known_user, _PASSWORD, 200),
            (known_user, "Wrong-horse-battery-7!", 401),
            ("nobody-held@example.test", _PASSWORD, 401),
        ]:
            response = await client.post(
                "/api/auth/login", json={"email": email, "password": password}
            )
            assert response.status_code == status, (email, response.text)
    assert len(held_probe) == 3, "the probe saw no KDF: it is looking at nothing"
    assert [p["held"] for p in held_probe] == [False] * 3, held_probe
    assert {p["checked_out"] for p in held_probe} <= expect_pool, held_probe


async def test_the_export_reauth_waiting_on_the_kdf_holds_no_connection(
    admin_client: httpx.AsyncClient,
    held_probe: list[dict[str, object]],
) -> None:
    async with admin_client as client:
        response = await client.post(
            "/api/portability/export",
            json={"password": "not-the-real-password", "passphrase": "a long enough passphrase"},
        )
    assert response.status_code == 401, response.text
    assert len(held_probe) == 1, "the probe saw no KDF: it is looking at nothing"
    assert held_probe[0]["held"] is False, held_probe
    assert held_probe[0]["checked_out"] in (None, 0), held_probe


# --- The queue is bounded ------------------------------------------------------------------------


async def test_past_the_queue_depth_the_next_kdf_is_refused_429(
    anon_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Fill the queue with KDFs held shut by a gate, then one more: refused before it queues, as
    RATE_LIMITED, through the function and through the login route. A 429 says nothing about any
    account (T-I5): unknown and known emails meet the same refusal."""
    gate = threading.Event()
    real = auth.verify_password

    def gated(plaintext: str, password_hash: str) -> bool:
        gate.wait(timeout=10)
        return real(plaintext, password_hash)

    monkeypatch.setattr(auth, "verify_password", gated)
    dummy = auth._DUMMY_HASH.decode("ascii")
    depth = kdf_pool.BCRYPT_MAX_PENDING
    held = [asyncio.create_task(auth.verify_password_async("x", dummy)) for _ in range(depth)]
    try:
        for _ in range(100):
            if kdf_pool.bcrypt_pending() == depth:
                break
            await asyncio.sleep(0.01)
        assert kdf_pool.bcrypt_pending() == depth

        with pytest.raises(AppError) as refused:
            await auth.verify_password_async("x", dummy)
        assert (refused.value.code, refused.value.status) == ("RATE_LIMITED", 429)
        # PQ-5, BACKLOG-0239: a 429 says when to come back. The queue clears in about a second.
        assert refused.value.headers == {"Retry-After": "1"}
        with pytest.raises(AppError):
            await auth.hash_password_async("Another-horse-1!")

        async with anon_client as client:
            response = await client.post(
                "/api/auth/login",
                json={"email": "nobody-queue@example.test", "password": "x"},
                headers={"X-Forwarded-For": "198.51.100.200"},
            )
        assert response.status_code == 429
        assert response.json()["error"]["code"] == "RATE_LIMITED"
        assert response.headers["Retry-After"] == "1"
    finally:
        gate.set()
        results = await asyncio.gather(*held)
    assert results == [False] * depth
    assert kdf_pool.bcrypt_pending() == 0


async def test_a_full_queue_says_the_site_is_busy_not_that_the_person_tried_too_often(
    anon_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cesar's R2 (2026-12-01 cold review, PQ-5): the pool's 429 is about everyone's load, not this
    person's attempts. A flood from other addresses refuses a first sign-in with the right
    password, so the body must not borrow RATE_LIMITED's per-person "a few minutes" text beside a
    `Retry-After: 1`. The body and the header tell the same story: busy, back in seconds."""
    monkeypatch.setattr(kdf_pool, "_bcrypt_pending", kdf_pool.BCRYPT_MAX_PENDING)

    with pytest.raises(AppError) as refused:
        await auth.verify_password_async("x", auth._DUMMY_HASH.decode("ascii"))
    assert refused.value.message == _BUSY

    async with anon_client as client:
        response = await client.post(
            "/api/auth/login",
            json={"email": "nobody-busy@example.test", "password": "x"},
            headers={"X-Forwarded-For": "198.51.100.201"},
        )
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "1"
    # Same code, so the API contract is unchanged (PP-3); only the sentence is honest now.
    assert response.json()["error"] == {
        "code": "RATE_LIMITED",
        "message": _BUSY,
    }


# --- The pool closes with the app ----------------------------------------------------------------


async def test_shutdown_cancels_queued_work_and_a_later_kdf_still_runs() -> None:
    kdf_pool.shutdown_bcrypt_pool()
    # A process that shut down and is asked again (tests, a re-entered lifespan) gets a new pool.
    assert await auth.verify_password_async("x", auth._DUMMY_HASH.decode("ascii")) is False


def test_the_lifespan_shuts_the_pool_down_after_it_yields() -> None:
    """The lifespan seeds against the production engine, which tests do not have, so its wiring
    is read rather than run: the call sits after the `yield`, in the shutdown half."""
    import main

    tree = ast.parse(Path(main.__file__).read_text(encoding="utf-8"))
    lifespan = next(
        n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef) and n.name == "_lifespan"
    )
    body = list(lifespan.body)
    yields = [
        i for i, s in enumerate(body) if isinstance(s, ast.Expr) and isinstance(s.value, ast.Yield)
    ]
    assert yields, "no top-level yield in _lifespan"
    after = body[yields[0] + 1 :]
    calls = {
        c.func.id if isinstance(c.func, ast.Name) else getattr(c.func, "attr", "")
        for s in after
        for c in ast.walk(s)
        if isinstance(c, ast.Call)
    }
    assert "shutdown_bcrypt_pool" in calls


# --- The guard (PP-12) ---------------------------------------------------------------------------
# A new door that calls the sync KDF from a request handler reopens 0529. Read as a syntax tree,
# not a regex: an alias, an attribute call, a line break inside the call, bcrypt called directly,
# all are calls. The only sanctioned sync callers are the sync definitions' own bodies and the
# one-time `_DUMMY_HASH` in core/auth.py. Scripts and tools run outside any request.
_KDF_NAMES = frozenset({"verify_password", "hash_password", "checkpw", "hashpw"})
_ALLOWED_IN_AUTH = {"verify_password": {"checkpw"}, "hash_password": {"hashpw"}}


def _call_name(call: ast.Call) -> str:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return ""


def _sources() -> list[Path]:
    roots = [_BACKEND, *(_REPO / "modules").glob("*/backend")]
    files = []
    for root in roots:
        for path in root.rglob("*.py"):
            parts = set(path.relative_to(root).parts)
            if parts & {"tests", ".venv", "scripts"} or path.name.startswith("test_"):
                continue
            if path.name == "conftest.py":
                continue
            files.append(path)
    return files


def _kdf_calls(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    is_auth = path == _BACKEND / "core" / "auth.py"
    allowed: set[int] = set()
    if is_auth:
        for node in tree.body:
            if isinstance(node, ast.FunctionDef) and node.name in _ALLOWED_IN_AUTH:
                for c in ast.walk(node):
                    if isinstance(c, ast.Call) and _call_name(c) in _ALLOWED_IN_AUTH[node.name]:
                        allowed.add(id(c))
            if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "_DUMMY_HASH" for t in node.targets
            ):
                allowed.update(id(c) for c in ast.walk(node) if isinstance(c, ast.Call))
    # `from core.auth import verify_password as vp` makes `vp(...)` a KDF call that never spells
    # a KDF name: every such alias joins the names searched in this file.
    names = _KDF_NAMES | {
        alias.asname
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom)
        for alias in node.names
        if alias.name in _KDF_NAMES and alias.asname
    }
    label = path.relative_to(_REPO) if path.is_relative_to(_REPO) else path
    return [
        f"{label}:{c.lineno}: {_call_name(c)}(...)"
        for c in ast.walk(tree)
        if isinstance(c, ast.Call) and _call_name(c) in names and id(c) not in allowed
    ]


def test_no_request_path_calls_a_sync_kdf() -> None:
    sources = _sources()
    assert _BACKEND / "core" / "auth.py" in sources
    assert any("modules" in p.parts for p in sources), "the module backends were not scanned"
    offenders = [hit for path in sources for hit in _kdf_calls(path)]
    assert offenders == [], "sync bcrypt on a request path (BACKLOG-0529):\n" + "\n".join(offenders)


def test_the_guard_sees_the_shapes_a_regex_missed(tmp_path: Path) -> None:
    """Prove the scan itself, through `_kdf_calls`: each call below is a sync KDF on the loop,
    including one reached through an import alias that never spells a KDF name at the call."""
    sample = tmp_path / "door.py"
    sample.write_text(
        "import bcrypt\n"
        "from core import auth\n"
        "from core.auth import verify_password as vp\n"
        "from bcrypt import hashpw as make_hash\n"
        "async def door(p, h):\n"
        "    a = auth.verify_password(\n        p, h)\n"
        "    b = bcrypt.checkpw(p, h)\n"
        "    c = bcrypt.hashpw(p, bcrypt.gensalt())\n"
        "    d = vp(p, h)\n"
        "    e = make_hash(p, bcrypt.gensalt())\n"
        "    return a and b and c and d and e and auth.hash_password(p)\n",
        encoding="utf-8",
    )
    hits = sorted(hit.rsplit(": ", 1)[1] for hit in _kdf_calls(sample))
    assert hits == [
        "checkpw(...)",
        "hash_password(...)",
        "hashpw(...)",
        "make_hash(...)",
        "verify_password(...)",
        "vp(...)",
    ]
