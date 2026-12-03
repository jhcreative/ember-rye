"""The storefront's windowed index (BACKLOG-0448): twenty sellables a page, server-side.

The shop rendered every child page it was given, with no window and no pager: core projected the
pillar's whole published child set into the mount. Six sellables is one page; a catalog that grows
would ship every product on one page. The shop now opts into core's `windowedIndex` seam, as the
blog did (BLOG-09): core fetches one bounded page from `GET /api/modules/ecom/index?page=N` and the
mount renders that slice with an honest `Page X of Y`.

THE ORDER IS THE SHOP'S CURRENT ORDER, on purpose: core's own children order (`sort_order`, then
`created_at`, routers/_pages/resolution.py `_children_of`), the order an owner arranged. Windowing
must change how many cards a page shows, not which product comes first.

The page size lives HERE, once (`SHOP_INDEX_PAGE_SIZE`), and the endpoint echoes it: the mount
derives `Page X of Y` from the echo, so the value cannot drift between server and client.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, Field
from sqlalchemy import asc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page

SHOP_INDEX_PAGE_SIZE = 20


class ShopIndexItem(BaseModel):
    """One published sellable page as the storefront card needs it from core's seam: its address,
    name, dates and effective cover. The price is not here: the card's price comes from the one
    priced list (`GET /sellables`, ecom09), so the card and the page share one derivation."""

    slug: str = Field(..., description="The sellable's slug, the /{pillar}/{slug} url tail.")
    title: str = Field(..., description="The sellable's name.")
    published_at: datetime | None = Field(None, description="ISO-8601 first publish time.")
    created_at: datetime = Field(..., description="ISO-8601 create time.")
    updated_at: datetime = Field(..., description="ISO-8601 last-edit time.")
    card_media_id: str | None = Field(None, description="The effective cover (ALBUM-02).")
    card_focal_x: float | None = Field(None, description="The cover's focal point, 0..1.")
    card_focal_y: float | None = Field(None, description="The cover's focal point, 0..1.")


class ShopIndexPage(BaseModel):
    """One window of the storefront, the shape core's `fetchModuleIndexWindow` reads (BLOG-09)."""

    items: list[ShopIndexItem] = Field(..., description="This page's sellables, in shop order.")
    total: int = Field(..., ge=0, description="Total PUBLISHED sellable pages across all pages.")
    page: int = Field(..., ge=1, description="The 1-based page actually served (clamped).")
    page_size: int = Field(..., ge=1, description="Sellables per page (SHOP_INDEX_PAGE_SIZE).")
    nav_tags: list[dict[str, object]] = Field(
        default_factory=list,
        description="Always empty: the storefront has no tag filter. Present for the seam's shape.",
    )


async def published_shop_id(session: AsyncSession) -> uuid.UUID | None:
    """The ecom pillar's id IFF it is published, else None. Read by module key, not by slug: the
    pillar's slug is configuration (feeds.py says why a hardcoded "shop" would 404)."""
    return (
        await session.execute(
            select(Page.id)
            .where(
                Page.page_mode == "module",
                Page.module_key == "ecom",
                Page.parent_id.is_(None),
                Page.status == "published",
            )
            .order_by(Page.created_at)
            .limit(1)
        )
    ).scalar_one_or_none()


async def windowed_published_sellables(
    session: AsyncSession, *, page: int
) -> tuple[list[Page], int, int]:
    """One page of the published shop's published child pages + the total + the clamped page.

    `([], 0, 1)` for every honest empty case: no shop pillar, a draft one, or nothing published.
    A page past the last resolves to the last (the blog's rule, `windowed_published_posts`), so an
    old `?page=N` link lands on real cards, never an empty grid or a 500.
    """
    shop_id = await published_shop_id(session)
    if shop_id is None:
        return [], 0, 1
    base = select(Page).where(Page.parent_id == shop_id, Page.status == "published")
    total = (await session.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    last_page = max(1, (total + SHOP_INDEX_PAGE_SIZE - 1) // SHOP_INDEX_PAGE_SIZE)
    page = min(max(page, 1), last_page)
    rows = (
        (
            await session.execute(
                base.order_by(asc(Page.sort_order), asc(Page.created_at), asc(Page.id))
                .limit(SHOP_INDEX_PAGE_SIZE)
                .offset((page - 1) * SHOP_INDEX_PAGE_SIZE)
            )
        )
        .scalars()
        .all()
    )
    return list(rows), total, page
