"""Fixtures for the Ecom module DB-backed tests (ECOM-FRESH-M2b).

RUN CONTEXT: these execute in a VENDORED instance (a `--module email --module ecom` scaffold),
NOT the Tailor repo — there the generated `models/__init__.py` block imports the
module models, so `Base.metadata.create_all` (the SQLite test path) creates
`sellable_ext`, and the core fixtures are in scope from the instance's top-level
`tests/conftest.py`.

pytest only auto-applies conftest fixtures from the rootdir DOWN to a test file's
directory; the core `tests/conftest.py` is a SIBLING of `modules/`, not an ancestor
of these tests, so its fixtures are out of scope here. Re-import the whole dependency
chain into this namespace to make them local (same pattern as the Providers module
conftest). `# noqa: F401` — imported for their fixture side effect.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from modules.ecom.backend.models import EcomShippingTier
from tests.conftest import (
    _override_get_session_dep,
    _reset_rate_limiters,
    _session_factory,
    _test_engine,
    admin_client,
    anon_client,
    make_role_client,
    seed_home,
)
from tests.conftest import db_session as _core_db_session


@pytest.fixture
async def db_session(_core_db_session: AsyncSession) -> AsyncSession:
    """Core's session, with the shop able to ship (ecom08).

    Shipping is per order from a tier table, and a shop with a physical good in the cart
    and NO tier refuses to sell (`SHIPPING_NOT_CONFIGURED`) — the same refusal it makes
    without a customer list. The ecom08 migration seeds one free open-ended tier on every
    shop that shipped free; `create_all` runs no migration, so this fixture is that seed.
    A test that wants a charge replaces the rows (see `_set_tiers` in the checkout tests).

    Insert-if-absent, because the Postgres truth-pass path does not reset between tests
    and `(tenant_id, min_items)` is unique.
    """
    # RESET, not insert-if-absent: a test that wrote its own tiers must not leak a $6 band into
    # the next test's "free" arithmetic on the non-resetting Postgres truth-pass path.
    for row in (await _core_db_session.execute(select(EcomShippingTier))).scalars().all():
        await _core_db_session.delete(row)
    await _core_db_session.flush()
    _core_db_session.add(
        EcomShippingTier(tenant_id="default", min_items=1, max_items=None, cents=0)
    )
    await _core_db_session.commit()
    return _core_db_session


@pytest.fixture
async def editor_client(
    _override_get_session_dep: None, db_session: AsyncSession
) -> httpx.AsyncClient:
    """An authenticated editor client — for the draft-preview half of AC-M2b.08.

    Depends on `_override_get_session_dep`, which is load-bearing (MOD-02):
    `make_role_client` only forges the cookie, it does NOT install the `get_session`
    override, and without it the route bodies hit the production engine where
    `create_all` never ran (the symptom is `no such table: user_sessions`, which
    looks like an auth bug and is not one). Same fixture the email module defines,
    for the same reason.

    The email is UNIQUE PER TEST. The in-memory SQLite path gets a fresh database
    every test, so a fixed address works there — but the Postgres truth-pass path
    (`TAILOR_TEST_DATABASE_URL`) did NOT reset between tests before BACKLOG-0260, and the
    second test to request this fixture hit a `users_email_key` unique violation. A fixed address is
    a fixture that only works on the weaker of the two backends, which is exactly the
    class of thing the truth-pass exists to catch.
    """
    return await make_role_client(
        db_session, role="editor", email=f"editor-{uuid.uuid4().hex[:8]}@test.example"
    )


# Shared by test_settle_once.py and test_hold_release_0369.py (one skip, not two copies of it).
@pytest.fixture
def postgres_only(_session_factory: async_sessionmaker[AsyncSession]) -> None:
    """Skip on SQLite, and say why: its single shared connection serialises the requests."""
    bind = _session_factory.kw.get("bind")
    if bind is None or bind.dialect.name != "postgresql":
        pytest.skip(
            "a race needs two connections; the SQLite test engine has one (StaticPool). "
            "Runs on Postgres via TAILOR_TEST_DATABASE_URL / tools/postgres-suite/check.sh."
        )
