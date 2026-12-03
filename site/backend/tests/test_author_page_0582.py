"""BACKLOG-0582 — a post's author links to the site's own page about that person.

`BlogPosting.author` was a Person with a name only; Google recommends a `url` that ties the
author to a page about them. The source is a record the site already keeps: the published page
whose own structured data (BACKLOG-0149/0500) declares that Person, by name. No new column, no
setting: HRH's /about already declares "Heather Reilly Hiemstra" as its Person.

  - set: a published page declares a `Person` or `ProfilePage` whose name is the byline (case and
    whitespace aside) → the post's read carries `author_url`, that page's site-relative path;
  - unset: no such page, a draft one, or another name → `author_url` is null, as before;
  - trust (Orly, 2026-12-02): a page counts only when its last editor is editor-tier or above,
    or is the named person's own account. An author-tier writer cannot publish a ProfilePage in
    another writer's name and take their url.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import hash_password
from models import Page, User

PERSON = {"type": "Person", "name": "Heather Reilly Hiemstra", "same_as": []}
EDITOR = "editor-0582@example.test"
AUTHOR = "author-0582@example.test"
HEATHER = "heather-0582@example.test"


def _users() -> list[User]:
    def user(email: str, role: str, first: str, last: str) -> User:
        return User(
            email=email,
            first_name=first,
            last_name=last,
            password_hash=hash_password("not-exercised-password-123"),
            role=role,
            status="active",
        )

    return [
        user(EDITOR, "editor", "Eddie", "Editor"),
        user(AUTHOR, "author", "Ann", "Other"),
        user(HEATHER, "author", "Heather Reilly", "Hiemstra"),
    ]


def _page(slug: str, *, parent: Page | None = None, **over: Any) -> Page:
    fields: dict[str, Any] = {
        "id": uuid.uuid4(),
        "slug": slug,
        "title": slug,
        "html": "",
        "js": "",
        "scss": "",
        "sort_order": 1,
        "is_home": False,
        "status": "published",
        "parent_id": parent.id if parent else None,
        "last_edited_by": EDITOR,
    }
    fields.update(over)
    return Page(**fields)


async def _post_author_url(
    session: AsyncSession, client: httpx.AsyncClient, *pages: Page
) -> object:
    blog = _page("blog")
    post = _page("a-post", parent=blog, byline="heather reilly hiemstra")
    session.add_all([*_users(), blog, post, *pages])
    await session.commit()
    resp = await client.get("/api/pages/blog/a-post")
    assert resp.status_code == 200, resp.text
    return resp.json().get("author_url")


@pytest.mark.asyncio
async def test_the_author_links_to_the_page_that_declares_them(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with anon_client as client:
        url = await _post_author_url(db_session, client, _page("about", structured_data=PERSON))
    assert url == "/about"


@pytest.mark.asyncio
async def test_a_profile_page_under_a_pillar_answers_with_its_full_path(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    team = _page("team")
    profile = _page("heather", parent=team, structured_data={**PERSON, "type": "ProfilePage"})
    async with anon_client as client:
        url = await _post_author_url(db_session, client, team, profile)
    assert url == "/team/heather"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "about",
    [
        None,  # no page declares a Person
        {"status": "draft", "structured_data": PERSON},  # not public
        {"structured_data": {**PERSON, "name": "Someone Else"}},  # another person
        {"structured_data": {"type": "Service", "name": "Heather Reilly Hiemstra"}},
    ],
)
async def test_unset_the_read_is_as_before(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, about: dict[str, Any] | None
) -> None:
    extra = [_page("about", **about)] if about is not None else []
    async with anon_client as client:
        url = await _post_author_url(db_session, client, *extra)
    assert url is None


@pytest.mark.asyncio
async def test_an_author_tier_page_in_another_writers_name_is_ignored(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """Orly's ruling: the impostor sorts first (a ProfilePage, an earlier slug) and still loses."""
    impostor = _page(
        "a-heather",
        structured_data={**PERSON, "type": "ProfilePage"},
        last_edited_by=AUTHOR,
    )
    about = _page("about", structured_data=PERSON)
    async with anon_client as client:
        url = await _post_author_url(db_session, client, impostor, about)
    assert url == "/about"


@pytest.mark.asyncio
@pytest.mark.parametrize(("editor", "expected"), [(HEATHER, "/about"), (None, None)])
async def test_the_person_may_keep_their_own_page(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, editor: str | None, expected: object
) -> None:
    """Her own author account counts for her page; a page with no recorded editor does not."""
    about = _page("about", structured_data=PERSON, last_edited_by=editor)
    async with anon_client as client:
        url = await _post_author_url(db_session, client, about)
    assert url == expected
