"""BACKLOG-0501 — a child page's read names what its parent MOUNTS (`parent_module_key`).

A module claims its items by the parent's module_key, never by the pillar's slug, which the
author may rename (HRH: `/blog` → `/portfolio`). Red on v1.1.5: the field did not exist, so the
blog's frontend claimed posts by `parentSlug === "blog"` and a renamed pillar lost its post
template, its BlogPosting JSON-LD and its listen row.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

pytestmark = pytest.mark.usefixtures("seed_home")


async def test_a_post_under_a_renamed_pillar_reads_its_module_key(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    pillar = Page(
        slug="portfolio", title="Portfolio", parent_id=None, page_mode="module", module_key="blog"
    )
    db_session.add(pillar)
    await db_session.commit()
    db_session.add(Page(slug="a-piece", title="A piece", parent_id=pillar.id, status="published"))
    about = Page(slug="about", title="About", parent_id=None, status="published")
    db_session.add(about)
    await db_session.commit()
    db_session.add(Page(slug="team", title="Team", parent_id=about.id, status="published"))
    await db_session.commit()

    async with admin_client as client:
        post = await client.get("/api/pages/portfolio/a-piece?preview=1")
        ordinary = await client.get("/api/pages/about/team?preview=1")
        top = await client.get("/api/pages/about?preview=1")

    assert post.status_code == 200, post.text
    assert post.json()["parent_slug"] == "portfolio"
    assert post.json()["parent_module_key"] == "blog"
    assert ordinary.json()["parent_module_key"] is None
    assert top.json()["parent_module_key"] is None
