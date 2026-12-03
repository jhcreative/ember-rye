"""Migration test for 0052: remove 0028's invented reviews (BACKLOG-0011 #1, Jony's S1).

Same idiom as test_bind01_migration.py: the SQLite test path never runs alembic, so the
rule, which is a pure function, is imported and exercised directly, and the DDL-free
UPDATE path is guarded by static inspection. The live-PG run is the instance truth-pass.
"""

from __future__ import annotations

import importlib.util
import pathlib
from typing import Any

_MIGRATION_PATH = (
    pathlib.Path(__file__).parent.parent
    / "migrations"
    / "versions"
    / "20260923_0052_remove_seeded_fake_reviews.py"
)
_SEED_PATH = _MIGRATION_PATH.parent / "20260712_0028_seed_home_reviews.py"


def _load(path: pathlib.Path, name: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _seeded_binding() -> dict[str, Any]:
    # The binding exactly as 0028 wrote it, plus the per-instance ids 0050 minted.
    import json

    seed = _load(_SEED_PATH, "_seed_0028")
    binding: dict[str, Any] = json.loads(seed._HOME_FEEDS)[0]
    for i, r in enumerate(binding["records"]):
        r["id"] = f"id-{i}"
    return binding


def test_the_seeded_binding_goes_entirely_when_no_page_places_it() -> None:
    m = _load(_MIGRATION_PATH, "_m0052")
    out, removed = m.strip_seeded_reviews([_seeded_binding()], set())
    assert removed == 3
    assert out == []


def test_a_placed_binding_is_kept_empty_so_the_page_renders_an_honest_empty() -> None:
    m = _load(_MIGRATION_PATH, "_m0052")
    out, removed = m.strip_seeded_reviews([_seeded_binding()], {"reviews"})
    assert removed == 3
    assert out[0]["name"] == "reviews"
    assert out[0]["records"] == []


def test_a_real_review_a_client_added_survives_and_keeps_its_binding() -> None:
    m = _load(_MIGRATION_PATH, "_m0052")
    binding = _seeded_binding()
    real = {"author_name": "Priya N.", "rating": 5, "text": "Real words.", "id": "x"}
    binding["records"].append(real)
    out, removed = m.strip_seeded_reviews([binding], set())
    assert removed == 3
    assert out == [{**binding, "records": [real]}]


def test_an_edited_seed_record_is_the_clients_now_and_is_not_touched() -> None:
    m = _load(_MIGRATION_PATH, "_m0052")
    binding = _seeded_binding()
    binding["records"][0]["text"] = "Rewritten by the client."
    out, removed = m.strip_seeded_reviews([binding], set())
    assert removed == 2
    assert [r["author_name"] for r in out[0]["records"]] == ["Ada Whitfield"]


def test_other_feeds_pass_through_unchanged() -> None:
    m = _load(_MIGRATION_PATH, "_m0052")
    other = {
        "name": "reviews-rockstar-man",
        "title": "What clients say",
        "records": [
            {"author_name": "Heather", "rating": 5, "text": "Loved it.", "id": "a"},
        ],
    }
    news = {"name": "news", "kind": "rss", "url": "https://example.com/feed"}
    out, removed = m.strip_seeded_reviews([other, news], set())
    assert removed == 0
    assert out == [other, news]


def test_the_migration_is_one_way_and_chains_to_0051() -> None:
    src = _MIGRATION_PATH.read_text(encoding="utf-8")
    assert 'down_revision = "20260921_0051"' in src
    body = src.split("def downgrade() -> None:")[1]
    assert "op." not in body  # never re-inserts invented reviews
