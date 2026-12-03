"""Blog module API router — the import hook + (thin) HTTP surface (BLOG-01, ADR-0039).

The scaffold generates `from modules.blog.backend.router import router` +
`app.include_router(router)` into the instance `main.py` (module-install.js). So this
module is imported at boot for EVERY blog instance — which makes it the registration
hook for the module's contributions, exactly as Providers' `router.py` imports its
`feeds` module for its provider-registration side-effect.

BLOG-01 shipped this as a THIN router — an APIRouter under the module's mount prefix whose
first purpose is the boot-time import hook. It satisfies the unconditional router-include
contract (a no-table module MUST ship a `router` — it is the import hook) so `--module blog`
installs and boots cleanly. BLOG-09 adds the module's first HTTP endpoints (the windowed
public index + the editor-gated Posts-console list). It exists to be extended:

  - BLOG-01 (Pete's backend half): add `from . import seed  # noqa: F401` here so the
    module registers its /blog seed pillar on the core seed-pillar registry at import
    (ADR-0039 §1 — the pillar is seeded by the boot-time bootstrap step reading that
    registry, NOT by a module migration; a no-table module ships none).
  - BLOG-02: `from . import feeds  # noqa: F401` to register the core-page
    tag-syndication provider (published-filtered — Orly's two draft-filter obligations).

No blog data lives here or anywhere in this module: a post is a core page, reachable
through the existing /api/pages and /api/tags surfaces. This router adds no data path.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import require_editor
from core.db import get_session

# ALBUM-02 effective-cover resolver — REUSED from core, not reinvented. `windowed_published_posts`
# returns full `Page` rows (galleries/blocks/hero/thumbnail eager-loaded), so the resolver runs
# purely in-memory here (no query, no N+1) and the blog index card picks the SAME cover the album
# pillar grid does. A private helper by name, but a deliberately shared one (ALBUM-02 §), so the
# fallback ladder lives in exactly one place.
from routers.pages import load_site_galleries, resolve_card_image

# Boot-time registration hooks (ADR-0039). Importing this module registers the blog's
# contributions on the core seams as import side-effects — the same idiom Providers' router.py
# uses to import its `feeds` module. The scaffold generates `from modules.blog.backend.router
# import router` into the instance main.py, so these imports run at boot, BEFORE the lifespan's
# `ensure_seed_pillars` reads the registry.
#   - seed:        registers the `/blog` seed pillar (BLOG-01, ADR-0039 §1).
#   - syndication: registers the core-page tag-syndication provider so the blog's PUBLISHED
#                  posts appear in the OUTBOUND `/rss/tag/{slug}` feed (BLOG-02a, ADR-0039 §4).
#   - feeds:       registers the INTERNAL "choose from module" catalog provider ("recent") so an
#                  author can drop a Feed block bound to "Blog → Latest posts" (BLOG-05, FEEDS-03d).
# The draft-filter obligations for both feed seams live once in `posts.py` (Orly).
from . import (
    chrome,  # the BLOG-10 post-detail chrome endpoint (tags + prev/next + related)
    feeds,  # noqa: F401 — import registers the blog module-feed provider "recent" (BLOG-05)
    seed,  # noqa: F401 — import registers the /blog seed pillar (BLOG-01)
    syndication,  # noqa: F401 — import registers the blog tag-syndication provider (BLOG-02a)
)
from .feed_route import feed_router as _blog_feed_router
from .posts import (
    BLOG_INDEX_PAGE_SIZE,
    admin_post_rows,
    post_tag_counts,
    windowed_published_posts,
)
from .schemas import (
    BlogAdminPostList,
    BlogAdminPostRow,
    BlogIndexItem,
    BlogIndexPage,
    BlogNavTag,
)

# The module's HTTP surface (BLOG-01 reserved the namespace; BLOG-08 adds the first endpoint).
# The prefix reserves the module's namespace and provides the boot-time import hook.
router = APIRouter(prefix="/api/modules/blog", tags=["blog"])

# BLOG-08 — the whole-blog outbound feed at `/api/modules/blog/feed` (every published post,
# newest-first). Mounted under the module prefix; the frontend `/rss/blog` route serializes it
# to RSS 2.0. Additive and module-owned — a non-blog instance never mounts this router.
router.include_router(_blog_feed_router)

# BLOG-10 — the post-detail chrome read (`/api/modules/blog/posts/{slug}/chrome`), which the
# module's `pageBody` fetches once per post render (bounded — tags + prev/next + related).
router.include_router(chrome.router)

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)


@router.get("/index", response_model=BlogIndexPage)
async def blog_index(
    page: int = Query(1, ge=1, description="1-based page; clamped to the last real page."),
    tag: list[str] = Query(  # noqa: B008 — FastAPI Query default is evaluated once, not mutated
        default=[],
        description=(
            "Optional tag slugs — the ADDITIVE (OR) filter. Repeat the param "
            "(`?tag=a&tag=b`) to union: a post matches if it carries ANY selected tag. "
            "Empty → the unfiltered index."
        ),
    ),
    session: AsyncSession = _SESSION_DEP,
) -> BlogIndexPage:
    """PUBLIC, published-only windowed slice of the blog index (BLOG-09, AC-09.01).

    Replaces shipping the WHOLE child set to the SSR mount: the mount (and the client tag
    filter) fetches one bounded page here and renders it, so a 300-post blog serves the same
    small payload a 3-post blog does. Published-only and gated on a published `/blog`, so a
    draft post or a dark pillar can never leak (Orly's two obligations, single-sourced in
    `posts.published_blog_id` + the `status=='published'` clause).

    OFFSET, NOT KEYSET (Pete's call, per the story's "if the query shape allows"). The surface
    this feeds is page-NUMBER addressed — `/blog?page=3` must be a real, deep-linkable URL, the
    pager shows `Page X of Y`, and `rel=prev/next` needs a total. A keyset cursor gives none of
    those (no arbitrary page jump, no total) and would force a URL/UX rewrite. The order IS
    indexed-column friendly and a blog is dozens–hundreds of rows, so the offset is trivial;
    the stable 3-key order (`_INDEX_ORDER`) keeps the window a total order so no row straddles
    two pages. If a blog ever reaches a scale where the offset bites, the cursor swap is local
    to `windowed_published_posts` — the shape here does not preclude it.
    """
    rows, total, served_page = await windowed_published_posts(session, page=page, tag_slugs=tag)
    nav = await post_tag_counts(session)
    site_galleries = await load_site_galleries(session)
    items: list[BlogIndexItem] = []
    for p in rows:
        # Reuse core's effective-cover resolver (thumbnail → hero → gallery → block → null).
        # Pure/in-memory over the already-loaded row and the one registry read above — no
        # extra query per post. The registry is how a site gallery reaches the card (0106).
        card_media_id, card_focal_x, card_focal_y = resolve_card_image(p, site_galleries)
        items.append(
            BlogIndexItem(
                slug=p.slug,
                title=p.title,
                published_at=p.published_at,
                created_at=p.created_at,
                updated_at=p.updated_at,
                card_media_id=card_media_id,
                card_focal_x=card_focal_x,
                card_focal_y=card_focal_y,
            )
        )
    return BlogIndexPage(
        items=items,
        total=total,
        page=served_page,
        page_size=BLOG_INDEX_PAGE_SIZE,
        nav_tags=[
            BlogNavTag(slug=s, name=n, description=d, count=c) for s, n, d, c in nav
        ],
    )


@router.get("/admin/posts", response_model=BlogAdminPostList)
async def blog_admin_posts(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> BlogAdminPostList:
    """EDITOR-gated list of every post under the pillar WITH tags, in one response (AC-09.03/04).

    The Posts console's whole dataset in a single call — the fix for the per-post tag N+1. The
    `require_editor` dependency is the gate (AC-09.04): an anonymous caller gets 401 and never
    sees a draft title through this route (drafts are IN the list — the editor manages them).
    """
    rows = await admin_post_rows(session)
    site_galleries = await load_site_galleries(session)
    items: list[BlogAdminPostRow] = []
    for p, tags in rows:
        card_id, fx, fy = resolve_card_image(p, site_galleries)
        items.append(
            BlogAdminPostRow(
                page_id=p.id,
                slug=p.slug,
                title=p.title,
                status=p.status,
                created_at=p.created_at,
                published_at=p.published_at,
                tags=tags,
                card_media_id=card_id,
                card_focal_x=fx,
                card_focal_y=fy,
            )
        )
    return BlogAdminPostList(items=items)
