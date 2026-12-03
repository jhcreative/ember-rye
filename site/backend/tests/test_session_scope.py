"""A request's session is closed before its response is sent and before its background tasks run.

BACKLOG-0245 (ADR-0102-a-request-session-closes-before-its-response). On FastAPI 0.141 a `yield`
dependency declared with the default ("request") scope tears down AFTER the response has been
sent and AFTER `BackgroundTasks` have run (`fastapi/routing.py`: the request exit stack wraps
`await response(...)`, the function exit stack does not). For `get_session` that meant two
things, both measured here against the routers' own `_SESSION_DEP` objects:

- a background job that opens its own session ran while the request still held a pooled
  connection in an open transaction: the hold-and-wait behind 0236 and 0243;
- a commit that failed did so after the client had already been told 200.

`scope="function"` moves the teardown (commit, or rollback, then close) to the moment the
endpoint returns, ahead of both. These tests pin that for every route in the app, and prove
the behaviour through the exact dependency objects the routers declare.
"""

from __future__ import annotations

import importlib
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from fastapi import BackgroundTasks, FastAPI
from fastapi.dependencies.models import Dependant
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from core.db import get_session
from main import app
from tests._routes import api_routes

# Every core module that declares its own session dependency. Module routers are covered by
# the route walk below whenever they are vendored into the app under test.
_CORE_SESSION_DEPS = [
    "routers.tags",
    "routers.auth",
    "routers.media",
    "routers.users",
    "routers.documents",
    "routers.portability",
    "routers.redirects",
    "routers.pages",
    "routers.alterations",
    "routers.site_settings",
    "routers.search",
    "routers.analytics",
    "routers.integrations",
    "core.auth",
    "core.content_privilege",
]


def _walk(dependant: Dependant) -> Iterator[Dependant]:
    for sub in dependant.dependencies:
        yield sub
        yield from _walk(sub)


def test_every_route_takes_its_session_at_function_scope() -> None:
    """Structural guard: a route added later with a bare `Depends(get_session)` fails here,
    which is the "future route written without knowing the trap" 0245 stays open for."""
    offenders: list[str] = []
    seen = 0
    for route in api_routes(app.routes):
        for dep in _walk(route.dependant):
            if dep.call is get_session:
                seen += 1
                if dep.scope != "function":
                    methods = sorted(route.methods or ())
                    offenders.append(f"{methods} {route.path} (scope={dep.scope!r})")
    assert seen > 0, "no route takes get_session: the walk is looking at the wrong thing"
    assert offenders == [], "request-scoped session (commits after the response):\n" + "\n".join(
        sorted(set(offenders))
    )


@pytest.mark.parametrize("module_name", _CORE_SESSION_DEPS)
def test_each_declared_session_dependency_is_function_scoped(module_name: str) -> None:
    dep = importlib.import_module(module_name)._SESSION_DEP
    assert dep.dependency is get_session
    assert dep.scope == "function"


def _app_using(session_dep: Any, probe: dict[str, Any]) -> FastAPI:
    """A one-route app built on a router's REAL `_SESSION_DEP` object, so the scope under test
    is the one production declares, not one the test chose."""
    mini = FastAPI()

    @mini.post("/write-then-queue")
    async def _route(
        background: BackgroundTasks, session: AsyncSession = session_dep
    ) -> dict[str, str]:
        probe["session"] = session
        await session.execute(text("SELECT 1"))  # a read opens the transaction

        async def _job() -> None:
            probe["held_during_job"] = session.in_transaction()

        background.add_task(_job)
        return {"ok": "yes"}

    return mini


@pytest.fixture
def _factory(
    _session_factory: async_sessionmaker[AsyncSession],
) -> async_sessionmaker[AsyncSession]:
    return _session_factory


async def test_a_background_job_starts_after_the_request_session_is_closed(
    _factory: async_sessionmaker[AsyncSession],
) -> None:
    """Red on the old wiring: the job ran with the request's transaction still open."""
    from routers.tags import _SESSION_DEP

    probe: dict[str, Any] = {}
    mini = _app_using(_SESSION_DEP, probe)

    async def _get() -> AsyncIterator[AsyncSession]:
        async with _factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    mini.dependency_overrides[get_session] = _get
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=mini), base_url="http://test"
    ) as client:
        res = await client.post("/write-then-queue")
    assert res.status_code == 200
    assert probe["held_during_job"] is False


async def test_a_commit_that_fails_is_the_responses_error_not_a_silent_200(
    _factory: async_sessionmaker[AsyncSession],
) -> None:
    """AC-4. Red on the old wiring: the client was sent 200 before the commit ran, so the
    failure could only surface after the fact (here, as an exception out of the transport)."""
    from routers.tags import _SESSION_DEP

    mini = _app_using(_SESSION_DEP, {})

    async def _get_failing_commit() -> AsyncIterator[AsyncSession]:
        async with _factory() as session:
            try:
                yield session
                raise RuntimeError("commit failed")  # stands in for a failed COMMIT
            except RuntimeError:
                await session.rollback()
                raise

    mini.dependency_overrides[get_session] = _get_failing_commit
    status: int | None = None
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=mini, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        status = (await client.post("/write-then-queue")).status_code
    assert status == 500


async def test_editor_module_feed_routes_release_the_auth_read_before_a_provider_runs(
    admin_client: httpx.AsyncClient,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """0245 (e): `require_editor` reads through the request session, so an editor route that
    calls a module provider (which opens its own session) held two connections at once."""
    import routers.integrations as integ

    held: list[bool] = []

    async def _scopes(_module_key: str, _feed_ref: str) -> list[Any]:
        held.extend(s.in_transaction() for s in recorded_sessions)
        return []

    class _Connector:
        def __init__(self, *_a: Any) -> None:
            pass

        async def fetch(self) -> list[Any]:
            held.extend(s.in_transaction() for s in recorded_sessions)
            return []

    monkeypatch.setattr(integ, "module_feed_scopes", _scopes)
    monkeypatch.setattr(integ, "ModuleFeedConnector", _Connector)
    async with admin_client as ad:
        r1 = await ad.get(
            "/api/feeds/module-scopes", params={"module_key": "x", "feed_ref": "y"}
        )
        r2 = await ad.post(
            "/api/feeds/inspect-module", json={"module_key": "x", "feed_ref": "y"}
        )
    assert r1.status_code == 200, r1.text
    assert r2.status_code == 200, r2.text
    assert held, "the probes never ran"
    assert not any(held), held
