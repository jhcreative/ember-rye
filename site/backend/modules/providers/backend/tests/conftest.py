"""Fixtures for the Providers module DB-backed tests (MOD-01).

RUN CONTEXT: these tests execute in a VENDORED instance (a `--module providers`
scaffold), NOT in the Tailor repo — there, the generated `models/__init__.py`
block imports the module models, so `Base.metadata.create_all` (the SQLite test
path, core conftest) creates the `mod_providers_*` tables, and the core fixtures
(`admin_client`, `make_role_client`, `db_session`, the engine/session overrides)
are in scope from the instance's top-level `tests/conftest.py`.

Wiring module-test COLLECTION into the instance suite (so pytest discovers this
package and shares the core conftest) is part of Cesar's scaffold module-install
task — see the MOD-01 test contract. Until that exists these are written-to-
convention and gate on the instance harness; the pure `test_csv_import.py` in this
directory runs anywhere with no harness.

The one thing the SQLite test path does NOT give us that production does: the
region seed (that lives in the module migration, which the test path skips). So
`seed_regions` below inserts the handful of regions a test needs, the same way the
core `seed_home` fixture stands in for the home-row seed.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

# Module models — vendored path in the instance.
from modules.providers.backend.models import Region, Service

# Core instance test helpers (top-level `tests` package in a scaffolded instance).
#
# Fixture visibility (MOD-02): pytest only auto-applies conftest fixtures from the
# rootdir DOWN to a test file's directory. The core `tests/conftest.py` is a SIBLING
# of `modules/` — not an ancestor of these module tests — so its fixtures are out of
# scope here. Fixtures are just decorated functions, so we re-import the whole
# dependency chain into THIS conftest's namespace, which makes them local fixtures for
# every test in this package. Import the transitive deps too (the underscore-prefixed
# engine/session/override fixtures), or pytest can resolve `admin_client` but not the
# `_session_factory` it needs. These are imported for their fixture SIDE EFFECT and never
# referenced by name, so ruff sees them as unused — exempted in pyproject's per-file-ignores
# rather than per-line: a per-line suppression cannot share a line with the `# type: ignore`
# mypy needs, because ruff reads the rest of that line as its code list.
from tests.conftest import (
    _override_get_session_dep,
    _reset_rate_limiters,
    _session_factory,
    _test_engine,
    admin_client,
    anon_client,
    db_session,
    make_role_client,
    seed_home,
)

_SEED_REGIONS = [("CA", "California"), ("TX", "Texas"), ("NY", "New York")]


@pytest.fixture
async def seed_regions(db_session: AsyncSession) -> AsyncIterator[list[Region]]:
    """Insert a few regions (the migration seeds all 51 in prod; the test path skips it)."""
    regions = [Region(code=c, name=n) for c, n in _SEED_REGIONS]
    db_session.add_all(regions)
    await db_session.commit()
    yield regions


@pytest.fixture
async def seed_service(db_session: AsyncSession) -> AsyncIterator[Service]:
    svc = Service(slug="plumbing", name="Plumbing")
    db_session.add(svc)
    await db_session.commit()
    yield svc


@pytest.fixture
async def editor_client(
    _override_get_session_dep: None, db_session: AsyncSession
) -> httpx.AsyncClient:
    """An authenticated editor-role client (writes gate on require_editor, ADR-0027).

    Depends on `_override_get_session_dep` — this is load-bearing, not decorative
    (MOD-02). `make_role_client` only forges the cookie; it does NOT install the
    `get_session` app override. Without that override the route bodies fall back to
    the PRODUCTION engine (a different in-memory SQLite DB where `create_all` never
    ran → `no such table: user_sessions` at auth). Core `admin_client`/`anon_client`
    declare the same dependency; a module test that requested only `editor_client`
    (no `anon_client`) was silently exercising the unmigrated production engine.
    """
    return await make_role_client(db_session, role="editor", email="editor@test.example")
