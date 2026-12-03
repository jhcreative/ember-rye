"""`GET /api/modules/ecom/index` — the storefront's windowed index (BACKLOG-0448).

PUBLIC and published-only, like `/sellables`: it is the data of the public shop page. Core calls it
for a module that set `windowedIndex` (render-page.server.ts), with the request's `?page` and any
`?tag=`. The storefront has no tag filter, so `tag` is not a parameter here: FastAPI ignores a
query parameter a route does not declare, so a forwarded `?tag=` changes nothing.
"""

from __future__ import annotations

from fastapi import APIRouter, Query
from sqlalchemy.ext.asyncio import AsyncSession

from routers.pages import load_site_galleries, resolve_card_image

from ..shop_index import (
    SHOP_INDEX_PAGE_SIZE,
    ShopIndexItem,
    ShopIndexPage,
    windowed_published_sellables,
)
from ._common import _SESSION_DEP

router = APIRouter()


@router.get("/index", response_model=ShopIndexPage)
async def shop_index(
    page: int = Query(1, ge=1, description="1-based page; clamped to the last real page."),
    session: AsyncSession = _SESSION_DEP,
) -> ShopIndexPage:
    rows, total, served = await windowed_published_sellables(session, page=page)
    site_galleries = await load_site_galleries(session)
    items: list[ShopIndexItem] = []
    for p in rows:
        card_media_id, fx, fy = resolve_card_image(p, site_galleries)
        items.append(
            ShopIndexItem(
                slug=p.slug,
                title=p.title,
                published_at=p.published_at,
                created_at=p.created_at,
                updated_at=p.updated_at,
                card_media_id=card_media_id,
                card_focal_x=fx,
                card_focal_y=fy,
            )
        )
    return ShopIndexPage(items=items, total=total, page=served, page_size=SHOP_INDEX_PAGE_SIZE)
