"""BACKLOG-0247 — `GET /api/feeds/tags` costs the same whatever the number of tags, and one
external caller cannot queue the connection pool with it.

Measured before the fix (0247): 200 tags and 30 concurrent external calls kept every cold
AEO-artifact build at 503, because each call asked every module's record provider once PER
TAG, loading full rows to count them. These tests pin the two halves of the fix at the route:
a module that registers a counter is asked once, never per tag, and the route's external
callers are limited while the SSR server's own (internal, no X-Forwarded-For) calls are not.
The shipped counters' agreement with their providers is tested in each module's own suite.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest

from core.integrations import tag_syndication as ts
from core.integrations.base import MAX_ITEMS_PER_FEED, FeedError
from models import Tag


@pytest.fixture
def restore_registries() -> Iterator[None]:
    providers = ts.snapshot_tag_syndication_providers()
    counters = ts.snapshot_tag_count_providers()
    yield
    ts.set_tag_syndication_providers_for_test(providers)
    ts.set_tag_count_providers_for_test(counters)


async def _seed_tags(db_session, n: int) -> list[str]:
    slugs = [f"t{i:03d}" for i in range(n)]
    for s in slugs:
        db_session.add(Tag(slug=s, name=s))
    await db_session.commit()
    return slugs


async def test_a_counter_answers_for_every_tag_and_the_provider_is_never_asked(
    anon_client, db_session, restore_registries
) -> None:
    slugs = await _seed_tags(db_session, 40)
    provider_calls: list[str] = []
    counter_calls = 0

    async def provider(slug: str, limit: int) -> list[dict[str, object]]:
        provider_calls.append(slug)
        return []

    async def counter() -> dict[str, int]:
        nonlocal counter_calls
        counter_calls += 1
        return {slugs[0]: 3, slugs[1]: MAX_ITEMS_PER_FEED + 25}

    ts.set_tag_syndication_providers_for_test({"blog": provider})
    ts.set_tag_count_providers_for_test({"blog": counter})
    async with anon_client as c:
        r = await c.get("/api/feeds/tags")
    assert r.status_code == 200
    counts = {row["slug"]: row["item_count"] for row in r.json()}
    assert counter_calls == 1
    assert provider_calls == []  # not once per tag: not at all
    assert counts[slugs[0]] == 3
    assert counts[slugs[1]] == MAX_ITEMS_PER_FEED  # the per-tag feed's own cap
    assert counts[slugs[2]] == 0
    assert len(counts) == 40


async def test_counted_and_uncounted_modules_add_up(
    anon_client, db_session, restore_registries
) -> None:
    slugs = await _seed_tags(db_session, 3)

    async def counted_provider(slug: str, limit: int) -> list[dict[str, object]]:
        raise AssertionError("a module with a counter is never asked per tag")

    async def counter() -> dict[str, int]:
        return {slugs[0]: 2}

    async def legacy(slug: str, limit: int) -> list[dict[str, object]]:
        return [{"title": "x"}] if slug in (slugs[0], slugs[1]) else []

    ts.set_tag_syndication_providers_for_test({"blog": counted_provider, "legacy": legacy})
    ts.set_tag_count_providers_for_test({"blog": counter})
    async with anon_client as c:
        counts = {row["slug"]: row["item_count"] for row in (await c.get("/api/feeds/tags")).json()}
    assert counts == {slugs[0]: 3, slugs[1]: 1, slugs[2]: 0}


async def test_a_raising_counter_is_contained(anon_client, db_session, restore_registries) -> None:
    slugs = await _seed_tags(db_session, 2)

    async def provider(slug: str, limit: int) -> list[dict[str, object]]:
        return []

    async def boom() -> dict[str, int]:
        raise FeedError("kaboom")

    async def ok_counter() -> dict[str, int]:
        return {slugs[1]: 4}

    ts.set_tag_syndication_providers_for_test({"bad": provider, "good": provider})
    ts.set_tag_count_providers_for_test({"bad": boom, "good": ok_counter})
    async with anon_client as c:
        r = await c.get("/api/feeds/tags")
    assert r.status_code == 200
    assert {row["slug"]: row["item_count"] for row in r.json()} == {slugs[0]: 0, slugs[1]: 4}


async def test_external_callers_are_limited_and_the_ssr_server_is_not(
    anon_client, db_session, restore_registries
) -> None:
    await _seed_tags(db_session, 1)
    ts.set_tag_syndication_providers_for_test({})
    ts.set_tag_count_providers_for_test({})
    async with anon_client as c:
        internal = [(await c.get("/api/feeds/tags")).status_code for _ in range(15)]
        external = [
            (await c.get("/api/feeds/tags", headers={"X-Forwarded-For": "203.0.113.9"})).status_code
            for _ in range(11)
        ]
    assert internal == [200] * 15  # the AEO build's own calls carry no X-Forwarded-For
    assert external[:10] == [200] * 10
    assert external[10] == 429


async def test_rotating_ipv6_addresses_in_one_slash64_share_one_budget(
    anon_client, db_session, restore_registries
) -> None:
    """v0.9.96 cold review P3: the limiter keyed on the full address, so an IPv6 client with a
    /64 (the normal home allocation) got 10/min per address, i.e. unbounded. It now keys on
    `visitor_key` (the /64), exactly as the payment limiters do."""
    await _seed_tags(db_session, 1)
    ts.set_tag_syndication_providers_for_test({})
    ts.set_tag_count_providers_for_test({})
    async with anon_client as c:
        codes = [
            (
                await c.get(
                    "/api/feeds/tags", headers={"X-Forwarded-For": f"2001:db8:1:2::{i + 1:x}"}
                )
            ).status_code
            for i in range(11)
        ]
    assert codes[:10] == [200] * 10
    assert codes[10] == 429
