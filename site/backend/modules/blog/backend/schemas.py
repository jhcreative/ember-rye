"""Blog module API schemas (BLOG-09) — the wire shapes for the two scale endpoints.

Blog is a NO-TABLE module (ADR-0039): a post is a CORE child page, so these schemas
describe PROJECTIONS of core `Page` rows, not a module-owned table. They are the contract
the module frontend (`blog-api.ts`) hand-declares its wire types against — the module
posture (a vendored module stays free of the core generated types).

Two surfaces, two audiences:
  - `BlogIndexPage`  — PUBLIC, published-only, windowed. The server-side replacement for
    shipping the whole child set to the mount (AC-09.01). No author, no body — the same
    slim, email-free projection the SSR index has always rendered (Orly B-5, PQ-1).
  - `BlogAdminPostList` — EDITOR-gated, every status, tags in ONE response (AC-09.03/04).
    Kills the console N+1 (one detail request per post for its tags).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class BlogIndexItem(BaseModel):
    """One published post as the public index card needs it — headline + url parts + dates.

    Deliberately slim: NEVER a body (token budget, PQ-1) and NEVER the author (Orly B-5).
    Matches the frontend `IndexPost`/`ModuleChildPage` shape the mount used to project from
    the full child set — so switching to the windowed endpoint changes WHERE the list comes
    from, not what a card carries.
    """

    slug: str = Field(..., description="The post's slug — the /{pillar}/{slug} url tail.")
    title: str = Field(..., description="The post headline.")
    # The real publish date (BLOG-06) — what the card DISPLAYS. The index sorts by this too,
    # so the shown date and the sort order agree. Null on a published-but-unbackfilled row;
    # the card falls back to created_at (never updated_at, which drifts on every edit — the
    # DropInBlog-migration hazard BLOG-06 exists to kill, here on the index card too).
    published_at: datetime | None = Field(
        None,
        description=(
            "ISO-8601 publish time (BLOG-06); the displayed + sort date. Null → created_at."
        ),
    )
    created_at: datetime = Field(
        ...,
        description="ISO-8601 create time (fallback when unpublished-backfilled).",
    )
    updated_at: datetime = Field(..., description="ISO-8601 last-edit time (dateModified).")
    # The ALBUM-02 EFFECTIVE card cover (thumbnail → hero → gallery → block → null), computed by
    # REUSING core's `resolve_card_image` (routers.pages) — the same resolver the album pillar
    # grid uses, so the blog index card and the album grid pick identically. Feeds the generic
    # `ModuleChildPage.cardMediaId` the mount projects (module-only supply; the seam is
    # core-generic).
    # Null when the post resolved no cover → the frontend renders its typographic card, never a
    # broken image. Uniformly UUID-shaped-or-null (`_valid_card_id` guards every fallback rung).
    card_media_id: str | None = Field(
        None,
        description=(
            "ALBUM-02 effective card cover media id (thumbnail→hero→gallery→block→null)."
        ),
    )
    card_focal_x: float | None = Field(
        None, description="Cover focal X (0..1), or null to auto-centre the 4:5 crop."
    )
    card_focal_y: float | None = Field(
        None, description="Cover focal Y (0..1), or null to auto-centre the 4:5 crop."
    )


class BlogNavTag(BaseModel):
    """One tag the blog's own posts carry, with how many carry it (BACKLOG-0199)."""

    model_config = ConfigDict(extra="forbid")

    slug: str
    name: str
    # BACKLOG-0207 — the tag's own sentence, for its collection view's meta description.
    description: str | None = None
    count: int = Field(..., ge=1)


class BlogIndexPage(BaseModel):
    """A windowed slice of the blog's PUBLISHED posts + the total, for server-side paging.

    `total` is the full published count (NOT the slice length) so the client can render an
    honest `Page X of Y` and the correct `rel=prev/next` without ever holding the whole set
    (AC-09.01/05). `page`/`page_size` echo the applied window (the backend owns and clamps
    the page size — a bounded, crawl-budget-safe URL space, AC-09.05).
    """

    items: list[BlogIndexItem] = Field(..., description="This page's posts, newest-first.")
    total: int = Field(..., ge=0, description="Total PUBLISHED posts across all pages.")
    page: int = Field(..., ge=1, description="The 1-based page actually served (clamped).")
    page_size: int = Field(..., ge=1, description="Bounded posts-per-page the window applied.")
    nav_tags: list[BlogNavTag] = Field(
        default_factory=list,
        description=(
            "The tags THIS BLOG's published posts carry, most-used first — the index's tag "
            "nav vocabulary (BACKLOG-0199). Never the site vocabulary: a feed or product tag "
            "carries no posts and so cannot appear. Same list whichever tag is active."
        ),
    )


class BlogAdminPostRow(BaseModel):
    """One post row for the Posts console — title · date · status · tags, in ONE payload.

    `status` is included (unlike the public item): the editor manages DRAFTS, so the list
    returns every status (AC-09.04 keeps this behind the editor gate). `tags` are the post's
    tag NAMES, resolved in a single batched query for the whole list — the fix for the
    per-post N+1 the console had (AC-09.03).
    """

    page_id: uuid.UUID = Field(..., description="The post's core page UUID (row key).")
    slug: str = Field(..., description="The post's slug (the editor route tail).")
    title: str = Field(..., description="The post title.")
    status: str = Field(..., description="'draft' | 'published'.")
    created_at: datetime = Field(
        ...,
        description="ISO-8601 create time. The fallback for `published_at` on a draft or an "
        "unbackfilled row; not itself the console's Date column.",
    )
    published_at: datetime | None = Field(
        None,
        description=(
            "ISO-8601 first-publish time, or null for a draft / a published-but-unbackfilled "
            "row. This is the console's Date column. It is STABLE: core sets it once on the "
            "first draft->published transition and never re-stamps it (pages.py — a republish "
            "leaves it, and a plain Save omits status so it is never touched), which is what "
            "makes it the honest date for a list. `created_at` is the fallback when it is null."
        ),
    )
    tags: list[str] = Field(..., description="The post's tag names, ordered by name.")
    # BACKLOG-0212 AC-6 — the console's thumbnail. The SAME effective cover the public index card
    # shows (`resolve_card_image`: thumbnail → hero → gallery → block → null), so the list and the
    # site never disagree about what a post looks like.
    card_media_id: str | None = Field(
        None, description="Effective cover media id (thumbnail→hero→gallery→block), or null."
    )
    card_focal_x: float | None = Field(None, description="Cover focal X (0..1), or null.")
    card_focal_y: float | None = Field(None, description="Cover focal Y (0..1), or null.")


class BlogAdminPostList(BaseModel):
    """Every post under the pillar, with tags — the console's whole dataset in one response."""

    items: list[BlogAdminPostRow] = Field(..., description="All posts (any status), newest-first.")
