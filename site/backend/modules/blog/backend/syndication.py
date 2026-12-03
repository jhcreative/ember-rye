"""Blog tag-syndication provider (BLOG-02a, ADR-0039 §4, ADR-0034).

Published blog posts appear in `/rss/tag/{slug}`.

Registers ONE core-page provider on the EXISTING `core.integrations.tag_syndication` seam
(ADR-0034), the same idiom Providers uses (`providers/backend/feeds.py` registers on import;
`router.py` imports it). A blog "post" is a CORE child page of the `/blog` pillar (ADR-0010's
one-page model) — no `mod_blog_*` table — so this provider is a plain query over `pages`, and
`/rss/tag/{slug}` lights up the blog's tagged posts with ZERO change to core or the route.

No fetch, no cache, no SSRF: it reads its own instance's DB in-process (ADR-0034 §3). Records
are open field-maps carrying the well-known feed keys (title / link / description /
published_at / image_url) the RSS serializer already understands; values are XML-escaped by
that serializer (trusted-by-render), so nothing is escaped here.

TWO DRAFT-FILTER OBLIGATIONS (Orly, BP-6 — non-negotiable, ADR-0039 §4):
  1. The POST must be `status == 'published'` — a draft post never reaches the public feed.
  2. The `/blog` PARENT must be `status == 'published'` too — if `/blog` itself is draft (its
     seeded DEFAULT state, BLOG-01), NONE of its children syndicate. This is the safe default:
     the blog stays dark until the operator deliberately publishes `/blog`.
Both mirror `routers/search.py`'s public-read status gate — the public never sees a draft.
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import async_session_factory
from core.integrations.tag_syndication import (
    register_tag_count_provider,
    register_tag_syndication_provider,
)
from models import Page, Tag, page_tags
from routers.pages import load_site_galleries

# Shared query core (BLOG-05 refactor). MODULE_KEY / the published-`/blog`-parent check /
# the record mapping are shared with the module-feed provider (`feeds.py`) so the draft-filter
# obligation lives in ONE place (Orly). Re-exported into this namespace so callers/tests that
# `from ...syndication import MODULE_KEY` keep working (BLOG-02a).
from .posts import MODULE_KEY, post_record, published_blog_id, published_blog_pillar

__all__ = ["MODULE_KEY", "blog_post_counts_by_tag", "blog_posts_in_tag_records"]


async def blog_posts_in_tag_records(
    session: AsyncSession, tag_slug: str, limit: int
) -> list[dict[str, object]]:
    """Published `/blog` child posts placed in core tag `tag_slug`, newest-first, capped at `limit`.

    Session-taking so it is unit-testable against a test DB; the registered provider (below)
    wraps it with a self-opened read session (the connector's `(slug, limit)` signature passes
    none). Returns `[]` — a valid EMPTY contribution, never a fake item (AC-BLOG02.04) — for
    every honest "nothing to syndicate" case:
      - `/blog` does not exist (Blog not installed / pillar not seeded);
      - `/blog` is DRAFT (obligation 2 — the whole blog is embargoed);
      - the tag does not exist, or no PUBLISHED post is placed in it (obligation 1).
    An UNKNOWN core tag is the route's concern (it 404s before any provider runs); here an
    unknown tag simply yields no records, so the blog contributes nothing to another module's tag.
    """
    # Obligation 2 (Orly): the `/blog` PARENT must itself be published — single-sourced in
    # `posts.published_blog_id` (shared with the module-feed provider). Absent OR draft → [].
    pillar = await published_blog_pillar(session)
    if pillar is None:
        return []
    blog_id, pillar_slug = pillar

    tag_id = (
        await session.execute(select(Tag.id).where(Tag.slug == tag_slug))
    ).scalar_one_or_none()
    if tag_id is None:
        return []

    # Obligation 1 (Orly): each POST must be published. Scoped to children of `/blog` (a post is
    # a child page of the pillar) placed in the tag, newest-first, capped.
    posts = (
        await session.execute(
            select(Page)
            .join(page_tags, page_tags.c.page_id == Page.id)
            .where(
                page_tags.c.tag_id == tag_id,
                Page.parent_id == blog_id,
                Page.status == "published",
            )
            # Newest-first by the real publish date (BLOG-06), created_at as the stable
            # null-safe secondary key (matches posts.recent_published_posts) — not updated_at.
            .order_by(Page.published_at.desc().nullslast(), Page.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    site_galleries = await load_site_galleries(session)  # once per feed (see `post_record`)
    return [post_record(p, pillar_slug=pillar_slug, site_galleries=site_galleries) for p in posts]


async def blog_post_counts_by_tag(session: AsyncSession) -> dict[str, int]:
    """Every tag's number of published `/blog` posts, in ONE grouped query (BACKLOG-0247).

    The same two obligations as `blog_posts_in_tag_records`, so `counts[slug]` is the length of
    that list for any cap at or above it: a draft `/blog` parent → {}; a draft post is not
    counted; only children of `/blog` count. A tag with no published post is absent (reads 0).
    """
    blog_id = await published_blog_id(session)
    if blog_id is None:
        return {}
    rows = (
        await session.execute(
            select(Tag.slug, func.count(Page.id))
            .join(page_tags, page_tags.c.tag_id == Tag.id)
            .join(Page, Page.id == page_tags.c.page_id)
            .where(Page.parent_id == blog_id, Page.status == "published")
            .group_by(Tag.slug)
        )
    ).all()
    return {slug: int(n) for slug, n in rows}


async def _blog_tag_counter() -> dict[str, int]:
    """The registered tag counter: self-opens a read session, like the provider below."""
    async with async_session_factory() as session:
        return await blog_post_counts_by_tag(session)


async def _blog_in_tag_provider(tag_slug: str, limit: int) -> list[dict[str, object]]:
    """The registered tag-syndication provider (ADR-0034 `/rss/tag/{slug}`): self-opens a read
    session (the connector passes only slug+limit) and returns the blog's published tagged posts."""
    async with async_session_factory() as session:
        return await blog_posts_in_tag_records(session, tag_slug, limit)


# Boot-time registration (side-effect of importing the vendored blog backend — `router.py`
# imports this module). Idempotent by module_key. A non-blog instance never imports this, so it
# registers no provider (an honest-empty contribution, not a crash).
register_tag_syndication_provider(MODULE_KEY, _blog_in_tag_provider)
register_tag_count_provider(MODULE_KEY, _blog_tag_counter)
