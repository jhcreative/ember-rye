"""Whole-blog outbound feed endpoint (BLOG-08, ADR-0034) — the site-wide "all posts" feed.

The companion to the per-tag `/rss/tag/{slug}` seam: where that aggregates every module's
items placed in ONE core tag, this returns EVERY published post under the `/blog` pillar,
newest-first — the baseline "subscribe to the blog" feed (and the DropInBlog-migration
continuity need: old-feed subscribers get a site-wide feed again).

SHAPE MIRRORS THE PER-TAG FEED. Like `routers/integrations.py:tag_feed`, this is a PUBLIC,
data-only endpoint returning the honest-status `FeedData` envelope of open field-map records
(the well-known feed keys — title / link / description / published_at / image_url). The
frontend `/rss/blog` resource route fetches this same-origin JSON and serializes RSS 2.0 via
the core `buildRss` serializer (values XML-escaped there — trusted-by-render, nothing escaped
here). No fetch, no cache, no SSRF: a direct in-process DB read (ADR-0034 §3).

WHY A MODULE ENDPOINT (not a core `/api/feeds/*` route): the whole-blog feed is inherently
blog-specific (all children of the `/blog` pillar), unlike the core-generic tag seam. It is
therefore additive and module-owned — a non-blog instance never mounts this router, so it has
no `/api/modules/blog/feed` at all (an honest 404 the frontend route degrades to a 404 on).

DRAFT SAFETY (Orly, BP-6 — non-negotiable). Inherited wholesale from the shared query core
(`posts.py`, single-sourced with the tag + module-feed seams):
  - obligation 2 — the `/blog` PARENT must be published (a draft/absent pillar → empty feed);
  - obligation 1 — each POST must be published (a draft post never reaches the public feed).
`blog_recent_records` applies both, so an anonymous caller can never see a draft. There is no
preview/editor path here: this is a PUBLIC feed and only ever serves published content.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import get_session
from core.integrations.base import MAX_ITEMS_PER_FEED
from core.integrations.static import fields_from_records
from schemas.feeds import FeedData

from .feeds import blog_recent_records

# No prefix — `router.py` includes this under the module's `/api/modules/blog` mount, so the
# path is `/api/modules/blog/feed`. Public (no auth dependency), exactly like the per-tag feed:
# the published-only query IS the security boundary, not an auth gate.
feed_router = APIRouter(tags=["blog"])

_SESSION_DEP = Depends(get_session, scope="function")


@feed_router.get(
    "/feed",
    response_model=FeedData,
    summary="Public: the whole-blog syndication feed — every published post, newest-first.",
)
async def blog_feed(session: AsyncSession = _SESSION_DEP) -> FeedData:
    """Public — every published post under a PUBLISHED `/blog`, newest-first by `published_at`
    (BLOG-06), capped at `MAX_ITEMS_PER_FEED`. Draft-safe via the shared query core, and honest:
    zero posts (or a draft/absent `/blog`) → a valid EMPTY `FeedData` (status 'empty', HTTP 200),
    never a 404 or a fabricated item (AC-08.05, PQ-5). The frontend `/rss/blog` route serializes
    this into RSS 2.0."""
    records = await blog_recent_records(session, MAX_ITEMS_PER_FEED)
    return FeedData(
        name="blog",
        status="ok" if records else "empty",
        items=records,
        fetched_at=datetime.now(UTC),
        fields=fields_from_records(records),
        aggregate=None,
    )
