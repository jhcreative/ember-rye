"""Tag syndication route (ADR-0034) — GET /api/feeds/tag/{slug}.

The core-generic outbound feed aggregates every registered tag-syndication provider for a
core tag, newest-first. A real module registers its provider at boot; here stub providers
(via the test seam) prove the ROUTE's contract: unknown tag → 404, existing-but-empty →
honest-empty, cross-provider aggregation newest-first, and single-provider-failure
containment. The providers module's own query is tested in its module suite.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.integrations import tag_syndication as ts
from core.integrations.base import FeedError
from models import Tag


@pytest.fixture
def restore_providers() -> Iterator[None]:
    """Snapshot the live provider map and restore it after — so a stub override never
    leaks into another test (and a vendored instance's boot registration is preserved)."""
    saved = ts.snapshot_tag_syndication_providers()
    yield
    ts.set_tag_syndication_providers_for_test(saved)


async def _seed_tag(db_session, slug: str = "plumbing") -> None:
    db_session.add(Tag(slug=slug, name=slug.title()))
    await db_session.commit()


def _provider(records: list[dict[str, object]]):
    async def provider(_slug: str, limit: int) -> list[dict[str, object]]:
        return records[:limit]

    return provider


async def test_unknown_core_tag_is_404(anon_client, restore_providers) -> None:
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/no-such-tag")
    assert r.status_code == 404


async def test_existing_tag_with_no_providers_is_empty_not_404(
    anon_client, db_session, restore_providers
) -> None:
    await _seed_tag(db_session)
    ts.set_tag_syndication_providers_for_test({})  # nothing registered
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/plumbing")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "empty"
    assert body["items"] == []


async def test_aggregates_across_modules_newest_first(
    anon_client, db_session, restore_providers
) -> None:
    await _seed_tag(db_session)
    ts.set_tag_syndication_providers_for_test(
        {
            "a": _provider([{"title": "Older A", "published_at": "2026-01-01T00:00:00+00:00"}]),
            "b": _provider([{"title": "Newer B", "published_at": "2026-06-01T00:00:00+00:00"}]),
        }
    )
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/plumbing")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert [i["title"] for i in body["items"]] == ["Newer B", "Older A"]  # merged newest-first


async def test_one_provider_raising_is_contained(
    anon_client, db_session, restore_providers
) -> None:
    """A single module's provider raising FeedError drops ITS items — the others still
    render. One flaky module never sinks the whole public feed (honest, PQ-5)."""
    await _seed_tag(db_session)

    async def boom(_slug: str, _limit: int) -> list[dict[str, object]]:
        raise FeedError("kaboom")

    ts.set_tag_syndication_providers_for_test(
        {"ok": _provider([{"title": "Survivor"}]), "bad": boom}
    )
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/plumbing")
    assert r.status_code == 200
    assert [i["title"] for i in r.json()["items"]] == ["Survivor"]


# ── BACKLOG-0236 — the pool: one read for every tag, and no request holds two connections ──


def _holding_probe(seen: list[AsyncSession], held: list[bool]):
    async def provider(_slug: str, _limit: int) -> list[dict[str, object]]:
        held.append(any(s.in_transaction() for s in seen))
        return [{"title": "x"}]

    return provider


async def test_tag_feed_releases_its_connection_before_the_providers_run(
    anon_client, db_session, restore_providers, recorded_sessions
) -> None:
    """AC-4: a provider opens its own session; the request must not still hold one."""
    await _seed_tag(db_session)
    held: list[bool] = []
    ts.set_tag_syndication_providers_for_test({"probe": _holding_probe(recorded_sessions, held)})
    async with anon_client as c:
        r = await c.get("/api/feeds/tag/plumbing")
    assert r.status_code == 200
    assert held == [False]


async def test_tag_summary_counts_every_tag_in_one_request(
    anon_client, db_session, restore_providers
) -> None:
    """AC-2: one read answers "which tag feeds have items" for every tag, by name, with the
    same number the per-tag feed would serve (capped), 0 for an empty one, and a raising
    provider contained exactly as the per-tag route contains it."""
    for slug in ("podcast", "rockstar-woman", "news"):
        await _seed_tag(db_session, slug)

    async def by_tag(slug: str, limit: int) -> list[dict[str, object]]:
        feeds: dict[str, list[dict[str, object]]] = {
            "podcast": [{"title": "e1"}, {"title": "e2"}],
            "news": [{"title": "n"}] * 500,
        }
        return feeds.get(slug, [])[:limit]

    async def boom(_slug: str, _limit: int) -> list[dict[str, object]]:
        raise FeedError("kaboom")

    ts.set_tag_syndication_providers_for_test({"a": by_tag, "bad": boom})
    async with anon_client as c:
        r = await c.get("/api/feeds/tags")
        one = await c.get("/api/feeds/tag/news")
    assert r.status_code == 200
    assert r.json() == [
        {"slug": "news", "name": "News", "item_count": len(one.json()["items"])},
        {"slug": "podcast", "name": "Podcast", "item_count": 2},
        {"slug": "rockstar-woman", "name": "Rockstar-Woman", "item_count": 0},
    ]


async def test_tag_summary_holds_no_connection_while_providers_run(
    anon_client, db_session, restore_providers, recorded_sessions
) -> None:
    """AC-4 for the summary: however many tags, the providers never run under a held
    request connection."""
    for i in range(5):
        await _seed_tag(db_session, f"t{i}")
    held: list[bool] = []
    ts.set_tag_syndication_providers_for_test({"probe": _holding_probe(recorded_sessions, held)})
    async with anon_client as c:
        r = await c.get("/api/feeds/tags")
    assert r.status_code == 200
    assert held == [False] * 5
