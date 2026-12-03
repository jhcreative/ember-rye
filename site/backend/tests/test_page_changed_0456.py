"""BACKLOG-0456 — a stale editor tab must not save over newer content without a word.

On rockstarblends.com (2026-10-22) a Workbench tab loaded before a scripted write saved its
old `blocks` over eleven newer blocks, and the server said 200. A page PUT now carries the
`updated_at` it was based on (`base_updated_at`); when the stored row has moved since, the
answer is 409 PAGE_CHANGED with the current `updated_at`, and nothing is written (AC-1).
A PUT with no base is still accepted, with a server log line, so old scripts keep working.

"Another writer saved in between" is simulated by moving the stored `updated_at` forward
directly: the SQLite test database stamps `func.now()` at one-second resolution, so two real
PUTs inside one second can carry the same stamp and the test would be flaky for a reason
that has nothing to do with the guard. Postgres stamps microseconds.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

pytestmark = pytest.mark.asyncio

_LOGGER = "routers._pages.update"


def _body(title: str, *, base: str | None = None) -> dict[str, object]:
    body: dict[str, object] = {
        "title": title,
        "html": f"<p>{title}</p>",
        "js": "",
        "scss": "",
        "content_mode": "code",
    }
    if base is not None:
        body["base_updated_at"] = base
    return body


async def _stored(db_session: AsyncSession, slug: str) -> Page:
    db_session.expire_all()
    return (await db_session.execute(select(Page).where(Page.slug == slug))).scalar_one()


async def _another_writer_saved(db_session: AsyncSession, slug: str) -> None:
    """Someone else's save landed after this tab loaded: the row moved on."""
    later = datetime.now(UTC) + timedelta(minutes=5)
    await db_session.execute(
        update(Page).where(Page.slug == slug).values(title="Newer", updated_at=later)
    )
    await db_session.commit()


async def test_stale_base_is_409_page_changed_and_writes_nothing(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    async with admin_client as client:
        assert (
            await client.post("/api/pages", json={"slug": "about", "title": "About"})
        ).status_code == 201
        loaded = (await client.get("/api/pages/about?preview=1")).json()
        await _another_writer_saved(db_session, "about")
        current = (await client.get("/api/pages/about?preview=1")).json()["updated_at"]

        resp = await client.put("/api/pages/about", json=_body("Stale", base=loaded["updated_at"]))

    assert resp.status_code == 409
    error = resp.json()["error"]
    assert error["code"] == "PAGE_CHANGED"
    # The current version rides the envelope, so a client can say WHICH version it missed.
    assert error["details"]["current_updated_at"] == current
    row = await _stored(db_session, "about")
    assert row.title == "Newer"  # the newer write survives
    assert row.html != "<p>Stale</p>"


async def test_stale_base_on_a_child_page_is_409_too(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    """Both PUT routes funnel through `_apply_update`; the child route is guarded the same."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "services", "title": "Services"})
        await client.post(
            "/api/pages", json={"slug": "web", "title": "Web", "parent_slug": "services"}
        )
        loaded = (await client.get("/api/pages/services/web?preview=1")).json()
        await _another_writer_saved(db_session, "web")
        resp = await client.put(
            "/api/pages/services/web",
            json={**_body("Stale", base=loaded["updated_at"]), "parent_slug": "services"},
        )
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "PAGE_CHANGED"
    assert (await _stored(db_session, "web")).title == "Newer"


async def test_current_base_is_200_and_returns_the_new_version(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        loaded = (await client.get("/api/pages/about?preview=1")).json()
        resp = await client.put("/api/pages/about", json=_body("Mine", base=loaded["updated_at"]))
        after = (await client.get("/api/pages/about?preview=1")).json()
    assert resp.status_code == 200, resp.text
    assert resp.json()["title"] == "Mine"
    # The response carries the version the NEXT save is based on, byte-equal to what a GET says
    # (the Workbench compares these strings; a re-serialised stamp would refuse its next save).
    assert resp.json()["updated_at"] == after["updated_at"]
    row = await _stored(db_session, "about")
    assert row.title == "Mine"
    assert row.html == "<p>Mine</p>"


async def test_two_guarded_saves_in_a_row_both_land(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    """The editor's steady state: each save is based on the previous save's answer."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        loaded = (await client.get("/api/pages/about?preview=1")).json()
        first = await client.put("/api/pages/about", json=_body("One", base=loaded["updated_at"]))
        assert first.status_code == 200, first.text
        second = await client.put(
            "/api/pages/about", json=_body("Two", base=first.json()["updated_at"])
        )
    assert second.status_code == 200, second.text
    assert (await _stored(db_session, "about")).title == "Two"


async def test_reorder_leaves_unmoved_siblings_version_alone(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    """v1.1.3 cold review #3: a menu reorder used to UPDATE every page in the group, so every
    open editor on the group was refused "page changed" after any drag. Only a page whose
    position changes is written now. (A page that really moves is still stamped: see the
    comment in `reorder_pages` and the 0456 story.)"""
    async with admin_client as client:
        for slug in ("a", "b", "c"):
            await client.post("/api/pages", json={"slug": slug, "title": slug.upper()})
        # Stamps in the past, so any write is visible at SQLite's one-second resolution.
        old = datetime(2020, 1, 1, tzinfo=UTC)
        await db_session.execute(
            update(Page).where(Page.slug.in_(["a", "b", "c"])).values(updated_at=old)
        )
        await db_session.commit()
        order = [p["slug"] for p in (await client.get("/api/pages")).json() if not p["is_home"]]
        assert order == ["a", "b", "c"]
        resp = await client.put("/api/pages/order", json={"order": ["a", "c", "b"]})
    assert resp.status_code == 200, resp.text
    stamps = {s: _as_utc((await _stored(db_session, s)).updated_at) for s in ("a", "b", "c")}
    assert stamps["a"] == old  # unmoved: not written
    assert stamps["b"] > old and stamps["c"] > old  # moved: written


def _as_utc(moment: datetime) -> datetime:
    return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment


async def test_no_base_is_200_and_logs_an_unguarded_write(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    db_session: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Old scripts send no base: still accepted (last write wins), but the server says so."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        await _another_writer_saved(db_session, "about")
        with caplog.at_level(logging.INFO, logger=_LOGGER):
            resp = await client.put("/api/pages/about", json=_body("Script"))
    assert resp.status_code == 200
    assert (await _stored(db_session, "about")).title == "Script"
    lines = [r.getMessage() for r in caplog.records if r.name == _LOGGER]
    assert any("base_updated_at" in line and "about" in line for line in lines), lines


async def test_a_guarded_write_does_not_log_the_unguarded_line(
    admin_client: httpx.AsyncClient,
    seed_home: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        loaded = (await client.get("/api/pages/about?preview=1")).json()
        with caplog.at_level(logging.INFO, logger=_LOGGER):
            resp = await client.put(
                "/api/pages/about", json=_body("Mine", base=loaded["updated_at"])
            )
    assert resp.status_code == 200
    assert not [r for r in caplog.records if r.name == _LOGGER]


async def test_a_base_in_another_timezone_naming_the_same_instant_is_current(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The base is compared as an instant, not as a string: a client that re-serialises the
    timestamp with an offset is not told the page changed when it did not."""
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        raw = (await client.get("/api/pages/about?preview=1")).json()["updated_at"]
        instant = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if instant.tzinfo is None:
            instant = instant.replace(tzinfo=UTC)
        offset = instant.astimezone(timezone(timedelta(hours=-5))).isoformat()
        resp = await client.put("/api/pages/about", json=_body("Mine", base=offset))
    assert resp.status_code == 200, resp.text
