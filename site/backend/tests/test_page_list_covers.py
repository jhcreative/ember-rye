"""ADR-0105 — the Workbench page list shows each page's cover, through the ONE resolver.

`GET /api/pages?covers=true` fills `card_media_id` / `card_focal_*` on every row with
`resolve_card_image` (thumbnail → hero → first gallery the page renders → first image block),
so home and the pillars — which have no card of their own — fall back to their hero, then the
first image in the page. Without the flag the list is unchanged: the public nav and the sitemap
read this endpoint on every render and pay nothing for a picture they never draw.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, SiteSettings

HERO = "aaaaaaaa-0105-4574-91ba-38fcae0b1d5e"
THUMB = "bbbbbbbb-0105-4574-91ba-38fcae0b1d5e"
BLOCK = "cccccccc-0105-4574-91ba-38fcae0b1d5e"
GALLERY = "dddddddd-0105-4574-91ba-38fcae0b1d5e"


async def _seed(admin_client: httpx.AsyncClient, db_session: AsyncSession) -> None:
    db_session.add(
        SiteSettings(
            id=1, galleries=[{"name": "booth", "items": [{"media_id": GALLERY, "alt": "Booth"}]}]
        )
    )
    await db_session.commit()
    for body in (
        {"slug": "services", "title": "Services"},
        {"slug": "design", "title": "Design", "parent_slug": "services"},
        {"slug": "plain", "title": "Plain"},
    ):
        r = await admin_client.post("/api/pages", json=body)
        assert r.status_code == 201, r.text
    # Written directly: the test is about the list's projection, not the editor's save path.
    await db_session.execute(
        update(Page).where(Page.is_home.is_(True)).values(hero_media_id=HERO, hero_focal_x=0.25)
    )
    await db_session.execute(
        update(Page)
        .where(Page.slug == "services")
        .values(blocks=[{"type": "image", "media_id": BLOCK}])
    )
    await db_session.execute(
        update(Page)
        .where(Page.slug == "design")
        .values(thumbnail_media_id=THUMB, hero_media_id=HERO, html="{{gallery.booth}}")
    )
    await db_session.commit()


def _by_slug(rows: list[dict[str, object]]) -> dict[str, dict[str, object]]:
    return {str(r["slug"]): r for r in rows}


@pytest.mark.asyncio
async def test_covers_flag_resolves_every_row_through_the_card_chain(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    await _seed(admin_client, db_session)
    resp = await admin_client.get("/api/pages?covers=true")
    assert resp.status_code == 200, resp.text
    rows = _by_slug(resp.json())
    home = rows[seed_home.slug]
    # Home: no thumbnail → its hero, with the hero's focal point.
    assert home["card_media_id"] == HERO
    assert home["card_focal_x"] == 0.25
    # A pillar with no thumbnail or hero → the first image in the page.
    assert rows["services"]["card_media_id"] == BLOCK
    # A child's authored thumbnail outranks its hero and the gallery it renders.
    assert rows["design"]["card_media_id"] == THUMB
    # Nothing to show is null, never a placeholder id.
    assert rows["plain"]["card_media_id"] is None


@pytest.mark.asyncio
async def test_without_the_flag_the_list_carries_no_cover(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    await _seed(admin_client, db_session)
    resp = await admin_client.get("/api/pages")
    assert resp.status_code == 200, resp.text
    assert all(r["card_media_id"] is None for r in resp.json())


@pytest.mark.asyncio
async def test_a_top_level_share_image_stays_out_of_every_card_grid(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    """BACKLOG-0487 AC-5: a pillar, footer or private page's share image is that field too, so it
    must not reach a grid the page isn't in: its own children, or another pillar's."""
    for body in (
        {"slug": "services", "title": "Services"},
        {"slug": "design", "title": "Design", "parent_slug": "services"},
        {"slug": "work", "title": "Work"},
        {"slug": "made", "title": "Made", "parent_slug": "work"},
    ):
        r = await admin_client.post("/api/pages", json=body)
        assert r.status_code == 201, r.text
    await db_session.execute(
        update(Page).where(Page.slug == "services").values(thumbnail_media_id=THUMB)
    )
    await db_session.commit()

    for slug, child in (("services", "design"), ("work", "made")):
        pillar = (await admin_client.get(f"/api/pages/{slug}?preview=true")).json()
        assert [c["slug"] for c in pillar["children"]] == [child]
        assert pillar["children"][0]["card_media_id"] != THUMB
