"""Tests for core/listing.py — the reusable list pagination/sort/filter layer.

Exercised directly against the ORM (no HTTP) so the load-bearing properties —
the sort whitelist (injection defense), bound-parameter search, and an accurate
filtered count — are pinned independently of any endpoint that happens to wire
them. SQLite test path, same as the rest of the suite (conftest).
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlalchemy import Select, SQLColumnExpression, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.listing import ListQuery, apply_search, apply_sort_page, total_count
from models import Tag

# A representative endpoint whitelist: the public keys a client may sort by, mapped
# to real columns. Note "name"/"slug" are aliases — a client never names a raw
# column, and anything outside this map is rejected.
SORTABLE: dict[str, SQLColumnExpression[Any]] = {
    "name": Tag.name,
    "slug": Tag.slug,
    "created_at": Tag.created_at,
}
SEARCHABLE: list[SQLColumnExpression[Any]] = [Tag.name, Tag.slug]


def _q(
    *, limit: int = 50, offset: int = 0, sort: str | None = None, q: str | None = None
) -> ListQuery:
    return ListQuery(limit=limit, offset=offset, sort=sort, q=q)


async def _names(session: AsyncSession, stmt: Select[Tag]) -> list[str]:
    return [t.name for t in (await session.execute(stmt)).scalars().all()]


@pytest.fixture
async def seeded(db_session: AsyncSession) -> AsyncSession:
    for slug, name in [
        ("web-design", "Web Design"),
        ("seo", "SEO"),
        ("branding", "Branding"),
        ("copywriting", "Copywriting"),
    ]:
        db_session.add(Tag(id=uuid.uuid4(), slug=slug, name=name))
    await db_session.commit()
    return db_session


class TestSearch:
    async def test_case_insensitive_substring(self, seeded: AsyncSession) -> None:
        stmt = apply_search(select(Tag), _q(q="ING"), searchable=SEARCHABLE)
        assert sorted(await _names(seeded, stmt)) == ["Branding", "Copywriting"]

    async def test_matches_slug_as_well_as_name(self, seeded: AsyncSession) -> None:
        # "web-design" is only a substring of the SLUG, not the name "Web Design".
        stmt = apply_search(select(Tag), _q(q="web-design"), searchable=SEARCHABLE)
        assert await _names(seeded, stmt) == ["Web Design"]

    async def test_blank_query_is_a_noop(self, seeded: AsyncSession) -> None:
        stmt = apply_search(select(Tag), _q(q="   "), searchable=SEARCHABLE)
        assert len(await _names(seeded, stmt)) == 4

    async def test_injection_probe_stays_inert(self, seeded: AsyncSession) -> None:
        # The needle is a bound parameter: a SQL-ish payload matches nothing rather
        # than executing — it is treated as a literal substring to look for.
        stmt = apply_search(select(Tag), _q(q="' OR 1=1 --"), searchable=SEARCHABLE)
        assert await _names(seeded, stmt) == []


class TestSortPage:
    async def test_ascending_whitelisted_key(self, seeded: AsyncSession) -> None:
        stmt = apply_sort_page(
            select(Tag), _q(sort="name:asc"), sortable=SORTABLE, default_order=Tag.name
        )
        assert await _names(seeded, stmt) == ["Branding", "Copywriting", "SEO", "Web Design"]

    async def test_descending(self, seeded: AsyncSession) -> None:
        stmt = apply_sort_page(
            select(Tag), _q(sort="name:desc"), sortable=SORTABLE, default_order=Tag.name
        )
        assert await _names(seeded, stmt) == ["Web Design", "SEO", "Copywriting", "Branding"]

    async def test_unknown_sort_key_rejected_422(self, seeded: AsyncSession) -> None:
        # The whole point: a key outside the whitelist never reaches order_by.
        with pytest.raises(AppError) as exc:
            apply_sort_page(
                select(Tag), _q(sort="color:asc"), sortable=SORTABLE, default_order=Tag.name
            )
        assert exc.value.status == 422
        assert exc.value.code == "VALIDATION_ERROR"

    async def test_limit_and_offset_window(self, seeded: AsyncSession) -> None:
        stmt = apply_sort_page(
            select(Tag),
            _q(limit=2, offset=1, sort="name:asc"),
            sortable=SORTABLE,
            default_order=Tag.name,
        )
        assert await _names(seeded, stmt) == ["Copywriting", "SEO"]

    async def test_default_order_when_no_sort(self, seeded: AsyncSession) -> None:
        stmt = apply_sort_page(select(Tag), _q(), sortable=SORTABLE, default_order=Tag.name)
        assert await _names(seeded, stmt) == ["Branding", "Copywriting", "SEO", "Web Design"]


class TestTotalCount:
    async def test_reflects_filter_before_window(self, seeded: AsyncSession) -> None:
        base = apply_search(select(Tag), _q(q="ing"), searchable=SEARCHABLE)
        assert await total_count(seeded, base) == 2

    async def test_counts_full_set_when_unfiltered(self, seeded: AsyncSession) -> None:
        assert await total_count(seeded, select(Tag)) == 4
