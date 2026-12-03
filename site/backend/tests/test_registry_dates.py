"""BACKLOG-0301 — the Feeds and Galleries registries carry a server-stamped `created_at`.

The server stamps a row the first time it sees its name and keeps that date on every later
save; a client's value is ignored. Rows from before this have no date and are NOT backfilled by
a migration (the 0291 lesson: deploy's migrate → import order undoes one); the next save of the
registry stamps them. Export → import carries every date unchanged. See core/registry_dates.py.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import
from core.registry_dates import stamp_created_at
from models import Page, SiteSettings
from schemas.feeds import validate_feed_binding
from schemas.galleries import GalleryBinding

pytestmark = pytest.mark.usefixtures("seed_home")

_FEED = {"name": "news", "kind": "rss", "url": "https://feeds.example.com/x", "count": 5}
_GALLERY = {"name": "event-recap", "layout": "slide", "lightbox": True, "items": []}
_FORGED = "1999-01-01T00:00:00Z"


def _dates(rows: list[dict[str, Any]]) -> dict[str, Any]:
    return {r["name"]: r.get("created_at") for r in rows}


async def _put(client: httpx.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
    resp = await client.put("/api/site-settings", json=body)
    assert resp.status_code == 200, resp.text
    return cast(dict[str, Any], resp.json())


@pytest.mark.asyncio
@pytest.mark.parametrize(("field", "row"), [("feeds", _FEED), ("galleries", _GALLERY)])
async def test_a_new_row_is_stamped_by_the_server(
    admin_client: httpx.AsyncClient, field: str, row: dict[str, Any]
) -> None:
    before = datetime.now(UTC)
    async with admin_client as client:
        body = await _put(client, {field: [row]})
        got = (await client.get("/api/site-settings")).json()
    stamped = body[field][0]["created_at"]
    assert stamped is not None
    assert before <= datetime.fromisoformat(stamped) <= datetime.now(UTC)
    assert got[field][0]["created_at"] == stamped  # the public read carries it too


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "row", "edit"),
    [("feeds", _FEED, {"count": 9}), ("galleries", _GALLERY, {"title": "Recap"})],
)
async def test_a_later_save_keeps_the_date(
    admin_client: httpx.AsyncClient, field: str, row: dict[str, Any], edit: dict[str, Any]
) -> None:
    """The row is edited, another row is added in front of it, and its date doesn't move."""
    async with admin_client as client:
        first = (await _put(client, {field: [row]}))[field][0]["created_at"]
        other = {**row, "name": "second"}
        if field == "feeds":
            other["url"] = "https://feeds.example.com/2"
        body = await _put(client, {field: [other, {**row, **edit}]})
    dates = _dates(body[field])
    assert dates[row["name"]] == first
    assert dates["second"] is not None and dates["second"] >= first
    # Storage order is the client's, untouched: other readers own it.
    assert [r["name"] for r in body[field]] == ["second", row["name"]]


@pytest.mark.asyncio
@pytest.mark.parametrize(("field", "row"), [("feeds", _FEED), ("galleries", _GALLERY)])
async def test_a_client_supplied_date_is_ignored(
    admin_client: httpx.AsyncClient, field: str, row: dict[str, Any]
) -> None:
    """On a new row AND on a known one: a client can't backdate, promote or erase a row."""
    async with admin_client as client:
        created = (await _put(client, {field: [{**row, "created_at": _FORGED}]}))[field][0]
        assert created["created_at"] != _FORGED
        again = (await _put(client, {field: [{**row, "created_at": _FORGED}]}))[field][0]
        assert again["created_at"] == created["created_at"]
        cleared = (await _put(client, {field: [{**row, "created_at": None}]}))[field][0]
        assert cleared["created_at"] == created["created_at"]


@pytest.mark.asyncio
async def test_undated_rows_have_no_date_until_the_next_save_stamps_them(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """AC-2: a row stored before 0301 reads with no `created_at` (absent, not null), and keeps
    its array position. The registry's next save dates it; a dated row keeps its own date."""
    dated = "2026-09-01T12:00:00Z"
    db_session.add(
        SiteSettings(
            id=1,
            galleries=[
                {**_GALLERY, "name": "old-a"},
                {**_GALLERY, "name": "old-b"},
                {**_GALLERY, "name": "dated", "created_at": dated},
            ],
        )
    )
    await db_session.commit()

    async with admin_client as client:
        read = (await client.get("/api/site-settings")).json()["galleries"]
        assert [g["name"] for g in read] == ["old-a", "old-b", "dated"]
        assert "created_at" not in read[0] and "created_at" not in read[1]
        assert read[2]["created_at"] == dated

        saved = (await _put(client, {"galleries": read}))["galleries"]
    dates = _dates(saved)
    assert dates["dated"] == dated
    assert dates["old-a"] is not None and dates["old-a"] == dates["old-b"]
    assert [g["name"] for g in saved] == ["old-a", "old-b", "dated"]


@pytest.mark.asyncio
async def test_other_writers_keep_the_date_and_add_no_null_key() -> None:
    """`core/reviews.py` and the page reads re-validate stored rows and dump them back. The
    date must survive that, and an undated row must not grow a `"created_at": null` key."""
    stamped = {**_FEED, "kind": "rss", "created_at": "2026-10-01T09:30:00.123456Z"}
    dumped = validate_feed_binding(stamped).model_dump(mode="json")
    assert dumped["created_at"] == stamped["created_at"]
    assert "created_at" not in validate_feed_binding(_FEED).model_dump(mode="json")
    assert "created_at" not in GalleryBinding.model_validate(_GALLERY).model_dump(mode="json")


def test_stamping_keeps_the_stored_string_byte_for_byte() -> None:
    stored = [{"name": "a", "created_at": "2026-01-01T00:00:00+00:00"}, {"name": "b"}]
    now = datetime(2026, 10, 1, 12, 0, tzinfo=UTC)
    out = stamp_created_at(
        [{"name": "b", "created_at": _FORGED}, {"name": "a"}, {"name": "c"}], stored, now=now
    )
    assert out == [
        {"name": "b", "created_at": "2026-10-01T12:00:00Z"},
        {"name": "a", "created_at": "2026-01-01T00:00:00+00:00"},
        {"name": "c", "created_at": "2026-10-01T12:00:00Z"},
    ]


@pytest.mark.asyncio
async def test_a_page_binding_never_stores_a_date(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """The legacy per-page bindings share the schema but have no registry to date them."""
    async with admin_client as client:
        r = await client.post(
            "/api/pages",
            json={
                "slug": "about",
                "title": "About",
                "galleries": [{**_GALLERY, "created_at": _FORGED}],
            },
        )
        assert r.status_code == 201, r.text
    page = (await db_session.execute(select(Page).where(Page.slug == "about"))).scalar_one()
    assert "created_at" not in cast(list[dict[str, Any]], page.galleries)[0]


@pytest.mark.asyncio
async def test_created_at_survives_an_export_import_round_trip(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """AC-3: both registries' dates (and an undated row's absence) come back unchanged."""
    feeds = [
        {**_FEED, "created_at": "2026-10-01T09:30:00.123456Z"},
        {**_FEED, "name": "legacy", "url": "https://feeds.example.com/l"},
    ]
    galleries = [{**_GALLERY, "created_at": "2026-09-30T23:59:59+00:00"}]
    db_session.add(SiteSettings(id=1, site_title="Src", feeds=feeds, galleries=galleries))
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "src", caller_role=CLI_OPERATOR)
    await db_session.execute(delete(SiteSettings))
    db_session.add(SiteSettings(id=1, site_title="Placeholder"))
    await db_session.commit()

    await apply_import(db_session, export, tmp_path / "src", replace=True)
    await db_session.commit()

    row = (await db_session.execute(select(SiteSettings))).scalars().first()
    assert row is not None
    assert row.feeds == feeds
    assert row.galleries == galleries
