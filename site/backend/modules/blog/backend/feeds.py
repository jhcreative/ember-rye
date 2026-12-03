"""Blog module-feed source (BLOG-05, FEEDS-03d / ADR-0034 option B).

The internal "choose from module" catalog — a Feed block bound to "Blog → Latest posts".

The INTERNAL counterpart to BLOG-02a's outbound RSS: this is the on-page "choose from module"
feed an author drops via a Feed block ("Blog → Latest posts"), which renders in-page via a
direct in-process DB query — the same `module_feeds` catalog seam Providers uses (`providers/
backend/feeds.py`), NOT the outbound `/rss/tag/{slug}` tag-syndication seam.

Two halves, exactly like Providers:
  - DISCOVERY: `module.json` declares `feeds: [{ ref: "recent", label: "Latest posts", … }]`.
    The scaffold codegens that into the build-time manifest (`core.integrations.module_feeds`),
    so `/api/feeds/module-sources` offers it and the save-time UNKNOWN_MODULE_FEED gate accepts
    it. A no-table module declaring feeds is consistent (ADR-0040): a feed source is behavior
    over a QUERY (of core `/blog` children), not over a `mod_` table — the installer's feed
    codegen is independent of the table contract.
  - DISPATCH: this module registers the in-process provider for `recent` — an
    `async (limit) -> list[dict]` the `ModuleFeedConnector` calls per request (no fetch, no
    cache, no SSRF — a direct DB read, ADR-0034 §3).

Draft safety is inherited wholesale from the shared query core (`posts.py`): `recent_published_
posts` gates on a PUBLISHED `/blog` parent (obligation 2) and PUBLISHED posts (obligation 1), so
a draft `/blog` (its seeded default) yields an empty on-page feed until the operator publishes it
— the SAME invariant BLOG-02a enforces for the outbound feed, single-sourced (Orly).
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from core.db import async_session_factory
from core.integrations.module_feeds import (
    register_module_feed_provider,
    register_module_feed_scopes,
)
from routers.pages import load_site_galleries
from schemas.feeds import ModuleFeedScope

from .posts import (
    MODULE_KEY,
    post_record,
    post_tag_counts,
    published_blog_pillar,
    recent_published_posts,
    tags_for_pages,
)

# The one feed_ref this module declares in module.json — the natural blog catalog entry
# ("Latest posts"). BACKLOG-0513: a tag narrows it through a `tag:<slug>` SCOPE on this one
# ref, not a second ref, so the picker offers "Latest posts" and then each tag under it, the way
# ecom's feeds offer theirs.
RECENT_FEED_REF = "recent"

# The only scope facet this feed understands (ecom's spelling, so one binding shape narrows
# either module by tag). Core validated the `facet:value` SHAPE; the value is a core tag slug.
_TAG_FACET = "tag"

__all__ = ["RECENT_FEED_REF", "blog_recent_records", "blog_recent_scopes"]


def _parse_tag_scope(scope: str | None) -> str | None:
    """`"tag:wedding-engagement"` → `"wedding-engagement"`. None, blank or another facet → None.

    Ecom's and providers' posture: an unknown facet degrades to "no narrowing" rather than
    raising, because a stored binding can outlive the vocabulary. What it must never do is
    silently apply a DIFFERENT narrowing.
    """
    if not scope:
        return None
    facet, _, value = scope.partition(":")
    if facet != _TAG_FACET or not value:
        return None
    return value


async def blog_recent_records(
    session: AsyncSession, limit: int, scope: str | None = None
) -> list[dict[str, object]]:
    """Published `/blog` posts newest-first, as feed records, capped at `limit`.

    `scope` `tag:<slug>` keeps only the posts carrying that tag (BACKLOG-0513); None is the
    whole feed, byte for byte what it was.

    Session-taking so it is unit-testable against a test DB (the registered provider below wraps
    it with a self-opened read session — the connector's `(limit)` signature passes none). The
    draft-filter obligations live in `posts.recent_published_posts`; this is that list mapped to
    the well-known feed keys. Returns `[]` — a valid empty contribution, never a fake item — when
    there is no published `/blog`, `/blog` is draft, or there are no published posts.
    """
    posts = await recent_published_posts(session, limit, _parse_tag_scope(scope))
    pillar = await published_blog_pillar(session)
    if not posts or pillar is None:
        return []
    # One grouped tag query for the whole window, not one per post (see `post_record`).
    tags_by = await tags_for_pages(session, [p.id for p in posts])
    site_galleries = await load_site_galleries(session)  # once per feed (see `post_record`)
    return [
        post_record(p, tags_by.get(p.id), pillar_slug=pillar[1], site_galleries=site_galleries)
        for p in posts
    ]


async def blog_recent_scopes(session: AsyncSession) -> list[ModuleFeedScope]:
    """The tags the blog's PUBLISHED posts carry — the second selector's options (BACKLOG-0513).

    `post_tag_counts` is the blog nav's own vocabulary: in use, not merely defined, and
    published-only under a published pillar, so a draft post never names its tag here and a
    draft pillar offers nothing. Alphabetical, the order a reader scans a picker in.
    """
    rows = await post_tag_counts(session)
    return [
        # MINOR-4: a tag name may run to 255, a scope label to 120 (page_children cuts so too).
        ModuleFeedScope(value=f"{_TAG_FACET}:{slug}", label=name[:120], group="Tag")
        for slug, name, _description, _count in sorted(rows, key=lambda r: r[1].lower())
    ]


async def _blog_recent_provider(
    limit: int, scope: str | None = None
) -> list[dict[str, object]]:
    """The registered module-feed provider ("recent"): self-opens a read session and returns
    the blog's recent published posts, narrowed to one tag when the binding carries a
    `tag:<slug>` scope (BACKLOG-0513)."""
    async with async_session_factory() as session:
        return await blog_recent_records(session, limit, scope)


async def _blog_recent_scopes_provider() -> list[ModuleFeedScope]:
    async with async_session_factory() as session:
        return await blog_recent_scopes(session)


# Boot-time registration (side-effect of importing the vendored blog backend — `router.py`
# imports this module). Idempotent by (module_key, feed_ref). A non-blog instance never imports
# this, so it registers no provider and declares no source — an honest-empty catalog entry.
register_module_feed_provider(MODULE_KEY, RECENT_FEED_REF, _blog_recent_provider)
register_module_feed_scopes(MODULE_KEY, RECENT_FEED_REF, _blog_recent_scopes_provider)
