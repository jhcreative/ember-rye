"""Tests for S2-AUTH-min — admin login gate.

Covers backend-testable AC items:
  - AC-AUTHmin.02 — successful login returns 200 + Set-Cookie with signed JWT.
  - AC-AUTHmin.03 — cookie carries HS256 JWT with sub/iat/exp; security flags present.
  - AC-AUTHmin.04 — bad email and bad password both return 401 INVALID_CREDENTIALS, same shape.
  - AC-AUTHmin.07 — protected dependency 401s on no/expired/tampered/wrong-secret cookie.
  - AC-AUTHmin.08 — logout returns 204 with cookie-clearing Set-Cookie; idempotent.
  - AC-AUTHmin.09 — OpenAPI document includes both endpoints with correct shapes.

NOT covered here (Nathan / Jen):
  - AC-AUTHmin.01 — /login frontend route (SvelteKit).
  - AC-AUTHmin.05 — frontend redirect to /login on missing cookie (SvelteKit hook).
  - AC-AUTHmin.06 — public route still reachable without cookie (SvelteKit routing).
  - AC-AUTHmin.10 — Playwright e2e.

Fixture pattern follows tests/test_health.py: env vars set BEFORE `main` is
imported so core.config.Settings() does not fail-fast in test collection.
"""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator

import httpx
import jwt
import pytest
from fastapi import Depends, FastAPI
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import StaticPool

# Credentials and JWT secret come from `tests/_test_admin.py` so this file
# and `conftest.py` agree on the value of ADMIN_PASSWORD_HASH that's in
# os.environ at the moment `main` is first imported. Setting these on
# os.environ from this module would be too late: `get_settings()` is
# lru_cache'd and the cache is populated when conftest imports `main`
# (which pytest collects before any test_*.py module). See `_test_admin.py`
# for the full why.
from core import auth as auth_mod
from core.auth import (
    SESSION_COOKIE_NAME,
    encode_jwt,
    require_user,
)
from core.bootstrap import ensure_bootstrap_user
from core.config import get_settings
from core.db import get_session
from core.errors import _DEFAULT_MESSAGES, AppError, app_error_handler
from main import app
from models import Base, UserSession
from routers import auth as auth_router_mod
from tests._test_admin import (
    TEST_ADMIN_EMAIL,
    TEST_ADMIN_PASSWORD,
    TEST_JWT_SECRET,
)


def _envelope(code: str) -> dict[str, object]:
    """Canonical error envelope for a given code — keeps tests in lock-step with the registry."""
    return {"error": {"code": code, "message": _DEFAULT_MESSAGES[code]}}

# `Depends(require_user)` is bound at import time and stashed in this module-level
# constant so the test-only probe route can reference it without tripping ruff B008
# (function call in argument default). FastAPI evaluates Depends(...) on every
# request regardless of where it's bound.
_USER_DEP = Depends(require_user)


# ---- Test-only app for require_user probing -------------------------------
#
# F-4 (Orly review): the require_user probe route was previously mounted on the
# production `app` instance at import-time of this test module. That meant if
# tests/ were ever included in a production image (a Dockerfile mistake), the
# `/__test_protected__` route would appear in OpenAPI and on the live surface.
# `require_user` would still gate it (it 401s without a cookie), but information
# disclosure on a non-standard path is exactly the surface attackers fingerprint.
#
# Fix: build a separate FastAPI() that mounts the production auth router PLUS
# the probe. The test client targets this app for require_user tests only;
# login/logout tests still target the production `app`. The probe never enters
# the production app's route table — even if this test file is imported by
# accident, only `_test_app` carries the probe.
#
# Why this pattern over an env-flag guard in main.py: the guard would still leak
# the route's name into the production codebase, and a future contributor could
# trip it on by mis-setting an env var. Keeping the probe entirely in the test
# module — mounted on a test-only app — is locality-of-cost: the test surface
# lives in tests/, the production surface lives in production code. No flag,
# no toggle, no risk of accidentally leaving the door open.
_test_app = FastAPI(title="auth-min test harness")
# Mirror the production wiring: every AppError raised by `require_user` (the
# probe's dependency) must be turned into the canonical `{error: {...}}`
# envelope. Without this handler the exception propagates out of the ASGI
# transport and the test sees a 500 instead of a 401.
_test_app.add_exception_handler(AppError, app_error_handler)
_test_app.include_router(auth_router_mod.router)

_TEST_PROBE_PATH = "/__test_protected__"


@_test_app.get(_TEST_PROBE_PATH)
async def _probe(claims: dict[str, object] = _USER_DEP) -> dict[str, object]:
    return {"sub": claims.get("sub")}


# ---- Helpers ----------------------------------------------------------------


def _client() -> httpx.AsyncClient:
    """AsyncClient bound to the production app via ASGITransport (no real net)."""
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


def _probe_client() -> httpx.AsyncClient:
    """AsyncClient bound to the test-only app that hosts the require_user probe."""
    transport = httpx.ASGITransport(app=_test_app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.fixture(autouse=True)
def _disable_secure_cookie_for_http_test(monkeypatch: pytest.MonkeyPatch) -> None:
    """Patch set_session_cookie / clear_session_cookie to omit `secure=True`.

    httpx's test transport is HTTP, not HTTPS. With `secure=True` the cookie
    is set in the response headers but httpx's cookie jar will refuse to send
    it back on a follow-up request — masking real bugs. We flip secure off
    for the test transport only; production is unchanged.
    """
    real_set = auth_mod.set_session_cookie
    real_clear = auth_mod.clear_session_cookie

    def patched_set(response, jwt_token, *, secure=True):
        return real_set(response, jwt_token, secure=False)

    def patched_clear(response, *, secure=True):
        return real_clear(response, secure=False)

    # Patch the names the router imported — the router did `from core.auth import ...`
    # so it has its own bindings.
    monkeypatch.setattr("routers.auth.set_session_cookie", patched_set)
    monkeypatch.setattr("routers.auth.clear_session_cookie", patched_clear)


@pytest.fixture
async def auth_db() -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """Wire a tables-present test DB into BOTH apps for the stateful-session paths.

    ADR-0018 made `require_user`/login/renew touch the `user_sessions` store.
    The decode-failure paths (no cookie, expired, tampered, wrong secret,
    alg=none) still 401 BEFORE any query — they need nothing here. Only the
    paths that reach the store need a real table: successful login (writes a
    row) and a valid-cookie probe (reads one). This fixture creates an in-memory
    SQLite with the schema and overrides `get_session` on `app` AND `_test_app`.

    StaticPool: one shared connection so the `create_all` schema is visible to
    the per-request sessions (the classic in-memory-SQLite sharing requirement).
    Yields the factory so a test can seed rows directly.
    """
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        echo=False,
        future=True,
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    # Mirror main.py's startup lifespan (ADR-0026): httpx's ASGITransport does
    # NOT run FastAPI lifespan events, so the bootstrap user (which login now
    # reads from the `users` table instead of comparing against Settings
    # directly) must be seeded explicitly here, once per fixture instance.
    async with factory() as seed_session:
        await ensure_bootstrap_user(seed_session, get_settings())

    async def _get_test_session():
        async with factory() as s:
            try:
                yield s
                await s.commit()
            except Exception:
                await s.rollback()
                raise

    app.dependency_overrides[get_session] = _get_test_session
    _test_app.dependency_overrides[get_session] = _get_test_session
    yield factory
    app.dependency_overrides.pop(get_session, None)
    _test_app.dependency_overrides.pop(get_session, None)
    await engine.dispose()


# ---- AC-AUTHmin.02 + .03 — successful login --------------------------------


@pytest.mark.asyncio
async def test_login_success_returns_200_with_signed_jwt_cookie(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """AC-AUTHmin.02 + .03 — good credentials → 200, Set-Cookie with HS256 JWT."""
    async with _client() as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": TEST_ADMIN_PASSWORD},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    # ADR-0018: the success body now carries expires_at (a timestamp, not the
    # token) for the client's sliding-session clock.
    assert "expires_at" in body

    # Cookie present and parseable.
    cookie_token = resp.cookies.get(SESSION_COOKIE_NAME)
    assert cookie_token, "session cookie missing on success"

    # JWT verifies with the configured secret + correct algorithm.
    claims = jwt.decode(cookie_token, TEST_JWT_SECRET, algorithms=["HS256"])
    assert claims["sub"] == TEST_ADMIN_EMAIL
    # ADR-0026: the role claim is new — require_agency reads it.
    assert claims["role"] == "agency"
    assert "iat" in claims
    assert "exp" in claims
    assert claims["exp"] - claims["iat"] == 25 * 60  # 1500s exactly (raised from 900, 2026-08-04).

    # The cookie's Set-Cookie header carries the security attributes.
    set_cookie_headers = resp.headers.get_list("set-cookie")
    matching = [h for h in set_cookie_headers if h.startswith(f"{SESSION_COOKIE_NAME}=")]
    assert matching, "no Set-Cookie line for the session"
    raw = matching[0].lower()
    assert "httponly" in raw
    assert "samesite=strict" in raw
    assert "max-age=1500" in raw  # derived from JWT_EXPIRY_SECONDS (25 min, 2026-08-04)
    assert "path=/" in raw
    # `secure` is patched off in this test transport (HTTP). Production sets it.


# ---- AC-AUTHmin.04 — uniform 401 on bad email vs bad password ---------------


@pytest.mark.asyncio
async def test_login_failure_unknown_email_returns_401_invalid_credentials(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """ADR-0026: login now queries the `users` table even to fail, so this
    needs `auth_db` for schema — unlike AUTH-min, where a bad email never
    touched the DB at all (pure Settings comparison)."""
    async with _client() as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": "nope@example.test", "password": TEST_ADMIN_PASSWORD},
        )
    assert resp.status_code == 401
    assert resp.json() == _envelope("INVALID_CREDENTIALS")
    assert resp.cookies.get(SESSION_COOKIE_NAME) is None
    # No Set-Cookie at all on failure.
    set_cookie_headers = resp.headers.get_list("set-cookie")
    assert not [h for h in set_cookie_headers if h.startswith(f"{SESSION_COOKIE_NAME}=")]


@pytest.mark.asyncio
async def test_login_failure_wrong_password_returns_401_invalid_credentials(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    async with _client() as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
        )
    assert resp.status_code == 401
    assert resp.json() == _envelope("INVALID_CREDENTIALS")
    assert resp.cookies.get(SESSION_COOKIE_NAME) is None


@pytest.mark.asyncio
async def test_login_failure_response_shape_identical_for_both_failure_modes(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """AC-AUTHmin.04 — same body, same status, same set of headers (modulo standard variance).

    The triple-equality below is the T-I5 security test: both failure modes
    must produce byte-identical JSON. The aligned form keeps that guarantee
    AND pins both sides to the canonical envelope from the registry.
    """
    async with _client() as client:
        bad_email = await client.post(
            "/api/auth/login",
            json={"email": "nope@example.test", "password": TEST_ADMIN_PASSWORD},
        )
        bad_password = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
        )

    assert bad_email.status_code == bad_password.status_code == 401
    assert bad_email.json() == bad_password.json() == _envelope("INVALID_CREDENTIALS")


@pytest.mark.asyncio
async def test_login_email_match_is_case_insensitive(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """The operator's ADMIN_EMAIL is canonical; we lowercase both sides for compare."""
    async with _client() as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL.upper(), "password": TEST_ADMIN_PASSWORD},
        )
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_login_validates_request_shape() -> None:
    """Missing fields → 422 from Pydantic, never reach auth code."""
    async with _client() as client:
        resp = await client.post("/api/auth/login", json={"email": TEST_ADMIN_EMAIL})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_login_rate_limited_after_budget(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """5 requests/min/IP (core.rate_limit.login_limiter); the 6th 429s.

    Closes C-1, docs/security/reviews/ADR-0027-rbac-user-surface-review.md —
    the threat model previously (and incorrectly) claimed this was already
    mitigated. Wrong password each time so a would-be attacker gets nothing
    from the attempts that DO land — the point is the 6th never reaches
    authenticate_user at all, not that these particular attempts fail.
    """
    async with _client() as client:
        for _ in range(5):
            resp = await client.post(
                "/api/auth/login",
                json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
            )
            assert resp.status_code == 401
        sixth = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
        )
    assert sixth.status_code == 429
    assert sixth.json() == _envelope("RATE_LIMITED")


@pytest.mark.asyncio
async def test_login_rate_limit_does_not_block_a_correct_attempt_within_budget(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """The limiter counts ALL attempts (success or failure) toward the same
    budget — a legitimate login on the 3rd try (2 typos, then correct) must
    not be treated any differently from a failed one."""
    async with _client() as client:
        for _ in range(2):
            resp = await client.post(
                "/api/auth/login",
                json={"email": TEST_ADMIN_EMAIL, "password": "wrong-password"},
            )
            assert resp.status_code == 401
        third = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": TEST_ADMIN_PASSWORD},
        )
    assert third.status_code == 200


# ---- AC-AUTHmin.07 — require_user behavior --------------------------------
#
# require_user is the dependency Pete exposes to Nathan and to any future
# editor/ops route. It must 401 in every "not properly authenticated" mode.
# The probe route is mounted on `_test_app` (declared above) — never on the
# production `app`. See F-4 commentary at the top of this file.


@pytest.mark.asyncio
async def test_require_user_no_cookie_returns_401() -> None:
    async with _probe_client() as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


@pytest.mark.asyncio
async def test_probe_route_not_mounted_on_production_app() -> None:
    """F-4 regression — the probe must never appear on the production app's surface.

    If a future change reintroduces the route on `app`, this test fails. Cheap
    canary against the bug Orly named in the AUTH-min review.
    """
    spec = app.openapi()
    assert _TEST_PROBE_PATH not in spec["paths"], (
        f"{_TEST_PROBE_PATH} leaked onto the production OpenAPI surface — F-4 regression"
    )


def _client_with_cookie(value: str) -> httpx.AsyncClient:
    """AsyncClient with the session cookie pre-set on the jar.

    httpx deprecates per-request `cookies=` for ambiguity around persistence;
    the recommended idiom is to set cookies on the client instance. Note: do
    NOT set `domain="test"` on the cookie — httpx's RFC-strict jar then
    refuses to send the cookie back to the `http://test` base_url, since
    "test" looks like a public-suffix-bare label.

    Targets `_test_app` so the require_user probe route is reachable.
    """
    transport = httpx.ASGITransport(app=_test_app)
    cookies = httpx.Cookies()
    cookies.set(SESSION_COOKIE_NAME, value)
    return httpx.AsyncClient(transport=transport, base_url="http://test", cookies=cookies)


@pytest.mark.asyncio
async def test_require_user_valid_cookie_passes_claims_through(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    # ADR-0018: a valid cookie now also needs its jti to be the admin's current
    # session token. Seed a matching user_sessions row, then forge a cookie
    # carrying that jti.
    jti = uuid.uuid4()
    async with auth_db() as seed:
        seed.add(UserSession(sub=TEST_ADMIN_EMAIL, current_jti=jti))
        await seed.commit()
    # `sst` is required as of the absolute-session-lifetime control (2026-08-04):
    # a token without it is rejected, so a POSITIVE case has to carry one.
    token = encode_jwt(
        {"sub": TEST_ADMIN_EMAIL, "jti": str(jti), "sst": int(time.time())},
        TEST_JWT_SECRET,
    )
    async with _client_with_cookie(token) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 200
    assert resp.json() == {"sub": TEST_ADMIN_EMAIL}


@pytest.mark.asyncio
async def test_require_user_expired_cookie_returns_401() -> None:
    # Hand-build an already-expired JWT.
    now = int(time.time())
    expired = jwt.encode(
        {"sub": TEST_ADMIN_EMAIL, "iat": now - 3600, "exp": now - 60},
        TEST_JWT_SECRET,
        algorithm="HS256",
    )
    async with _client_with_cookie(expired) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


@pytest.mark.asyncio
async def test_require_user_tampered_cookie_returns_401() -> None:
    token = encode_jwt({"sub": TEST_ADMIN_EMAIL}, TEST_JWT_SECRET)
    # Flip a character in the signature segment.
    head, payload, sig = token.split(".")
    tampered = ".".join([head, payload, sig[:-1] + ("A" if sig[-1] != "A" else "B")])
    async with _client_with_cookie(tampered) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_require_user_wrong_secret_returns_401() -> None:
    other_secret = "an-entirely-different-secret-of-32-or-more"
    token = encode_jwt({"sub": TEST_ADMIN_EMAIL}, other_secret)
    async with _client_with_cookie(token) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_require_user_alg_none_attack_returns_401() -> None:
    """Classic 'alg=none' forgery — must be rejected by the algorithms allowlist."""
    forged = jwt.encode({"sub": TEST_ADMIN_EMAIL}, "", algorithm="none")
    async with _client_with_cookie(forged) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401


# ---- AC-AUTHmin.08 — logout -------------------------------------------------


@pytest.mark.asyncio
async def test_logout_clears_cookie_returns_204() -> None:
    async with _client() as client:
        resp = await client.post("/api/auth/logout")

    assert resp.status_code == 204
    set_cookie_headers = resp.headers.get_list("set-cookie")
    matching = [h for h in set_cookie_headers if h.startswith(f"{SESSION_COOKIE_NAME}=")]
    assert matching, "logout did not emit a Set-Cookie clearing the session"
    raw = matching[0].lower()
    # Empty value + Max-Age=0 = the standard "delete cookie" signal.
    empty_unquoted = f"{SESSION_COOKIE_NAME}=;"
    empty_quoted = f'{SESSION_COOKIE_NAME}="";'
    assert empty_unquoted in matching[0] or empty_quoted in matching[0]
    assert "max-age=0" in raw
    # Same security flags as the live cookie.
    assert "httponly" in raw
    assert "samesite=strict" in raw


@pytest.mark.asyncio
async def test_logout_is_idempotent_when_not_logged_in() -> None:
    async with _client() as client:
        first = await client.post("/api/auth/logout")
        second = await client.post("/api/auth/logout")
    assert first.status_code == 204
    assert second.status_code == 204


# ---- AC-AUTHmin.09 — OpenAPI document --------------------------------------


def test_openapi_documents_both_auth_endpoints() -> None:
    """The generated OpenAPI doc must list /api/auth/login and /api/auth/logout
    with correct status codes — that's the contract Nathan codes against."""
    spec = app.openapi()
    paths = spec["paths"]

    assert "/api/auth/login" in paths
    login_post = paths["/api/auth/login"]["post"]
    assert "200" in login_post["responses"]
    assert "401" in login_post["responses"]
    # Request schema present.
    assert login_post["requestBody"]["content"]["application/json"]["schema"]

    assert "/api/auth/logout" in paths
    logout_post = paths["/api/auth/logout"]["post"]
    assert "204" in logout_post["responses"]


# ---- ADR-0018 — sliding-session rotation (the "re-stolen" guarantee) --------
#
# These prove the stateful-rotation guarantee, not the SvelteKit/React client
# machine (Nathan/Jen own the e2e). `_test_app` mounts the auth router AND the
# require_user probe, so one app drives login → renew → logout and then checks
# the gate. The `auth_db` fixture gives all of them the same tables-present DB.

_LOGIN_JSON = {"email": TEST_ADMIN_EMAIL, "password": TEST_ADMIN_PASSWORD}


def _probe_jar_client() -> httpx.AsyncClient:
    """Probe-app client with its OWN cookie jar — login/renew Set-Cookie update it."""
    transport = httpx.ASGITransport(app=_test_app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_renew_rotates_cookie_and_extends(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Renew issues a NEW cookie (rotation) + an expires_at, and the new cookie works."""
    async with _probe_jar_client() as client:
        assert (await client.post("/api/auth/login", json=_LOGIN_JSON)).status_code == 200
        first = client.cookies.get(SESSION_COOKIE_NAME)
        assert (await client.get(_TEST_PROBE_PATH)).status_code == 200

        renew = await client.post("/api/auth/renew")
        assert renew.status_code == 200
        assert "expires_at" in renew.json()

        second = client.cookies.get(SESSION_COOKIE_NAME)
        assert second and second != first  # the cookie rotated
        assert (await client.get(_TEST_PROBE_PATH)).status_code == 200  # new cookie valid


@pytest.mark.asyncio
async def test_old_cookie_rejected_after_rotation(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """A captured cookie dies once rotated out — must be re-stolen (T-S1, John's directive).

    Renew TWICE so the original jti is neither current nor the (grace) previous.
    """
    async with _probe_jar_client() as client:
        await client.post("/api/auth/login", json=_LOGIN_JSON)
        original = client.cookies.get(SESSION_COOKIE_NAME)
        assert original is not None
        await client.post("/api/auth/renew")  # original → previous_jti (within grace)
        await client.post("/api/auth/renew")  # original → neither

    async with _client_with_cookie(original) as stale:
        resp = await stale.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")  # uniform 401, no leak


@pytest.mark.asyncio
async def test_previous_jti_accepted_within_grace(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Right after a single renew, the immediately-previous cookie still works.

    The rotation grace (SESSION_RENEW_GRACE_SECONDS) absorbs the multi-tab /
    in-flight request race so the legitimate user isn't spuriously logged out.
    """
    async with _probe_jar_client() as client:
        await client.post("/api/auth/login", json=_LOGIN_JSON)
        prev = client.cookies.get(SESSION_COOKIE_NAME)
        assert prev is not None
        await client.post("/api/auth/renew")  # prev → previous_jti, rotated_at = now

    async with _client_with_cookie(prev) as inflight:
        # Test runs in << grace seconds, so the previous jti is still honored.
        assert (await inflight.get(_TEST_PROBE_PATH)).status_code == 200


@pytest.mark.asyncio
async def test_second_login_invalidates_first_cookie(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Login is itself a rotation: a fresh login kills the prior session cookie."""
    async with _probe_jar_client() as c1:
        await c1.post("/api/auth/login", json=_LOGIN_JSON)
        first = c1.cookies.get(SESSION_COOKIE_NAME)
        assert first is not None
    async with _probe_jar_client() as c2:
        await c2.post("/api/auth/login", json=_LOGIN_JSON)  # current_jti rotates

    async with _client_with_cookie(first) as stale:
        # start_session clears previous_jti, so the first cookie has no grace.
        assert (await stale.get(_TEST_PROBE_PATH)).status_code == 401


@pytest.mark.asyncio
async def test_logout_invalidates_session_server_side(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Logout deletes the session row — the captured cookie is dead immediately,
    not merely cleared from the browser (the stateful upgrade over AUTH-min)."""
    async with _probe_jar_client() as client:
        await client.post("/api/auth/login", json=_LOGIN_JSON)
        token = client.cookies.get(SESSION_COOKIE_NAME)
        assert token is not None
        assert (await client.get(_TEST_PROBE_PATH)).status_code == 200
        assert (await client.post("/api/auth/logout")).status_code == 204

    async with _client_with_cookie(token) as stale:
        assert (await stale.get(_TEST_PROBE_PATH)).status_code == 401


@pytest.mark.asyncio
async def test_login_sets_readable_expiry_companion_cookie(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """The companion cookie carries expiry (epoch-millis), is NOT HttpOnly, and
    holds no token (ADR-0018 / FORMS-01 — drives the client sliding-session clock)."""
    async with _probe_jar_client() as client:
        resp = await client.post("/api/auth/login", json=_LOGIN_JSON)
    assert resp.status_code == 200
    lines = resp.headers.get_list("set-cookie")
    companion = [h for h in lines if h.startswith("tailor_session_expires=")]
    assert companion, "no companion expiry cookie set on login"
    raw = companion[0]
    assert "httponly" not in raw.lower(), "companion cookie must be readable by JS"
    assert "samesite=strict" in raw.lower()
    # Value is a bare epoch-millis integer — never the JWT.
    value = raw.split(";", 1)[0].split("=", 1)[1]
    assert value.isdigit() and len(value) >= 13, f"expected epoch-millis, got {value!r}"


# ---- Absolute session lifetime (Orly, merge gate 2026-08-04) ----------------
# The sliding session (ADR-0018) extends `exp` on activity and `renew` mints a fresh
# token for anyone holding a currently-valid cookie — so without a ceiling measured
# from LOGIN, a stolen cookie is renewable forever. `sst` is that ceiling.


@pytest.mark.asyncio
async def test_login_stamps_session_start_time(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Login stamps `sst`, and it is the moment of login (== iat at issue)."""
    async with _client() as client:
        resp = await client.post(
            "/api/auth/login",
            json={"email": TEST_ADMIN_EMAIL, "password": TEST_ADMIN_PASSWORD},
        )
    assert resp.status_code == 200
    cookie = resp.cookies.get(SESSION_COOKIE_NAME)
    assert cookie, "session cookie missing on success"
    claims = jwt.decode(cookie, TEST_JWT_SECRET, algorithms=["HS256"])
    assert isinstance(claims["sst"], int)
    # Same clock, same request — allow a second of slack rather than asserting equality
    # on two separate time.time() reads.
    assert abs(claims["sst"] - claims["iat"]) <= 1


@pytest.mark.asyncio
async def test_renew_copies_session_start_time_forward(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """Renew must COPY `sst`, never restamp it.

    Restamping would reset the ceiling on every renewal, which is the same as having
    no ceiling — the exact hole this control closes. The `jti` must still rotate, so
    this also proves the two claims are treated differently on purpose.
    """
    jti = uuid.uuid4()
    async with auth_db() as seed:
        seed.add(UserSession(sub=TEST_ADMIN_EMAIL, current_jti=jti))
        await seed.commit()
    started = int(time.time()) - 3600  # an hour into the session
    token = encode_jwt(
        {"sub": TEST_ADMIN_EMAIL, "jti": str(jti), "role": "agency", "sst": started},
        TEST_JWT_SECRET,
    )
    async with _client_with_cookie(token) as client:
        resp = await client.post("/api/auth/renew")
    assert resp.status_code == 200
    rotated = resp.cookies.get(SESSION_COOKIE_NAME)
    assert rotated, "renew issued no cookie"
    renewed = jwt.decode(rotated, TEST_JWT_SECRET, algorithms=["HS256"])
    assert renewed["sst"] == started, "renew restamped sst — the ceiling would never bind"
    assert renewed["jti"] != str(jti), "renew must still rotate the jti (ADR-0018)"


@pytest.mark.asyncio
async def test_require_user_rejects_token_without_session_start(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """No `sst` → 401. Absent must not mean unlimited, or the control is decorative."""
    jti = uuid.uuid4()
    async with auth_db() as seed:
        seed.add(UserSession(sub=TEST_ADMIN_EMAIL, current_jti=jti))
        await seed.commit()
    token = encode_jwt({"sub": TEST_ADMIN_EMAIL, "jti": str(jti)}, TEST_JWT_SECRET)
    async with _client_with_cookie(token) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")


@pytest.mark.asyncio
async def test_require_user_rejects_session_past_the_absolute_ceiling(
    auth_db: async_sessionmaker[AsyncSession],
) -> None:
    """A cryptographically VALID, UNEXPIRED, CURRENT-jti cookie still 401s once the
    session behind it is older than SESSION_ABSOLUTE_MAX_SECONDS.

    This is the stolen-cookie case in one test: every other gate passes and the
    request is refused anyway, which is what an upper bound means.
    """
    jti = uuid.uuid4()
    async with auth_db() as seed:
        seed.add(UserSession(sub=TEST_ADMIN_EMAIL, current_jti=jti))
        await seed.commit()
    ceiling = get_settings().SESSION_ABSOLUTE_MAX_SECONDS
    token = encode_jwt(
        {
            "sub": TEST_ADMIN_EMAIL,
            "jti": str(jti),
            "role": "agency",
            "sst": int(time.time()) - ceiling - 1,
        },
        TEST_JWT_SECRET,
    )
    async with _client_with_cookie(token) as client:
        resp = await client.get(_TEST_PROBE_PATH)
    assert resp.status_code == 401
    assert resp.json() == _envelope("UNAUTHENTICATED")

    # And renew cannot rescue it — the same gate runs before the route body.
    async with _client_with_cookie(token) as client:
        renew_resp = await client.post("/api/auth/renew")
    assert renew_resp.status_code == 401
