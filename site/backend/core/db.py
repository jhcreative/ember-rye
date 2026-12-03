"""Async SQLAlchemy engine + session factory.

S1-04 stubbed this module so importers could reference the names; S2-CMS-01
fills in the engine and session factory now that the first model and
migration exist.

The engine is built once per process at import time, bound to
`Settings().DATABASE_URL`. `get_session` is the FastAPI dependency every
DB-touching route consumes — it yields an `AsyncSession` and handles
commit/rollback/close in the standard idiom.

For tests, see `tests/conftest.py`: a fresh engine is built per test session
against the test DATABASE_URL (sqlite+aiosqlite by default), and the
`get_session` dependency is overridden via FastAPI's dependency_overrides
mechanism to yield from the test session factory. The production code path
below is therefore never exercised by tests — it does not need test-aware
branching.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from core.config import get_settings


def _build_engine_and_factory() -> tuple[AsyncEngine, async_sessionmaker[AsyncSession]]:
    """Construct the engine + session factory from settings.

    Why a function (instead of two top-level statements): keeps the engine
    construction local so a test that wants to swap the URL can replace the
    factory without touching imports. Production callers go through the
    module-level `engine` and `async_session_factory` below.
    """
    settings = get_settings()
    eng = create_async_engine(
        settings.DATABASE_URL,
        # echo=False is the production default; flip to True in dev .env if
        # you need to see emitted SQL during a debugging session.
        echo=False,
        # `future=True` is the SQLAlchemy 2.0 default but we set it explicitly
        # so a downgrade to a pre-2.0 SQLAlchemy version (which we forbid via
        # ADR-0001 anyway) would not silently change behavior.
        future=True,
    )
    factory = async_sessionmaker(eng, class_=AsyncSession, expire_on_commit=False)
    return eng, factory


engine, async_session_factory = _build_engine_and_factory()


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency that yields a per-request AsyncSession.

    Standard idiom: open a session, yield it, and on clean return commit;
    on exception rollback; in any case close. Routes that need a transaction
    larger than a single request use `session.begin()` inside the route body
    — the per-request commit at the bottom is fine for the CMS-01 endpoints
    which are each a single logical write.

    `expire_on_commit=False` (set on the sessionmaker) means the route can
    safely return ORM objects after commit; without it, attribute access on
    a returned model triggers a refresh against a closed session.

    DECLARE IT WITH `scope="function"`, always: `Depends(get_session, scope="function")`
    (ADR-0102-a-request-session-closes-before-its-response, BACKLOG-0245). With FastAPI's default
    ("request") scope, the code after `yield` (the commit, and the connection's return to the
    pool) runs AFTER the response has been sent and AFTER its background tasks. Two defects
    followed, both measured:
    - a job that opens its own session ran while this one still held a pooled connection in an
      open transaction, the hold-and-wait behind the 0236/0243 pool deadlocks;
    - a commit that failed did so after the client had already been told 200.
    Function scope commits (or rolls back) and closes as the endpoint returns, ahead of both, so
    a failed commit becomes the response's 500. `tests/test_session_scope.py` fails on any route
    that takes this dependency at another scope.
    """
    async with async_session_factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        # Closing is handled by the `async with` context manager.
