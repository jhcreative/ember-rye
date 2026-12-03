"""BACKLOG-0253 — a post goes public at an address its title describes.

`+Post` creates the row before a title exists, as `untitled-post-<suffix>`. The rule
(Madi's ruling, recorded on the ticket): on the FIRST publish, and only while the slug is
still that untouched placeholder, the slug becomes the title's. A draft save never moves
it; a page that has been public never has its address changed silently; a slug an author
chose is never overridden.

Core-level on purpose: the rule keys on the placeholder's shape, not on the blog module,
so a plain pillar + child exercises it without vendoring a module.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.pages import is_generated_post_slug, title_to_slug
from models import Page, Redirect

_PLACEHOLDER = "untitled-post-ab12cd"


def _body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "title": "Untitled post",
        "html": "<p>x</p>",
        "js": "",
        "scss": "",
        "content_mode": "code",
    }
    body.update(overrides)
    return body


async def _new_post(client: httpx.AsyncClient, slug: str = _PLACEHOLDER) -> None:
    await client.post("/api/pages", json={"slug": "news", "title": "News"})
    created = await client.post(
        "/api/pages",
        json={"slug": slug, "title": "Untitled post", "parent_slug": "news"},
    )
    assert created.status_code == 201, created.text


# ---- the pure helpers -------------------------------------------------------


@pytest.mark.parametrize(
    ("title", "slug"),
    [
        ("Private event in Tampa, FL", "private-event-in-tampa-fl"),
        ("  A Tampa evening -- about the ECS!  ", "a-tampa-evening-about-the-ecs"),
        ("Ünïcode — dash", "n-code-dash"),
        ("!!!", ""),
        ("x" * 70, "x" * 64),
    ],
)
def test_title_to_slug_matches_the_frontend_rule(title: str, slug: str) -> None:
    """The server twin must agree with `titleToSlug` (lib/reserved-slugs.ts) case for case,
    or the address the editor promises is not the one published."""
    assert title_to_slug(title) == slug


def test_only_the_placeholder_shape_counts_as_generated() -> None:
    assert is_generated_post_slug("untitled-post-axnmor")
    assert not is_generated_post_slug("untitled-post")
    assert not is_generated_post_slug("untitled-post-in-tampa-fl-and-beyond")
    assert not is_generated_post_slug("private-event")


# ---- the rule, through the real PUT ------------------------------------------


@pytest.mark.asyncio
async def test_first_publish_takes_the_titles_slug(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """The DEMO-01 case: titled, published → public at the title's address, not the placeholder."""
    async with admin_client as client:
        await _new_post(client)
        await client.put("/api/pages/news", json=_body(title="News", status="published"))
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    assert res.status_code == 200, res.text
    assert res.json()["slug"] == "private-event-in-tampa-fl"
    async with anon_client as client:
        assert (await client.get("/api/pages/news/private-event-in-tampa-fl")).status_code == 200
        assert (await client.get(f"/api/pages/news/{_PLACEHOLDER}")).status_code == 404


@pytest.mark.asyncio
async def test_a_draft_save_never_moves_the_slug(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """Autosave fires mid-typing; deriving there would move the address the author is editing."""
    async with admin_client as client:
        await _new_post(client)
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="A Tam")
        )
    assert res.json()["slug"] == _PLACEHOLDER


@pytest.mark.asyncio
async def test_an_author_chosen_slug_is_never_overridden(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await _new_post(client, slug="tampa")
        res = await client.put(
            "/api/pages/news/tampa",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    assert res.json()["slug"] == "tampa"


@pytest.mark.asyncio
async def test_a_page_that_has_been_public_keeps_its_address(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """Published under the placeholder (title still 'Untitled post'), then retitled,
    unpublished and republished: the address is a promise now — only Rename moves it."""
    async with admin_client as client:
        await _new_post(client)
        first = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(status="published")
        )
        assert first.json()["slug"] == _PLACEHOLDER  # 'Untitled post' yields no usable slug
        await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="draft"),
        )
        again = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    assert again.json()["slug"] == _PLACEHOLDER


@pytest.mark.asyncio
async def test_a_clash_takes_the_next_free_suffix(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        await _new_post(client)
        await client.post(
            "/api/pages",
            json={"slug": "tampa", "title": "Tampa", "parent_slug": "news"},
        )
        await client.post(
            "/api/pages",
            json={"slug": "tampa-2", "title": "Tampa", "parent_slug": "news"},
        )
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="Tampa", status="published")
        )
    assert res.json()["slug"] == "tampa-3"


@pytest.mark.asyncio
async def test_a_reserved_title_keeps_the_placeholder(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    """A title that slugs to a framework route is not a usable address; keep the placeholder
    rather than 422 the publish the author asked for."""
    async with admin_client as client:
        await _new_post(client)
        res = await client.put(
            f"/api/pages/news/{_PLACEHOLDER}", json=_body(title="Search", status="published")
        )
    assert res.status_code == 200
    assert res.json()["slug"] == _PLACEHOLDER


@pytest.mark.asyncio
async def test_no_redirect_is_written_for_an_address_that_was_never_public(
    admin_client: httpx.AsyncClient, seed_home: Page, db_session: AsyncSession
) -> None:
    async with admin_client as client:
        await _new_post(client)
        await client.put(
            f"/api/pages/news/{_PLACEHOLDER}",
            json=_body(title="Private event in Tampa, FL", status="published"),
        )
    rows = (await db_session.execute(select(Redirect))).scalars().all()
    assert [r for r in rows if _PLACEHOLDER in r.old_path] == []
