"""Fixtures for the Blog module tests (BLOG-01).

RUN CONTEXT: these tests execute in a VENDORED instance (a `--module blog` scaffold), NOT
in the Tailor repo — there, `modules.blog.backend` is importable, the scaffold-generated
`main.py` imports the blog router (registering the /blog seed pillar), and the core
fixtures (`db_session`, `seed_home`, the engine/session overrides) live in the instance's
top-level `tests/conftest.py`. A `no-table` module ships no models and no migration, so —
unlike Providers' conftest — there is nothing to seed here beyond core.

Fixture visibility (MOD-02): pytest only auto-applies conftest fixtures from the rootdir
DOWN to a test file's directory. The core `tests/conftest.py` is a SIBLING of `modules/`,
not an ancestor of these tests, so its fixtures are out of scope unless re-imported. We
re-import the whole dependency chain into THIS conftest's namespace (including the
underscore-prefixed engine/session/override fixtures the public ones depend on).
`# noqa: F401` — imported for their fixture side effect, not referenced by name here.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest

from core.seed_pillars import (
    set_seed_pillars_for_test,
    snapshot_seed_pillars,
)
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


@pytest.fixture(autouse=True)
def _isolate_seed_registry() -> Iterator[None]:
    """PQ-7 clean state around the module-global seed-pillar registry. The blog registration
    is a boot import side-effect (main → router → seed), so by the time a test runs the
    'blog' pillar is already registered; snapshot/restore keeps each test's view explicit and
    prevents a test that mutates the registry from bleeding into the next."""
    saved = snapshot_seed_pillars()
    try:
        yield
    finally:
        set_seed_pillars_for_test(saved)
