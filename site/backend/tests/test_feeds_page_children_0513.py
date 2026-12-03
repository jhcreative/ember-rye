"""BACKLOG-0513 — a pillar's child pages as a feed source (`pages → children`, `pillar:<id>`).

Every test drives the product through its HTTP surface (the picker's two reads and the public
`/api/feeds/data` the slider renders from), so on the pre-0513 tree each one fails on the
behaviour: the picker has no Pages source, the scope list is empty, and a binding to the feed
resolves to an honest `error` because no provider answers it.

  done-when 1 (children in sort order, title/url/thumbnail/alt/meta line) → test_children_*
  the blog's obligations (draft child absent, draft pillar empty)          → test_draft_*
  the picker can choose it                                                 → test_picker_*
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

import core.db
from core.integrations.page_children import _parse_pillar_scope
from models import Media, Page, SiteSettings

pytestmark = pytest.mark.usefixtures("seed_home")


@pytest.fixture
def provider_db(
    monkeypatch: pytest.MonkeyPatch, _session_factory: async_sessionmaker[AsyncSession]
) -> Iterator[None]:
    """Point an in-process feed provider's own session at the test database."""
    monkeypatch.setattr(core.db, "async_session_factory", _session_factory)
    yield


async def _page(
    db: AsyncSession,
    slug: str,
    *,
    parent: Page | None = None,
    status: str = "published",
    sort_order: int = 0,
    meta: str | None = None,
    thumb: str | None = None,
) -> Page:
    page = Page(
        id=uuid.uuid4(),
        slug=slug,
        title=slug.replace("-", " ").title(),
        parent_id=parent.id if parent else None,
        status=status,
        sort_order=sort_order,
        meta_description=meta,
        thumbnail_media_id=thumb,
        nav_area="private",
    )
    db.add(page)
    await db.commit()
    return page


async def _bind(db: AsyncSession, pillar: Page | str) -> None:
    scope = f"pillar:{pillar.id}" if isinstance(pillar, Page) else pillar
    db.add(
        SiteSettings(
            id=1,
            feeds=[
                {
                    "name": "films",
                    "kind": "module",
                    "module_key": "pages",
                    "feed_ref": "children",
                    "scope": scope,
                    "count": 12,
                }
            ],
        )
    )
    await db.commit()


async def _data(anon_client) -> dict[str, Any]:
    async with anon_client as c:
        r = await c.get("/api/feeds/data", params={"name": "films"})
    assert r.status_code == 200
    body: dict[str, Any] = r.json()
    return body


async def test_children_in_page_order_with_the_card_keys(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    media_id = uuid.uuid4()
    db_session.add(
        Media(
            id=media_id,
            filename="anvil.jpg",
            content_type="image/jpeg",
            size_bytes=10,
            storage_key=f"media/{media_id}.jpg",
            alt="Bangles on the anvil",
        )
    )
    await db_session.commit()
    pillar = await _page(db_session, "life-chain")
    # Inserted out of order: the feed follows sort_order, not insertion or the alphabet.
    await _page(db_session, "third", parent=pillar, sort_order=2)
    await _page(
        db_session,
        "first",
        parent=pillar,
        sort_order=0,
        meta="The first film.",
        thumb=str(media_id),
    )
    await _page(db_session, "second", parent=pillar, sort_order=1)
    await _bind(db_session, pillar)

    body = await _data(anon_client)
    assert body["status"] == "ok"
    items = body["items"]
    assert isinstance(items, list)
    assert [i["link"] for i in items] == [
        "/life-chain/first",
        "/life-chain/second",
        "/life-chain/third",
    ]
    first = items[0]
    assert first["title"] == "First"
    assert first["description"] == "The first film."
    assert first["image_media_id"] == str(media_id)
    assert first["image_url"] == f"/api/media/{media_id}"
    assert first["image_alt"] == "Bangles on the anvil"
    # No cover → no image keys at all, so the card draws its no-cover box (PQ-5).
    assert "image_url" not in items[1] and "image_alt" not in items[1]


async def test_children_follow_a_new_child_without_a_reseed(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    pillar = await _page(db_session, "life-chain")
    await _page(db_session, "first", parent=pillar)
    await _bind(db_session, pillar)
    async with anon_client as c:
        before = (await c.get("/api/feeds/data", params={"name": "films"})).json()
        await _page(db_session, "second", parent=pillar, sort_order=1)
        after = (await c.get("/api/feeds/data", params={"name": "films"})).json()
    assert [i["link"] for i in before["items"]] == ["/life-chain/first"]
    assert [i["link"] for i in after["items"]] == ["/life-chain/first", "/life-chain/second"]


async def test_draft_child_never_appears(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    pillar = await _page(db_session, "life-chain")
    await _page(db_session, "shown", parent=pillar)
    await _page(db_session, "unreleased", parent=pillar, status="draft", sort_order=1)
    await _bind(db_session, pillar)
    body = await _data(anon_client)
    assert body["status"] == "ok"
    assert [i["link"] for i in body["items"]] == ["/life-chain/shown"]


async def test_draft_pillar_yields_nothing(
    anon_client, db_session: AsyncSession, provider_db: None
) -> None:
    pillar = await _page(db_session, "life-chain", status="draft")
    await _page(db_session, "shown", parent=pillar)
    await _bind(db_session, pillar)
    body = await _data(anon_client)
    assert body["status"] == "empty" and body["items"] == []


@pytest.mark.parametrize(
    "scope",
    [
        "nested",  # the child's own id: not a top-level pillar
        "pillar:not-a-uuid",
        "pillar:missing",  # a well-formed uuid no page has
        "tag:real",  # another facet carrying the real pillar's id (v1.1.6 review m-4)
    ],
)
async def test_a_nested_page_or_a_junk_scope_yields_nothing(
    anon_client, db_session: AsyncSession, provider_db: None, scope: str
) -> None:
    # Only a top-level pillar's children have the `/{pillar}/{child}` address the link builds.
    # The pillar here is real, published and has a published child, so the scope is the only
    # reason the feed can be empty: a parser that read `pillar:` loosely would list `film`.
    pillar = await _page(db_session, "life-chain")
    child = await _page(db_session, "film", parent=pillar)
    await _page(db_session, "grandchild", parent=child)
    bound = {
        "nested": f"pillar:{child.id}",
        "pillar:missing": f"pillar:{uuid.uuid4()}",
        "tag:real": f"tag:{pillar.id}",
    }.get(scope, scope)
    await _bind(db_session, bound)
    body = await _data(anon_client)
    assert body["status"] == "empty" and body["items"] == []


def test_the_scope_parser_refuses_all_but_a_pillar_uuid() -> None:
    """m-4, the parser's own refusals, including the two a stored binding cannot carry (the
    scope regex refuses an empty value and a bare id first): None never means every page."""
    pid = uuid.uuid4()
    assert _parse_pillar_scope(f"pillar:{pid}") == pid
    for junk in (None, "", "pillar:", "pillar:not-a-uuid", f"tag:{pid}", str(pid), f":{pid}"):
        assert _parse_pillar_scope(junk) is None, junk


async def test_picker_lists_the_pages_source(admin_client) -> None:
    async with admin_client as c:
        r = await c.get("/api/feeds/module-sources")
    assert r.status_code == 200
    pages = [s for s in r.json() if s["module_key"] == "pages"]
    assert len(pages) == 1
    assert [f["ref"] for f in pages[0]["feeds"]] == ["children"]


async def test_picker_scopes_name_only_published_pillars_with_published_children(
    admin_client, db_session: AsyncSession, provider_db: None
) -> None:
    films = await _page(db_session, "life-chain")
    await _page(db_session, "film", parent=films)
    hidden = await _page(db_session, "secret", status="draft")
    await _page(db_session, "inside", parent=hidden)
    only_drafts = await _page(db_session, "coming-soon")
    await _page(db_session, "draft-child", parent=only_drafts, status="draft")
    await _page(db_session, "childless")

    async with admin_client as c:
        r = await c.get(
            "/api/feeds/module-scopes", params={"module_key": "pages", "feed_ref": "children"}
        )
    assert r.status_code == 200
    assert r.json() == [{"value": f"pillar:{films.id}", "label": "Life Chain", "group": "Pillar"}]
