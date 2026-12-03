"""BACKLOG-0448 — the storefront's windowed index: twenty a page, in the shop's own order.

Vendored-instance context (core fixtures + the module's tables), like the other ecom suites.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from modules.ecom.backend.shop_index import SHOP_INDEX_PAGE_SIZE

pytestmark = pytest.mark.asyncio

INDEX = "/api/modules/ecom/index"
T0 = datetime(2026, 9, 1, tzinfo=UTC)


async def _shop(db: AsyncSession, status: str = "published") -> Page:
    shop = Page(slug="shop", title="Shop", page_mode="module", module_key="ecom", status=status)
    db.add(shop)
    await db.commit()
    return shop


async def _items(db: AsyncSession, shop: Page, n: int, *, status: str = "published") -> None:
    for i in range(n):
        db.add(
            Page(
                slug=f"item-{status}-{i:02d}",
                title=f"Item {i:02d}",
                parent_id=shop.id,
                status=status,
                # Created in reverse of the order the owner arranged: sort_order must win.
                sort_order=i,
                created_at=T0 + timedelta(days=n - i),
            )
        )
    await db.commit()


async def test_the_window_is_twenty_and_the_endpoint_echoes_it(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    assert SHOP_INDEX_PAGE_SIZE == 20
    shop = await _shop(db_session)
    await _items(db_session, shop, 21)
    body = (await anon_client.get(INDEX)).json()
    assert body["page_size"] == 20
    assert body["total"] == 21
    assert body["page"] == 1
    assert len(body["items"]) == 20
    # The shop's order: sort_order, not the create date (the owner's arrangement holds).
    first_three = [i["slug"] for i in body["items"][:3]]
    assert first_three == ["item-published-00", "item-published-01", "item-published-02"]
    two = (await anon_client.get(INDEX, params={"page": 2})).json()
    assert [i["slug"] for i in two["items"]] == ["item-published-20"]


async def test_a_page_past_the_last_is_the_last_page_never_empty(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    shop = await _shop(db_session)
    await _items(db_session, shop, 21)
    body = (await anon_client.get(INDEX, params={"page": 8})).json()
    assert body["page"] == 2
    assert len(body["items"]) == 1


async def test_drafts_and_a_dark_shop_are_never_listed(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    shop = await _shop(db_session)
    await _items(db_session, shop, 2)
    await _items(db_session, shop, 2, status="draft")
    body = (await anon_client.get(INDEX)).json()
    assert body["total"] == 2
    assert all(i["slug"].startswith("item-published") for i in body["items"])
    shop.status = "draft"
    await db_session.commit()
    assert (await anon_client.get(INDEX)).json() == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 20,
        "nav_tags": [],
    }


async def test_a_tag_is_accepted_and_ignored(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """Core forwards every `?tag=` to a windowed module; the shop has no tag filter."""
    shop = await _shop(db_session)
    await _items(db_session, shop, 3)
    res = await anon_client.get(INDEX, params={"tag": "anything"})
    assert res.status_code == 200
    assert res.json()["total"] == 3
