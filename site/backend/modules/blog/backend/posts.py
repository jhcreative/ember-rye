"""Blog post query core — shared by both feed seams (BLOG-02a syndication, BLOG-05 module feed).

A blog "post" is a CORE child page of the `/blog` pillar (ADR-0010's one-page model) — no
`mod_blog_*` table (ADR-0040 `no-table`). Both the outbound tag-syndication provider
(`syndication.py`, `/rss/tag/{slug}`) and the internal module-feed provider (`feeds.py`, the
"choose from module" catalog) select published blog posts and map them to the well-known feed
record keys. This module holds the pieces they SHARE, so the security-critical draft filter
lives in ONE place (Orly — a draft-visibility invariant duplicated across two files can drift):

  - `published_blog_id` — obligation 2: the `/blog` PARENT must itself be published. If `/blog`
    is absent OR draft (its seeded DEFAULT state, BLOG-01), NO child is exposed. Single-sourced
    here; both providers gate on it.
  - `post_record` — one published post → the well-known feed keys (title / link / description /
    published_at / image_url), matching the shape `module_feeds`/`tag_syndication` + the RSS
    serializer expect (values XML-escaped downstream — trusted-by-render, nothing escaped here).

Each provider still applies obligation 1 (the POST must be `status == 'published'`) in its own
query — a single, clearly-commented `.where(Page.status == 'published')` clause next to the
records it selects — because the two selections differ (one adds a tag join, one does not).
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page, Tag, page_tags
from routers.pages import resolve_card_image

# Must match module.json `name` / the seed pillar's module_key ("blog"). Also the registry key
# for both the tag-syndication and module-feed providers.
MODULE_KEY = "blog"

# BACKLOG-0501 — the pillar is the top-level page that MOUNTS this module (`page_mode='module'`,
# `module_key='blog'`, ADR-0029), whatever its slug. It used to be found by the literal slug
# `blog`, so renaming it (HRH: `/blog` → `/portfolio`, a 200 and a 301) emptied the index, the
# feeds, the tag syndication and the Posts console with no error. The seed still names it `blog`
# (seed.py); the slug is the author's to change, and nothing here reads it as an identity.
_IS_PILLAR = (Page.page_mode == "module", Page.module_key == MODULE_KEY, Page.parent_id.is_(None))
# v1.1.6 review M-1: core refuses a second mount (409, migration 0069), but a database can still
# hold two (hand-made, or SQLite, which has no partial index). Every lookup reads the OLDEST
# mount, so a duplicate degrades to the original pillar instead of a MultipleResultsFound 500.
_FIRST_PILLAR = (Page.created_at, Page.id)

# BLOG-09 — the PUBLIC index serves a fixed, bounded window of posts per page (AC-09.05),
# not the whole child set. The bound keeps the crawlable URL space small AND keeps a served
# page well under the AEO token budget (AC-BLOG04.06 / PQ-1): a card is headline + date + link
# only (no body), so at ~40 tokens/card, 10 cards ≈ 400 tokens — an order of magnitude under
# the 10K page budget the client pager used to enforce. The frontend does NOT hardcode this:
# the endpoint RETURNS `page_size`, so the value lives in exactly one place (this constant).
BLOG_INDEX_PAGE_SIZE = 20  # BACKLOG-0448 (John, 2026-10-21): "20 posts per navigable page"


def post_record(
    post: Page,
    tag_names: list[str] | None = None,
    *,
    pillar_slug: str,
    site_galleries: Sequence[dict[str, object]],
) -> dict[str, object]:
    """One published post → a feed record with the well-known keys.

    `link` is the post's site-relative public URL — a post is a child of the pillar, so its route
    is `/{pillar_slug}/{slug}` (BACKLOG-0501: the pillar's CURRENT slug, never a literal `blog`),
    the hierarchical `/{parent}/{child}` shape `routers/tags.py` builds. The
    feed layer resolves the absolute origin (it holds the site URL; the backend does not).

    `published_at` reads the first-class `Page.published_at` column (BLOG-06) — the real
    publish date, set once on first publish and immune to later content edits — with a
    fallback to `created_at` when null (a published-but-unbackfilled row). It NEVER falls
    back to `updated_at`: that drifts on every edit and re-sorts the whole feed, the exact
    bug this column replaced.
    """
    rec: dict[str, object] = {
        "title": post.title,
        "link": f"/{pillar_slug}/{post.slug}",
        # meta_description is the page's SEO/AEO description sentence; None → honest empty string.
        "description": post.meta_description or "",
    }
    published_at = post.published_at or post.created_at
    if published_at is not None:
        rec["published_at"] = published_at.isoformat()
    # The post's CARD cover — the same chain every other card reads (ALBUM-02: thumbnail →
    # hero → rendered gallery → first image block), not a second one (BACKLOG-0266). It read
    # only the hero, and a migrated post keeps its cover in the thumbnail with the hero empty on
    # purpose (BACKLOG-0196), so every imported post was a grey card. A feed card may borrow
    # from the post body: it is shown where the body is not. No cover → no keys (PQ-5).
    # `site_galleries` is the caller's one per-feed load, never one query per post.
    # `/api/media/{id}` is the PUBLIC bare-uuid serve route; a pointer, not duplicated bytes.
    cover_id, _, _ = resolve_card_image(post, site_galleries)
    if cover_id:
        rec["image_url"] = f"/api/media/{cover_id}"
        # The id alongside the URL (BACKLOG-0070 / ADR-0083). Blog shipped originals for the
        # same reason providers did — a bare serve URL has no width parameter — and it is
        # fixed here rather than later because the alternative is every module that grows an
        # image surface inheriting the defect on arrival. Ecom's product template is next.
        rec["image_media_id"] = cover_id
    # The post's TAGS — blog's facet, the counterpart to the Providers module's regions and
    # services (John, 2026-08-10: "in providers module we look for locations and services; in
    # blog module we look for tags"). A feed card shows what an item IS, and for a post that
    # is its tags.
    #
    # Passed IN rather than read off `post.tags`: `page_tags` is a plain Core Table with no
    # `relationship()`, so touching it per post would be an N+1 on a path that runs for every
    # render of any page carrying the feed. `tags_for_pages` does it in one query.
    #
    # Joined, and omitted entirely when empty, for the same reasons as the providers side: a
    # record value is stringified at render, and an absent key is what lets `{{^tags}}` work.
    #
    # `tags_values` rides alongside (ADR-0084) — renderer-owned, hidden from the author's field
    # list, and what lets the default card print one chip per tag. Blog takes it in the same
    # release as providers so the two modules' cards do not diverge on the facet that is the
    # counterpart of the same decision.
    if tag_names:
        rec["tags"] = " · ".join(tag_names)
        rec["tags_values"] = list(tag_names)
    return rec


async def tags_for_pages(
    session: AsyncSession, page_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[str]]:
    """`page_id → [tag name]`, alphabetical, in ONE query. Empty in → empty out (no query)."""
    if not page_ids:
        return {}
    rows = await session.execute(
        select(page_tags.c.page_id, Tag.name)
        .join(Tag, Tag.id == page_tags.c.tag_id)
        .where(page_tags.c.page_id.in_(page_ids))
        .order_by(Tag.name)
    )
    out: dict[uuid.UUID, list[str]] = {}
    for page_id, name in rows.all():
        out.setdefault(page_id, []).append(name)
    return out


async def published_blog_id(session: AsyncSession) -> uuid.UUID | None:
    """The `/blog` pillar's id IFF it is published — else None (obligation 2, Orly, BP-6).

    Resolves the top-level `/blog` page WITH the `status == 'published'` filter, so a `/blog`
    that is absent (Blog not installed / pillar not seeded) OR draft (its seeded default)
    yields None — and every caller returns an empty feed. One query, one place; both the
    tag-syndication and module-feed providers gate on this so the draft-parent obligation
    cannot drift between them.
    """
    pillar = await published_blog_pillar(session)
    return pillar[0] if pillar is not None else None


async def published_blog_pillar(session: AsyncSession) -> tuple[uuid.UUID, str] | None:
    """The published pillar's `(id, slug)`, or None — `published_blog_id` plus the slug a post's
    link is built from (BACKLOG-0501). Same obligation 2: absent or draft → None."""
    row = (
        await session.execute(
            select(Page.id, Page.slug, Page.status)
            .where(*_IS_PILLAR)
            .order_by(*_FIRST_PILLAR)
            .limit(1)
        )
    ).one_or_none()
    # The same pillar every lookup reads, THEN its status: a published duplicate never stands
    # in for a draft original (M-1).
    return (row[0], row[1]) if row is not None and row[2] == "published" else None


async def recent_published_posts(
    session: AsyncSession, limit: int, tag_slug: str | None = None
) -> list[Page]:
    """Published child posts of a PUBLISHED `/blog`, newest-first, capped at `limit`.

    The BLOG-05 module-feed selection. `tag_slug` (BACKLOG-0513) narrows it to the posts that
    carry that one tag; None is the whole feed, exactly as before. Returns `[]` for every honest
    "nothing to show" case (no `/blog`, draft `/blog`, no published posts, no post with the tag)
    — a valid empty contribution, never a fake item. Obligation 2 is `published_blog_id`;
    obligation 1 lives in `_published_posts_select`, the same base the index windows over, so
    the tag join and the draft filter are the index's own and cannot drift from it.
    """
    blog_id = await published_blog_id(session)
    if blog_id is None:
        return []
    return list(
        (
            await session.execute(
                _published_posts_select(blog_id, _normalize_tag_slugs([tag_slug or ""]))
                # Order by the real publish date (BLOG-06), newest-first. published_at can
                # be null for a published-but-unbackfilled row, so created_at is the stable
                # secondary key (matches post_record's fallback) — never updated_at.
                .order_by(Page.published_at.desc().nullslast(), Page.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )


# ── BLOG-09 · scale surfaces ────────────────────────────────────────────────────────────────
# The public index (windowed) and the admin console (tags in one query). Named distinctly from
# BLOG-10's post-detail prev/next/related helpers so the two stories don't collide on this file.

# The blog index order: real publish date first (BLOG-06), newest-first; `created_at` breaks a
# null/equal publish date (matches post_record's fallback — never `updated_at`, which drifts on
# every edit and would re-window the whole list); `slug` is the FINAL tiebreak so an OFFSET
# window is a TOTAL order — no row can straddle two pages or vanish between them (the correctness
# hazard offset pagination has without a stable last key).
_INDEX_ORDER = (Page.published_at.desc().nullslast(), Page.created_at.desc(), Page.slug.asc())


def _normalize_tag_slugs(tag_slugs: list[str] | None) -> list[str]:
    """The requested tag slugs, cleaned: trimmed, empties dropped, de-duplicated (order kept).

    The public surface accepts REPEATED `?tag=a&tag=b` params (the additive/OR filter). A blank or
    duplicate value is meaningless to the filter, so it is stripped HERE — one place — before the
    query is built, so the count and the windowed slice can never disagree on WHICH slugs are in
    scope. An empty result means "no filter" (the unfiltered index).
    """
    if not tag_slugs:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for raw in tag_slugs:
        slug = (raw or "").strip()
        if slug and slug not in seen:
            seen.add(slug)
            out.append(slug)
    return out


def _published_posts_select(blog_id: uuid.UUID, tag_slugs: list[str]):
    """Base SELECT of the PUBLISHED child posts of a published `/blog`, optionally tag-filtered.

    Shared by the count and the windowed page so the two can never disagree on WHICH rows are in
    scope (Orly — a draft-visibility filter that differs between the total and the slice would
    mis-report `total`). Obligation 1 (`status == 'published'`) lives here; obligation 2 (a
    published `/blog`) is the caller's `published_blog_id` gate.

    ADDITIVE (OR) tag filter: when `tag_slugs` is non-empty, a post is included if it carries ANY
    of the selected tags (the union — `Tag.slug.in_(...)`), NOT all of them. A post carrying two of
    the selected tags matches the join twice, so `.distinct()` collapses it to ONE row — no post is
    counted or windowed twice (the correctness hazard of an OR join). `tag_slugs` is pre-normalized
    by the caller (trimmed, de-duped, empties dropped); an empty list means no filter.
    """
    stmt = select(Page).where(Page.parent_id == blog_id, Page.status == "published")
    if tag_slugs:
        # Narrow to posts carrying AT LEAST ONE selected tag — the additive index filter (OR/union).
        # `.distinct()` is load-bearing: a post with 2+ of the selected tags joins once per tag, so
        # without it that post would appear twice in the slice AND be double-counted in `total`.
        stmt = (
            stmt.join(page_tags, page_tags.c.page_id == Page.id)
            .join(Tag, Tag.id == page_tags.c.tag_id)
            .where(Tag.slug.in_(tag_slugs))
            .distinct()
        )
    return stmt


async def windowed_published_posts(
    session: AsyncSession, *, page: int, tag_slugs: list[str] | None = None
) -> tuple[list[Page], int, int]:
    """One bounded PAGE of the blog's published posts + the total + the clamped page number.

    Server-side windowing (AC-09.01): the caller (the SSR mount, or the client tag filter) gets
    only `BLOG_INDEX_PAGE_SIZE` posts, never the whole set. `total` is the full published count
    so the surface can render an honest `Page X of Y` + `rel=prev/next` without holding every row.

    Returns `([], 0, 1)` for every honest empty case — no `/blog`, a DRAFT `/blog` (obligation 2),
    or no published posts — so the public index degrades to "nothing published yet", never a 500.

    `page` is clamped into `[1, last_page]` HERE (a bad/absent/over-range page resolves to a real
    page), so the SSR slice and the client's `Page X of Y` agree without a second round-trip.
    OFFSET (not keyset) is deliberate — see the router endpoint for the rationale.
    """
    blog_id = await published_blog_id(session)
    if blog_id is None:
        return [], 0, 1
    base = _published_posts_select(blog_id, _normalize_tag_slugs(tag_slugs))
    total = (
        await session.execute(select(func.count()).select_from(base.subquery()))
    ).scalar_one()
    page_size = BLOG_INDEX_PAGE_SIZE
    last_page = max(1, (total + page_size - 1) // page_size)
    page = min(max(page, 1), last_page)
    rows: list[Page] = list(
        (
            await session.execute(
                base.order_by(*_INDEX_ORDER).limit(page_size).offset((page - 1) * page_size)
            )
        )
        .scalars()
        .all()
    )
    return rows, total, page


async def post_tag_counts(
    session: AsyncSession,
) -> list[tuple[str, str, str | None, int]]:
    """Every tag the blog's PUBLISHED posts carry → `(slug, name, description, count)`, most-used
    first. `description` (BACKLOG-0207) is the tag's own sentence, which the tag's collection
    view uses as its meta description; None when the tag has none.

    THE BLOG'S NAV VOCABULARY IS ITS OWN POSTS' TAGS, not the site's (BACKLOG-0199). The index
    used to render `GET /api/tags` — every tag on the site — so Rockstar's nav offered 26 chips
    including `home-shop` (a feed tag, zero posts) and every product tag. A tag no post carries
    cannot appear here by construction, which is a rule rather than an exclusion list someone
    has to maintain as the shop grows.

    One query, unfiltered by the reader's selection on purpose: the nav must show the same
    groups whichever one is active, or a filtered reader could not leave for another tag.
    Published-only and pillar-scoped — the same two obligations the window carries.
    """
    blog_id = await published_blog_id(session)
    if blog_id is None:
        return []
    rows = (
        await session.execute(
            select(
                Tag.slug, Tag.name, Tag.description, func.count(Page.id.distinct()).label("n")
            )
            .join(page_tags, page_tags.c.tag_id == Tag.id)
            .join(Page, Page.id == page_tags.c.page_id)
            .where(Page.parent_id == blog_id, Page.status == "published")
            .group_by(Tag.slug, Tag.name, Tag.description)
            .order_by(func.count(Page.id.distinct()).desc(), Tag.name)
        )
    ).all()
    return [(slug, name, description, int(n)) for slug, name, description, n in rows]


async def admin_post_rows(session: AsyncSession) -> list[tuple[Page, list[str]]]:
    """Every post under the pillar (ANY status) with its tag NAMES — for the Posts console.

    Kills the console N+1 (AC-09.03): the old path listed the pillar's children, then issued ONE
    detail request PER post for its tags. This is TWO queries total regardless of post count — the
    posts, then a single batched tag read for the whole set, grouped in memory.

    Editor scope (AC-09.04 is the ROUTE's job): this returns drafts too — the editor manages the
    whole lifecycle. Unlike the public index it does NOT gate on a published `/blog`: an operator
    edits posts under a still-draft pillar. Empty (`[]`) when there is no `/blog` pillar or it has
    no children.
    """
    blog_id = (
        await session.execute(
            select(Page.id).where(*_IS_PILLAR).order_by(*_FIRST_PILLAR).limit(1)
        )
    ).scalar_one_or_none()
    if blog_id is None:
        return []
    posts = list(
        (
            await session.execute(
                select(Page)
                .where(Page.parent_id == blog_id)
                # Newest first by the date the console SHOWS — publish, falling back to create,
                # the same coalesce the public index orders by (BACKLOG-0212 AC-1).
                .order_by(
                    func.coalesce(Page.published_at, Page.created_at).desc(), Page.slug.asc()
                )
            )
        )
        .scalars()
        .all()
    )
    if not posts:
        return []
    ids = [p.id for p in posts]
    tag_rows = (
        await session.execute(
            select(page_tags.c.page_id, Tag.name)
            .join(Tag, Tag.id == page_tags.c.tag_id)
            .where(page_tags.c.page_id.in_(ids))
            .order_by(Tag.name)
        )
    ).all()
    by_page: dict[uuid.UUID, list[str]] = {}
    for page_id, name in tag_rows:
        by_page.setdefault(page_id, []).append(name)
    return [(p, by_page.get(p.id, [])) for p in posts]


# ── BLOG-10 · post-detail chrome queries ─────────────────────────────────────────────
# NEW functions (deliberately NOT folded into BLOG-09's index windowing): the post PAGE
# needs point lookups — the two neighbours of ONE post, and its related-by-tag siblings —
# not a page-sized window. Named for what they return so a later reader never confuses them
# with `recent_published_posts` (the index/feed window). Both are BOUNDED (one row / a small
# cap) so the `pageBody` mount payload stays small (PQ-1, story note), and both are
# PUBLISHED-only (obligation 1) so a draft is never a neighbour or a related target — on any
# render, preview included (a draft has no place in the public timeline, AC-10.04/10.05).


async def adjacent_published_posts(
    session: AsyncSession, blog_id: uuid.UUID, current: Page
) -> tuple[Page | None, Page | None]:
    """`(newer, older)` — the PUBLISHED sibling posts adjacent to `current` (AC-10.04).

    The order key is `coalesce(published_at, created_at)` (BLOG-06's real publish date, the
    same key the index/feed sort by), paired with the page id as a deterministic tiebreak so
    "adjacent" is unambiguous even when two posts share a timestamp — a TOTAL order via a
    row-value comparison (`(key, id) > (cur_key, cur_id)`). `newer` is the nearest sibling
    ranked AFTER `current` (more recent); `older` the nearest BEFORE. Either is `None` at the
    end of the timeline, so the template renders no dead link (AC-10.04 — no dead links).

    Returns `(None, None)` when `current` is itself not published: a draft has no position in
    the published order to be adjacent to (a preview of a draft shows no prev/next — honest).
    """
    if current.status != "published":
        return None, None
    # coalesce(published_at, created_at): a published-but-unbackfilled row (null published_at)
    # sorts by created_at, matching post_record / recent_published_posts — never updated_at.
    key = func.coalesce(Page.published_at, Page.created_at)
    cur_key = current.published_at or current.created_at
    base = select(Page).where(
        Page.parent_id == blog_id,
        Page.status == "published",  # obligation 1 — a draft is never an adjacency target
        Page.id != current.id,
    )
    newer = (
        (
            await session.execute(
                base.where(tuple_(key, Page.id) > tuple_(cur_key, current.id))
                .order_by(key.asc(), Page.id.asc())
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    older = (
        (
            await session.execute(
                base.where(tuple_(key, Page.id) < tuple_(cur_key, current.id))
                .order_by(key.desc(), Page.id.desc())
                .limit(1)
            )
        )
        .scalars()
        .first()
    )
    return newer, older


async def related_published_posts(
    session: AsyncSession, blog_id: uuid.UUID, current: Page, limit: int
) -> list[Page]:
    """Other PUBLISHED sibling posts sharing ≥1 core tag with `current`, newest-first, capped.

    Excludes `current` itself; `group_by(Page.id)` collapses a sibling that shares several
    tags to one row (never a duplicate in the list). Returns `[]` — honest empty, the template
    renders no "Related" heading (AC-10.05) — when the post carries no tags, or no published
    sibling shares one. Published-only (obligation 1): a draft never surfaces as related, on
    any render. Bounded by `limit` so the mount payload stays small.
    """
    tag_ids: Sequence[uuid.UUID] = (
        (
            await session.execute(
                select(page_tags.c.tag_id).where(page_tags.c.page_id == current.id)
            )
        )
        .scalars()
        .all()
    )
    if not tag_ids:
        return []
    return list(
        (
            await session.execute(
                select(Page)
                .join(page_tags, page_tags.c.page_id == Page.id)
                .where(
                    page_tags.c.tag_id.in_(tag_ids),
                    Page.parent_id == blog_id,
                    Page.status == "published",  # obligation 1 — a draft is never related
                    Page.id != current.id,
                )
                .group_by(Page.id)
                .order_by(Page.published_at.desc().nullslast(), Page.created_at.desc())
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )


async def post_tags(session: AsyncSession, page_id: uuid.UUID) -> list[Tag]:
    """The core Tags on one post, name-ordered — the post's own tag chips (AC-10.03).

    A plain read of the page↔tag join; NOT status-gated (a page's own tags are shown whatever
    its status — the draft-visibility gate is on the POST, applied by the caller before this).
    """
    return list(
        (
            await session.execute(
                select(Tag)
                .join(page_tags, page_tags.c.tag_id == Tag.id)
                .where(page_tags.c.page_id == page_id)
                .order_by(Tag.name)
            )
        )
        .scalars()
        .all()
    )


async def blog_pillar_id(session: AsyncSession) -> uuid.UUID | None:
    """The `/blog` pillar's id REGARDLESS of status — to SCOPE a child-post lookup.

    Distinct from `published_blog_id` (which gates on `status == 'published'`, obligation 2):
    resolving a post to render its chrome must work under an authenticated DRAFT preview, where
    `/blog` itself may still be draft. The published-parent obligation is applied SEPARATELY to
    the public neighbour/related queries (they take `published_blog_id`), never to this scope.
    """
    return (
        await session.execute(
            select(Page.id).where(*_IS_PILLAR).order_by(*_FIRST_PILLAR).limit(1)
        )
    ).scalar_one_or_none()
