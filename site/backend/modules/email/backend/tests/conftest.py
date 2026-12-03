"""Fixtures for the Email-sync module DB-backed tests (F2a).

RUN CONTEXT: these execute in a VENDORED instance (a `--module email` scaffold), NOT the
Tailor repo — there the generated `models/__init__.py` block imports the module models, so
`Base.metadata.create_all` (the SQLite test path) creates `mod_email_consent` /
`mod_email_mirror_job`, and the core fixtures are in scope from the instance's top-level
`tests/conftest.py`.

pytest only auto-applies conftest fixtures from the rootdir DOWN to a test file's
directory; the core `tests/conftest.py` is a SIBLING of `modules/`, not an ancestor of
these tests, so its fixtures are out of scope here. Re-import the whole dependency chain
into this namespace to make them local (same pattern as the ecom/providers module
conftests). `# noqa: F401` — imported for their fixture side effect.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import (
    _override_get_session_dep,
    _reset_rate_limiters,
    _session_factory,
    _test_engine,
    admin_client,
    anon_client,
    db_session,
    make_role_client,
    recorded_sessions,
    seed_home,
)


@pytest.fixture
async def editor_client(
    _override_get_session_dep: None, db_session: AsyncSession
) -> httpx.AsyncClient:
    """An authenticated editor client — every M1b config route gates on require_editor.

    Depends on `_override_get_session_dep`, which is load-bearing (MOD-02): `make_role_client` only
    forges the cookie, it does NOT install the `get_session` override, and without it the route
    bodies hit the production engine where `create_all` never ran.
    """
    return await make_role_client(db_session, role="editor", email="editor@test.example")
