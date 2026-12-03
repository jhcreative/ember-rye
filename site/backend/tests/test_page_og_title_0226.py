"""BACKLOG-0226 — a page has a share title of its own.

og:title used to be the page title, which on a navigation page is also the nav label, so a
page whose label must stay short ("About") could not carry a descriptive share title. The
field is optional: null means "use the title", so every existing page renders as before.
The rendering half (og:title / twitter:title, `<title>` untouched) is pinned in vitest
(`social-meta.test.ts`); this file pins storage, the cap, and portability.
"""

from __future__ import annotations

import uuid
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import
from models import Page

_SHARE = "About Heather Reilly Hiemstra and Rockstar Blends"


def _body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "About", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


@pytest.mark.asyncio
async def test_a_page_has_no_share_title_until_one_is_set(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        created = await client.post("/api/pages", json={"slug": "about", "title": "About"})
        assert created.json()["og_title"] is None
        saved = await client.put("/api/pages/about", json=_body(og_title=_SHARE))
        read = await client.get("/api/pages/about?preview=1")
    assert saved.status_code == 200, saved.text
    assert saved.json()["og_title"] == _SHARE
    assert read.json()["og_title"] == _SHARE
    assert read.json()["title"] == "About", "the title (and so the nav label) is untouched"


@pytest.mark.asyncio
async def test_a_save_that_omits_it_leaves_it_and_blank_clears_it(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        await client.put("/api/pages/about", json=_body(og_title=_SHARE))
        kept = await client.put("/api/pages/about", json=_body())
        cleared = await client.put("/api/pages/about", json=_body(og_title="   "))
    assert kept.json()["og_title"] == _SHARE
    assert cleared.json()["og_title"] is None, "blank means 'use the title', stored as null"


@pytest.mark.asyncio
async def test_the_share_title_is_capped_at_70(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await client.post("/api/pages", json={"slug": "about", "title": "About"})
        at_cap = await client.put("/api/pages/about", json=_body(og_title="x" * 70))
        over = await client.put("/api/pages/about", json=_body(og_title="x" * 71))
    assert at_cap.status_code == 200
    assert over.status_code == 422


@pytest.mark.asyncio
async def test_the_share_title_travels_and_an_older_export_imports_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    with_id, older_id = uuid.uuid4(), uuid.uuid4()
    db_session.add(
        Page(
            id=with_id,
            slug="about",
            title="About",
            og_title=_SHARE,
            status="published",
            blocks=[],
        )
    )
    db_session.add(Page(id=older_id, slug="visit", title="Visit", status="published", blocks=[]))
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    rows = {row["slug"]: row for row in export["content"]["pages"]}
    assert rows["about"]["og_title"] == _SHARE
    # A pre-0226 export has no og_title key at all.
    del rows["visit"]["og_title"]

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    back = await db_session.get(Page, with_id)
    older = await db_session.get(Page, older_id)
    assert back is not None and back.og_title == _SHARE
    assert older is not None and older.og_title is None
