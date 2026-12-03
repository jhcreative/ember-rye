"""BACKLOG-0106 — through the API: a pillar child whose only image is a SITE gallery gets
its card cover, on the pillar's `children[]` and on its own read.

Before the fix both reads returned `card_media_id: null` (the resolver only looked at the
stale `pages.galleries` column, which BIND-01 stopped writing) — the red this pins.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings

MEDIA = "dddddddd-0106-4574-91ba-38fcae0b1d5e"


@pytest.mark.asyncio
async def test_child_card_cover_comes_from_a_site_gallery(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    db_session.add(
        SiteSettings(
            id=1, galleries=[{"name": "booth", "items": [{"media_id": MEDIA, "alt": "Booth"}]}]
        )
    )
    await db_session.commit()

    r = await admin_client.post("/api/pages", json={"slug": "albums", "title": "Albums"})
    assert r.status_code == 201, r.text
    r = await admin_client.post(
        "/api/pages",
        json={
            "slug": "summer",
            "title": "Summer",
            "parent_slug": "albums",
        },
    )
    assert r.status_code == 201, r.text
    # The create payload carries no blocks; the Content tab's save writes them. Written
    # directly here so the test is about the resolver, not the editor's save path.
    await db_session.execute(
        update(Page)
        .where(Page.slug == "summer")
        .values(blocks=[{"type": "image", "gallery_name": "booth"}])
    )
    await db_session.commit()

    resp = await admin_client.get("/api/pages/albums?preview=true")
    assert resp.status_code == 200, resp.text
    pillar = resp.json()
    child = next(c for c in pillar["children"] if c["slug"] == "summer")
    assert child["card_media_id"] == MEDIA

    own = (await admin_client.get("/api/pages/albums/summer?preview=true")).json()
    assert own["card_media_id"] == MEDIA
