"""BACKLOG-0535, follow-up (Cesar's review, 2026-12-02): the host rule runs on WRITE only.

A binding stored before the rule (or by any path that skipped it) must not break a read. The
editor's site-settings read is 200 and names the refused feed in `feed_problems`, the feed's
data read is an honest per-feed error (the fetch guard refuses the host), and the editor can
still save a set without it. A new binding with such a host is still refused at the write.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import SiteSettings

pytestmark = pytest.mark.usefixtures("seed_home")

_REFUSED = "https://bücher.example/feed"
_GOOD = "https://feeds.example.test/feed"


def _rss(name: str, url: str) -> dict[str, Any]:
    return {"name": name, "kind": "rss", "url": url, "count": 5}


async def _store(db: AsyncSession, feeds: list[dict[str, Any]]) -> None:
    row = (await db.execute(select(SiteSettings).where(SiteSettings.id == 1))).scalar_one_or_none()
    if row is None:
        db.add(SiteSettings(id=1, feeds=feeds))
    else:
        row.feeds = feeds
    await db.commit()


async def test_a_stored_refused_host_reads_back_as_a_named_problem(
    admin_client, db_session: AsyncSession
) -> None:
    await _store(db_session, [_rss("press", _REFUSED), _rss("news", _GOOD)])
    async with admin_client as c:
        r = await c.get("/api/site-settings")
        assert r.status_code == 200
        body = r.json()
        assert [f["name"] for f in body["feeds"]] == ["press", "news"]
        assert [p["name"] for p in body["feed_problems"]] == ["press"]
        assert "internationalised" in body["feed_problems"][0]["reason"]

        data = await c.get("/api/feeds/data", params={"name": "press"})
        assert data.status_code == 200 and data.json()["status"] == "error"

        # The editor deletes it: the full set without the refused binding saves.
        put = await c.put("/api/site-settings", json={"feeds": [_rss("news", _GOOD)]})
        assert put.status_code == 200
        assert [f["name"] for f in put.json()["feeds"]] == ["news"]
        assert put.json()["feed_problems"] == []


async def test_a_new_refused_host_is_refused_at_the_write(admin_client) -> None:
    async with admin_client as c:
        put = await c.put("/api/site-settings", json={"feeds": [_rss("press", _REFUSED)]})
    assert put.status_code == 422
    assert "internationalised" in put.text
