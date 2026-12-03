"""Shared pytest fixtures — database, clients, seed data.

Two important context points up front:

  1. **Test DB is SQLite (aiosqlite) by default.** `TAILOR_TEST_DATABASE_URL` runs the same
     suite on Postgres (BACKLOG-0260, `tools/postgres-suite/check.sh`); see `_reset_postgres`.
     The rest of this note is the SQLite default's history. Phase 1 has no CI
     infrastructure that runs Postgres alongside the test suite, and the
     existing test_health/test_auth_min files already use aiosqlite. We
     follow that convention. The Page model is dialect-aware: every
     server_default in Postgres has a Python-side `default=` that fills
     the same role for SQLite. The Alembic migration is Postgres-specific
     (gen_random_uuid, partial unique index, BEFORE-UPDATE trigger) and is
     verified separately — see `test_pages_migration.py`.

  2. **Schema is created via `Base.metadata.create_all` for tests.**
     Running the actual migration against SQLite would fail on
     `gen_random_uuid()` and the `postgresql_where` clause. The fixture
     here uses SQLAlchemy's metadata-create path, which is a faithful
     mirror of the migration for the columns + the regular unique index
     on slug; the partial-unique-index and the trigger are tested
     structurally (against Base.metadata) and via migration-level tests.

The setup pattern for both engines (production and test) lives in
`core/db.py`. Tests override the `get_session` dependency on the FastAPI
app so the route bodies use the test session factory.
"""

from __future__ import annotations

import os
import time
import uuid
from collections.abc import AsyncIterator, Iterator

# Required env vars must be set BEFORE main is imported; main.py calls
# get_settings() at module load (the AC-04.04 fail-fast contract) and
# core.db builds the engine from those settings on import.
#
# `get_settings()` is `@lru_cache`d — the FIRST import of `main` snapshots
# whatever's in os.environ at that moment, and every later read sees the
# cached snapshot. So if `test_auth_min.py` were to set ADMIN_PASSWORD_HASH
# at its own module-load time (which is AFTER conftest+main have already
# run), its real hash would never reach the running app — the cache would
# still hold whatever conftest placed here. The shared `_test_admin` module
# breaks the ordering trap by giving conftest the real hash directly.
from tests._test_admin import (
    TEST_ADMIN_EMAIL,
    TEST_ADMIN_HASH,
    TEST_JWT_SECRET,
)

# Default is in-memory SQLite (fast, DB-free, the normal gate). A Postgres URL can be
# injected via TAILOR_TEST_DATABASE_URL to run the suite against a REAL Postgres — the
# only context where DB-level concurrency controls (partial-unique indexes, advisory
# locks) actually engage, so the concurrency proofs are reproducible from the tree. Unset
# → byte-identical to the prior hardcoded default. (Identical to the F1 override on
# feat/ecom-capacity-reservation; merges trivially once F1 lands on develop.)
_TEST_DATABASE_URL = os.environ.get("TAILOR_TEST_DATABASE_URL", "sqlite+aiosqlite:///:memory:")

os.environ.setdefault("DATABASE_URL", _TEST_DATABASE_URL)
os.environ.setdefault("JWT_SECRET", TEST_JWT_SECRET)
os.environ.setdefault("ADMIN_EMAIL", TEST_ADMIN_EMAIL)
os.environ.setdefault("ADMIN_PASSWORD_HASH", TEST_ADMIN_HASH)
os.environ.setdefault("SITE_NAME", "Test Tailor Site")
# Every instance's .env carries ORIGIN (the frontend's CSRF origin, read by the backend too), and
# since BACKLOG-0271 the reset link is built on it when APP_BASE_URL is unset. Set here as it is
# on a box, so the reset tests exercise the configured path; 0271's own tests blank it.
os.environ.setdefault("ORIGIN", "https://test.example")
# Breach screening (BACKLOG-0001) is ON by default in a real instance and makes an
# outbound request on the password-reset path. A test suite that reaches the network
# is not a test suite: it fails on a plane, it is slow, and it silently depends on a
# third party's uptime for a result it reports as ours. OFF here, globally — the
# screening's own tests drive `core.password_screening` directly with a stub
# transport, and the route tests patch `routers.auth.screen_password` by name (the
# established outbound-mocking convention, see tests/test_feeds.py).
os.environ.setdefault("PASSWORD_SCREENING_ENABLED", "false")

# Every import below is E402 on purpose: app modules read the environment set above at
# import time (get_settings fails fast), so they must come after it.
import httpx  # noqa: E402 — env is set first
import pytest  # noqa: E402 — env is set first
from sqlalchemy import select  # noqa: E402 — env is set first
from sqlalchemy.ext.asyncio import (  # noqa: E402 — env is set first
    AsyncConnection,
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from core.auth import (  # noqa: E402 — env is set first
    SESSION_COOKIE_NAME,
    encode_jwt,
    hash_password,
)
from core.bootstrap import ensure_bootstrap_user  # noqa: E402 — env is set first
from core.config import get_settings  # noqa: E402 — env is set first
from core.db import get_session  # noqa: E402 — env is set first
from core.rate_limit import ALL_LIMITERS  # noqa: E402 — env is set first
from main import app  # noqa: E402 — env is set first
from models import Base, Page, User, UserSession  # noqa: E402 — env is set first


@pytest.fixture(autouse=True)
def _reset_rate_limiters() -> None:
    """PQ-7 clean state: both `core.rate_limit` singletons are module-level,
    shared by every test in the process. Without a reset, hits recorded by
    one test count against the next — and `login_limiter` in particular
    (added closing C-1, `docs/security/reviews/ADR-0027-rbac-user-surface-
    review.md`) is exercised by nearly every fixture in this file
    (`admin_client`, `make_role_client`) as well as directly by
    `test_auth_min.py`/`test_users.py`. GLOBAL (not file-local like
    `test_password_reset.py`'s own narrower version of this fixture used to
    be, before login needed the same treatment) — every test in the suite
    gets a clean budget, not just the ones in one file. Production code
    never calls `.reset()`.
    """
    for limiter in ALL_LIMITERS:
        limiter.reset()


# ---- Engine / session factory ---------------------------------------------


_postgres_schema_built = False


async def _reset_postgres(conn: AsyncConnection) -> None:
    """Clean state on a real Postgres (BACKLOG-0260), where the database outlives the engine.

    The first test of the run rebuilds `public` from scratch, so nothing an earlier run left
    behind survives. Every later test empties every table instead of rebuilding them: the
    same clean start (PQ-7) at a third of the cost. SQLite needs neither — its in-memory
    database dies with the engine.
    """
    global _postgres_schema_built
    if not _postgres_schema_built:
        await conn.exec_driver_sql("DROP SCHEMA public CASCADE")
        await conn.exec_driver_sql("CREATE SCHEMA public")
        await conn.run_sync(Base.metadata.create_all)
        _postgres_schema_built = True
        return
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    await conn.exec_driver_sql(f"TRUNCATE {tables} RESTART IDENTITY CASCADE")


@pytest.fixture(scope="function")
async def _test_engine() -> AsyncIterator[AsyncEngine]:
    """Per-test engine + schema. PQ-7 — clean state, no test depends on another.

    Function-scoped (not session-scoped) on purpose: the SQLite in-memory
    database lives only for the duration of the engine's connection pool.
    Function-scoped engines guarantee every test starts from an empty schema,
    which matches PQ-7's "clean state per run."

    `pytest-asyncio` is configured in `asyncio_mode = "auto"` (see pyproject)
    so plain `@pytest.fixture` on an async function is the right decoration.
    """
    engine = create_async_engine(_TEST_DATABASE_URL, echo=False, future=True)
    async with engine.begin() as conn:
        if engine.dialect.name == "postgresql":
            await _reset_postgres(conn)
        else:
            await conn.run_sync(Base.metadata.create_all)
    # Mirror what main.py's startup lifespan does in production (ADR-0026).
    # httpx's ASGITransport does NOT run FastAPI lifespan events — only a real
    # ASGI server (uvicorn) does — so tests must seed the bootstrap user
    # explicitly, here, once per test engine, or every login test would 401
    # against an empty `users` table.
    factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as seed_session:
        await ensure_bootstrap_user(seed_session, get_settings())
    yield engine
    await engine.dispose()


@pytest.fixture(scope="function")
async def _session_factory(
    _test_engine: AsyncEngine,
) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """Test session factory — per-test, bound to the per-test engine.

    Both the test's own `db_session` and the dependency-override yield
    sessions from this same factory so the test setup and the HTTP route
    code share the underlying database state.

    Yields (not returns) so pytest-asyncio's auto mode handles the
    fixture lifecycle uniformly with the other async fixtures here.
    """
    factory = async_sessionmaker(_test_engine, class_=AsyncSession, expire_on_commit=False)
    yield factory


@pytest.fixture(scope="function")
async def db_session(
    _session_factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[AsyncSession]:
    """Per-test AsyncSession for direct setup work in tests.

    Each HTTP request the test makes gets its OWN session (see the
    `_override_get_session_dep` fixture below) so commits and rollbacks
    inside route bodies behave like they would in production. The
    `db_session` here is a parallel session the test uses for inserting
    seed data and querying state directly — it does not share the route's
    transaction. They share the same database (the per-test in-memory
    SQLite) so writes through one session are visible to the other after
    commit.
    """
    async with _session_factory() as session:
        yield session


# ---- Seed home page -------------------------------------------------------


@pytest.fixture(scope="function")
async def seed_home(db_session: AsyncSession) -> AsyncIterator[Page]:
    """Insert the home row that the migration would have seeded.

    The Postgres migration seeds this row on `alembic upgrade head`. The
    SQLite test path doesn't run the migration, so we seed manually here
    using the same defaults the migration uses.
    """
    # Home's title is its OWN page title ("Home"), decoupled from SITE_NAME — the
    # same defaults the migration now uses (John, 2026-06-26). No body <h1>: the
    # canonical .tlr-page-title-display heading (frontend) is the one title.
    home = Page(
        id=uuid.uuid4(),
        slug="home",
        title="Home",
        html=(
            "<!-- placeholder home composition — replaced when Jony's "
            "approved markup lands. -->\n"
            "<section>\n"
            "  <p>This is the seeded home page. Edit it through /workbench.</p>\n"
            "</section>\n"
        ),
        js="",
        scss="",
        sort_order=0,
        is_home=True,
        status="published",
    )
    db_session.add(home)
    await db_session.commit()
    # Deliberately NOT calling `await db_session.refresh(home)` — refresh
    # auto-begins a new transaction on `db_session`, and on SQLite/aiosqlite
    # with StaticPool the single underlying connection only allows one
    # transaction at a time. Leaving the seed session "between transactions"
    # frees the connection for the per-request route sessions to operate.
    yield home


# ---- HTTP clients ---------------------------------------------------------


@pytest.fixture
async def _override_get_session_dep(
    _session_factory: async_sessionmaker[AsyncSession],
    db_session: AsyncSession,
) -> AsyncIterator[None]:
    """Wire the test-DB session factory into the FastAPI app's dependency graph.

    Each HTTP request gets its own AsyncSession from `_session_factory` and
    follows the same commit/rollback/close lifecycle as the production
    `core.db.get_session`. That matters because the route bodies depend on
    `IntegrityError` triggering a rollback that does not blow away the test
    setup — sharing one session across the entire test would mean the
    route's rollback wipes the test's seed data too.

    The `db_session` parameter is requested only to ensure pytest constructs
    the engine + factory before this fixture's app-override runs; it is not
    used directly here.

    Opt-in (NOT autouse). Tests that don't touch the DB — test_health,
    test_auth_min, test_auth_min_orly_followups — do not pay the engine-
    setup cost. Tests that do touch the DB request `anon_client` or
    `admin_client`, both of which depend transitively on this fixture.
    """

    async def _get_test_session() -> AsyncIterator[AsyncSession]:
        async with _session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_session] = _get_test_session
    # A job that runs AFTER the response opens its own session from `async_session_factory`, not
    # through the dependency (ADR-0102). The forgot-password job (BACKLOG-0272) is one: point its
    # name at the test factory too, so its token rows and audit rows land in this test's database.
    import routers.auth as auth_router

    saved_factory = auth_router.async_session_factory
    auth_router.async_session_factory = _session_factory
    yield
    auth_router.async_session_factory = saved_factory
    app.dependency_overrides.pop(get_session, None)


@pytest.fixture
def anon_client(_override_get_session_dep: None) -> httpx.AsyncClient:
    """Unauthenticated httpx client targeting the production app.

    Depends on `_override_get_session_dep` so route bodies that use
    `get_session` consume the test DB instead of the production engine.
    """
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.fixture
async def admin_client(
    _override_get_session_dep: None,
    db_session: AsyncSession,
) -> httpx.AsyncClient:
    """Authenticated httpx client — carries a valid agency session cookie.

    The cookie is a real JWT signed with the test JWT_SECRET, carrying a `jti`
    and `role: "agency"` (ADR-0026 — `require_agency` 403s without the role
    claim, so every test using this fixture needs it, not just the jti).
    ADR-0018 made `require_user` stateful: it checks the token's jti against
    the `user_sessions` store, so this fixture seeds a matching `current_jti`
    row (same idiom as `seed_home` — commit on `db_session`, no refresh).
    `sub` is the bootstrap user's EMAIL (seeded by `_test_engine` via
    `ensure_bootstrap_user`) — matches how production login actually derives
    `sub` (routers/auth.py: `sub = user.email`, kept email-shaped so
    `Page.author`/`last_edited_by` stay human-readable; see that route's
    comment for the full why). Without the row, every agency request would
    401 as if superseded. Tests that assert "auth required" use `anon_client`;
    tests of agency-gated endpoints use `admin_client`.
    """
    settings = get_settings()
    result = await db_session.execute(
        select(User).where(User.email == settings.ADMIN_EMAIL.strip().lower())
    )
    user = result.scalar_one()
    sub = user.email
    jti = uuid.uuid4()
    db_session.add(UserSession(sub=sub, current_jti=jti))
    await db_session.commit()
    # `sst` mirrors what login stamps — without it require_user 401s on the absolute
    # session ceiling (core/auth.py). A fixture that cannot authenticate tests nothing.
    token = encode_jwt(
        {"sub": sub, "jti": str(jti), "role": user.role, "sst": int(time.time())},
        settings.JWT_SECRET,
    )
    transport = httpx.ASGITransport(app=app)
    cookies = httpx.Cookies()
    cookies.set(SESSION_COOKIE_NAME, token)
    return httpx.AsyncClient(transport=transport, base_url="http://test", cookies=cookies)


async def make_role_client(
    db_session: AsyncSession,
    role: str,
    email: str,
    *,
    first_name: str | None = "Test",
    last_name: str | None = "User",
) -> httpx.AsyncClient:
    """Shared test utility (NOT a fixture — a plain function tests call
    directly) for the ADR-0027 role matrix: creates a real `User` row with
    `role`, seeds a matching `UserSession`, and returns an authenticated
    client. Deliberately not a `@pytest.fixture` — `test_users.py` and
    `test_pages_authorship.py` both need several DIFFERENT roles per test
    (e.g. two distinct `author` accounts to prove cross-author isolation),
    which a single fixture can't parameterize cleanly; a plain async helper
    called with whatever role/email a given test needs is simpler than
    fixture-parametrize gymnastics for this shape of need.

    `status='active'` and a real (fast-cost) password hash are set even
    though no test logs in through `/api/auth/login` with this account — the
    JWT is forged directly (same idiom as `admin_client`), so the password
    itself is never exercised here. Kept realistic anyway so a future test
    that DOES want to log in through the real endpoint can reuse this helper
    without surprises.
    """
    user = User(
        email=email,
        first_name=first_name,
        last_name=last_name,
        password_hash=hash_password("not-exercised-password-123"),
        role=role,
        status="active",
    )
    db_session.add(user)
    await db_session.flush()

    jti = uuid.uuid4()
    db_session.add(UserSession(sub=email, current_jti=jti))
    await db_session.commit()

    settings = get_settings()
    token = encode_jwt(
        {"sub": email, "jti": str(jti), "role": role, "sst": int(time.time())},
        settings.JWT_SECRET,
    )
    transport = httpx.ASGITransport(app=app)
    cookies = httpx.Cookies()
    cookies.set(SESSION_COOKIE_NAME, token)
    return httpx.AsyncClient(transport=transport, base_url="http://test", cookies=cookies)


@pytest.fixture
def recorded_sessions(
    _session_factory: async_sessionmaker[AsyncSession],
    _override_get_session_dep: None,
) -> Iterator[list[AsyncSession]]:
    """Route requests through sessions this test can see, so code that opens its OWN session
    can ask whether the request's session is still holding its connection (an open
    transaction) at that moment. That is the hold-and-wait that exhausted the pool
    (BACKLOG-0236, BACKLOG-0243): each request needing two connections at once.

    Depends on `_override_get_session_dep` so it is installed AFTER that fixture's override,
    whichever client fixture the test asks for and in whatever order."""
    seen: list[AsyncSession] = []

    async def _get() -> AsyncIterator[AsyncSession]:
        async with _session_factory() as session:
            seen.append(session)
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    saved = app.dependency_overrides.get(get_session)
    app.dependency_overrides[get_session] = _get
    yield seen
    if saved is None:
        app.dependency_overrides.pop(get_session, None)
    else:
        app.dependency_overrides[get_session] = saved
