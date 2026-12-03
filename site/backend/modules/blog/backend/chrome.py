"""Blog post-detail chrome endpoint (BLOG-10, ADR-0039 §post-detail).

ONE bounded read for the per-post chrome the module's `pageBody` renders around a post:
its tags (→ `/tag/{slug}` hubs, AC-10.03), its two chronological neighbours (prev/next,
AC-10.04) and its related-by-tag siblings (AC-10.05). Kept OFF the mount payload and behind
a single GET so the post page's `pageBody` fetches it exactly once at SSR — the Ecom
`fetchRelatedProducts` posture (a backend-provided bounded query, story note / PQ-1).

A post is a CORE child page of `/blog` (ADR-0039/0040 no-table), so there is no blog table
here either: every query in `posts.py` reads the core `pages`/`tags` surfaces. This module
adds only the HTTP shape + the draft-visibility gate.

DRAFT VISIBILITY (mirrors core `routers/pages.py::get_page` and ecom `read_product`, D-03):
the CURRENT post is revealed to a draft-preview ONLY when the caller BOTH asks (`?preview=1`)
AND presents a valid session cookie (`authenticated_claims_or_none`) — an anonymous
`?preview=1` still 404s a draft. The NEIGHBOUR/RELATED queries are published-only regardless
(a draft is never a neighbour or a related target, on any render — the obligation lives in
`posts.py`, single-sourced).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import authenticated_claims_or_none
from core.db import get_session
from core.errors import AppError
from core.image_alt import image_alt, placed_alt
from core.media_dimensions import media_dimensions_for
from core.media_meta import media_credit
from models import Page
from routers.pages import authored_cover

from .posts import (
    adjacent_published_posts,
    blog_pillar_id,
    post_tags,
    published_blog_id,
    related_published_posts,
)

# The internal-linking surface is bounded (PQ-1 / mount-payload discipline): a handful of
# related posts is enough to link the cluster without turning the post page into a second
# index. The index (BLOG-04) is the exhaustive browse surface; this is a nudge.
RELATED_LIMIT = 6

def cover_alt(page: Page, media_id: str | None) -> str | None:
    """The alt the author already wrote for the cover's picture on THIS post — BACKLOG-0219.

    Kept as the module's name for the placement walk, which now lives in core
    (`core.image_alt.placed_alt`) so the page read's og:image alt resolves the same way.
    The full cover description is `core.image_alt.image_alt`: library alt first (0251/0227).
    """
    return placed_alt(page, media_id)

router = APIRouter()


class PostTagOut(BaseModel):
    """One of the post's core tags → its `/tag/{slug}` hub link (AC-10.03)."""

    slug: str
    name: str


class PostLinkOut(BaseModel):
    """A neighbour / related post as the template needs it — a link target only."""

    slug: str
    title: str


class PostChromeOut(BaseModel):
    """The post-detail chrome payload (BLOG-10). Every list is honest-empty (never null-vs-[]
    ambiguity): no tags → `[]`, no neighbour → `null`, no related → `[]`.

    `card_media_id` (+ focal) is the post's AUTHORED cover — thumbnail, else hero
    (`authored_cover`, BACKLOG-0254) — which the post-detail template renders as the small
    centered FEATURED lead image. Not the index card's fallback chain: that borrows a picture
    from the post's own body, which would render it twice on the post. Null when the author
    chose no cover → no featured image (honest-empty, PQ-5). UUID-shaped-or-null by
    construction (the thumbnail/hero rungs are UUID-guarded, Orly M-1).

    `card_width` / `card_height` are that cover's INTRINSIC pixels (BACKLOG-0204), both-or-
    neither: null when the media row's dimensions are unknown, never a guessed default. The
    fold shows the WHOLE picture at its own shape, so the box it reserves before the bytes
    arrive can only be right if the template knows the shape up front — without the pair the
    `<img>` lays out 0px tall and the post body jumps down by the cover's height when it
    decodes (0.16 CLS on rockstarblends.com, 2 runs in 3).

    `card_alt` is that picture's description (`core.image_alt.image_alt`, BACKLOG-0227): the
    library's own alt, else the alt written where it is placed on the post (0219), or null —
    the template then uses the post title.

    `card_caption` / `card_credit` / `card_credit_url` are that picture's caption and credit
    from the library (BACKLOG-0342), shown under the cover; each null when not written."""

    tags: list[PostTagOut]
    newer: PostLinkOut | None
    older: PostLinkOut | None
    related: list[PostLinkOut]
    card_media_id: str | None
    card_focal_x: float | None
    card_focal_y: float | None
    card_width: int | None = None
    card_height: int | None = None
    card_alt: str | None = None
    card_caption: str | None = None
    card_credit: str | None = None
    card_credit_url: str | None = None


# Bound at import so `Depends(...)` stays out of a route signature default (ruff B008),
# matching core's pattern in routers/pages.py. FastAPI evaluates the dep per request either way.
_SESSION_DEP = Depends(get_session, scope="function")


@router.get("/posts/{slug}/chrome", response_model=PostChromeOut)
async def post_chrome(
    slug: str,
    request: Request,
    preview: bool = False,
    session: AsyncSession = _SESSION_DEP,
) -> PostChromeOut:
    """The chrome for ONE post (a child of `/blog`), resolved by slug.

    404s a post that does not exist, is not a child of `/blog`, or is a draft the caller may
    not preview — the same lifecycle gate core applies, so this route never leaks a draft's
    existence. On success the tags reflect the post itself (draft-visible under preview); the
    neighbour + related links are computed ONLY over the PUBLISHED timeline of a PUBLISHED
    `/blog` (obligation 2, `published_blog_id`) — a draft `/blog` embargoes the whole cluster,
    so prev/next/related come back empty while the post still renders its own tags.
    """
    include_drafts = (
        preview and (await authenticated_claims_or_none(request, session)) is not None
    )

    # Scope the lookup to the `/blog` pillar regardless of ITS status (blog_pillar_id), so a
    # post under a still-draft `/blog` is resolvable on an authenticated preview. The
    # published-parent obligation is applied below to the public queries only.
    pillar_id = await blog_pillar_id(session)
    if pillar_id is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    current = (
        await session.execute(
            select(Page).where(Page.parent_id == pillar_id, Page.slug == slug)
        )
    ).scalar_one_or_none()
    if current is None or (current.status != "published" and not include_drafts):
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    tags = [PostTagOut(slug=t.slug, name=t.name) for t in await post_tags(session, current.id)]

    # The post's lead image is the cover the author CHOSE (thumbnail, else hero), and nothing
    # else — BACKLOG-0254. It used to be the index card's full fallback chain, whose last rung
    # borrows the first image from the post's own body: right for a card shown elsewhere,
    # wrong on the post, where that picture is already a few hundred pixels below (one
    # photograph placed, two rendered). No authored cover → no lead image (honest-empty, PQ-5);
    # the index card keeps its fallback. Independent of `/blog`'s publish status.
    card_media_id, card_focal_x, card_focal_y = authored_cover(current)
    # BACKLOG-0204 — the cover's intrinsic pair, so the fold reserves the picture's real box
    # before it decodes. The SAME bounded lookup the page read's `media_dimensions` sidecar uses
    # (`core.media_dimensions`: parse-guarded, positive-only, one primary-key read), for the one
    # id THIS response already discloses — never a wider listing. No cover → no query.
    card_dims = (
        await media_dimensions_for(session, [card_media_id], limit=1) if card_media_id else {}
    )
    card_size = card_dims.get(card_media_id) if card_media_id else None
    card_width = card_size.width if card_size else None
    card_height = card_size.height if card_size else None
    card_alt = await image_alt(session, current, card_media_id)
    # BACKLOG-0342 — the cover's caption and credit, from the library like its alt.
    card_words = {f"card_{k}": v for k, v in (await media_credit(session, card_media_id)).items()}

    # Obligation 2 (Orly): neighbours + related come from a PUBLISHED `/blog` only. A draft /blog
    # (its seeded default) embargoes the cluster → empty nav + related, honest, no dead links.
    published_blog = await published_blog_id(session)
    if published_blog is None:
        return PostChromeOut(
            tags=tags,
            newer=None,
            older=None,
            related=[],
            card_media_id=card_media_id,
            card_focal_x=card_focal_x,
            card_focal_y=card_focal_y,
            card_width=card_width,
            card_height=card_height,
            card_alt=card_alt,
            **card_words,
        )

    newer, older = await adjacent_published_posts(session, published_blog, current)
    related = await related_published_posts(session, published_blog, current, RELATED_LIMIT)
    return PostChromeOut(
        tags=tags,
        newer=PostLinkOut(slug=newer.slug, title=newer.title) if newer else None,
        older=PostLinkOut(slug=older.slug, title=older.title) if older else None,
        related=[PostLinkOut(slug=p.slug, title=p.title) for p in related],
        card_media_id=card_media_id,
        card_focal_x=card_focal_x,
        card_focal_y=card_focal_y,
        card_width=card_width,
        card_height=card_height,
        card_alt=card_alt,
        **card_words,
    )
