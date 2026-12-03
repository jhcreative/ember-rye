"""Migration test for BIND-01 (migration 0043) — site-level feed/gallery bindings.

Same idiom as test_blocks_migration.py (0014): the SQLite test path uses
`Base.metadata.create_all`, not `alembic upgrade`, so the real Postgres DDL + the
UPDATE-based data copy-up are verified by STATIC TEXT INSPECTION of the migration
file — the cheap regression guard; the live-PG truth-pass runs the real thing. The
one piece of real LOGIC the migration carries — the dedup/auto-suffix collision
resolver — is a pure function and is imported + exercised directly rather than only
inspected as text, since it can be.

AC map:
  - AC-1 : adds site_settings.feeds / .galleries, jsonb NOT NULL DEFAULT '[]'.
  - AC-2 : does NOT touch pages.feeds / pages.galleries (no UPDATE/DELETE on pages).
  - AC-3 : reversible — downgrade drops both new columns, nothing else.
  - AC-4 : _deduped_name resolves a collision by auto-suffix (-2, -3, ...), never
           drops an entry, and is a no-op for an already-unique name.
"""

from __future__ import annotations

import importlib.util
import pathlib
from typing import Any

_MIGRATION_PATH = (
    pathlib.Path(__file__).parent.parent
    / "migrations"
    / "versions"
    / "20260817_0043_bind01_site_bindings.py"
)


def _src() -> str:
    return _MIGRATION_PATH.read_text(encoding="utf-8")


def _load_migration_module() -> Any:
    # Migration filenames start with a digit (not a valid Python identifier), so a
    # plain `import` can't reach it — load by path, the standard way to reach a
    # module Python's own import machinery can't name. Returns `Any`, honestly: a
    # dynamically loaded module has no static type to give it.
    spec = importlib.util.spec_from_file_location("_bind01_migration", _MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---- AC-1 / AC-2 / AC-3 — static migration guards --------------------------


def test_migration_adds_feeds_and_galleries_jsonb_AC1() -> None:
    src = _src()
    assert '"feeds"' in src
    assert '"galleries"' in src
    assert "'[]'::jsonb" in src
    assert src.count("nullable=False") >= 2


def test_migration_never_touches_pages_table_AC2() -> None:
    # The whole point of leaving pages.feeds/pages.galleries alone (see the module
    # docstring): no UPDATE, no DELETE, no op.execute against the pages table at all.
    src = _src()
    assert "UPDATE pages" not in src
    assert "DELETE FROM pages" not in src
    assert 'op.execute("UPDATE pages' not in src


def test_migration_is_reversible_AC3() -> None:
    src = _src()
    assert "def downgrade() -> None:" in src
    assert 'op.drop_column("site_settings", "feeds")' in src
    assert 'op.drop_column("site_settings", "galleries")' in src
    # And downgrade adds/removes nothing else — no other op. call in that function's body.
    downgrade_body = src.split("def downgrade() -> None:")[1]
    assert downgrade_body.count("op.") == 2


def test_migration_single_head_chains_to_prior() -> None:
    assert 'down_revision = "20260812_0042"' in _src()
    assert 'revision = "20260817_0043"' in _src()


# ---- AC-4 — the dedup/collision resolver, exercised directly ----------------


def test_deduped_name_is_noop_when_unique_AC4() -> None:
    mod = _load_migration_module()
    seen: set[str] = set()
    assert mod._deduped_name("reviews", seen) == "reviews"
    assert seen == {"reviews"}


def test_deduped_name_auto_suffixes_on_collision_AC4() -> None:
    mod = _load_migration_module()
    seen: set[str] = set()
    first = mod._deduped_name("reviews", seen)
    second = mod._deduped_name("reviews", seen)
    third = mod._deduped_name("reviews", seen)
    assert first == "reviews"
    assert second == "reviews-2"
    assert third == "reviews-3"
    # Never drops an entry — three distinct names survive a triple collision.
    assert seen == {"reviews", "reviews-2", "reviews-3"}


def test_deduped_name_skips_an_already_taken_suffix_AC4() -> None:
    # A pre-existing page-level binding literally named "reviews-2" must not collide
    # with the auto-generated suffix for a second "reviews" — the resolver keeps
    # incrementing past any name already in `seen`, generated or not.
    mod = _load_migration_module()
    seen = {"reviews", "reviews-2"}
    assert mod._deduped_name("reviews", seen) == "reviews-3"
