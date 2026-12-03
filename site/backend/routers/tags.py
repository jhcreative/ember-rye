"""Tag CRUD endpoints — /api/tags* (UPM-02 / ADR-0010 §4).

  GET    /api/tags          — public list with usage_count (the ≥3 gate's input)
  POST   /api/tags          — admin create
  PUT    /api/tags/{slug}   — admin update (name + color + description + feature_layout;
                               slug immutable)
  DELETE /api/tags/{slug}   — admin delete (detaches via the join; pages survive)

ORM-only. Tag slug is globally unique (`tags_slug_key`) — enforced at the DB AND
pre-checked at the app layer for a friendly 422. usage_count is a single grouped
aggregate (no N+1). Deletes clear join rows explicitly (the page_tags CASCADE is
the prod backstop; SQLite does not enforce FKs by default, so the explicit
cleanup keeps both paths honest).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, status
from sqlalchemy import case, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from core.auth import require_editor
from core.db import get_session
from core.errors import AppError
from models import Page, Tag, page_tags
from schemas.tags import (
    TagBrief,
    TagCreate,
    TagErrorResponse,
    TagPageItem,
    TagPagesResponse,
    TagRead,
    TagUpdate,
    variant_of,
)

# Tag-hub minimum: a tag's page only renders once it has at least this many
# tagged pages — below it the hub 404s (the frontend asks the redirect map, then
# renders an honest 404 — BACKLOG-0202; it used to 302 → home, UPM-06). Set to 1
# to start (any used tag gets a hub); the original UPM-06 proposal was 3 (avoid
# thin pages). One named constant so the threshold is trivial to change and to
# assert in tests.
TAG_HUB_MIN_PAGES = 1

router = APIRouter(prefix="/api/tags", tags=["tags"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

_401_DOC = {"model": TagErrorResponse, "description": "Admin authentication required."}
_404_DOC = {"model": TagErrorResponse, "description": "No tag with the given slug."}
_422_DOC = {
    "model": TagErrorResponse,
    "description": "Validation failure (shape or duplicate slug).",
}


def _raise_422() -> None:
    raise AppError("VALIDATION_ERROR", status=status.HTTP_422_UNPROCESSABLE_CONTENT)


async def _tag_or_404(session: AsyncSession, slug: str) -> Tag:
    tag = (
        await session.execute(select(Tag).where(Tag.slug == slug))
    ).scalar_one_or_none()
    if tag is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return tag


def _to_read(tag: Tag, usage_count: int, published_count: int) -> TagRead:
    return TagRead(
        id=tag.id,
        slug=tag.slug,
        name=tag.name,
        color=tag.color,
        description=tag.description,
        # BACKLOG-0403 — NULL (never set, ADR-0109) reads as off: the API speaks a bool.
        feature_layout=bool(tag.feature_layout),
        # BACKLOG-0503 — NULL (never set) reads as ON; only an explicit false turns it off.
        feature_lightbox=tag.feature_lightbox is not False,
        feature_variant=variant_of(tag),  # BACKLOG-0505: NULL (or unknown) reads text-led
        usage_count=usage_count,
        published_count=published_count,
        created_at=tag.created_at,
        updated_at=tag.updated_at,
    )


@router.get(
    "",
    response_model=list[TagRead],
    summary="List all tags with usage counts.",
)
async def list_tags(session: AsyncSession = _SESSION_DEP) -> list[TagRead]:
    """Public list with usage_count — AC-UPM02.03.

    One grouped aggregate (LEFT JOIN page_tags, then Page for the status filter) — no
    N+1. `usage_count` counts ALL tagged pages; `published_count` counts only published
    ones (the honest public-reachable number the Tags block chip shows — PQ-5). The
    published tally is a portable `SUM(CASE …)` (works on both Postgres and the SQLite
    test DB) rather than a FILTER clause. Ordered by name.
    """
    # BACKLOG-0538 (Cesar's review): reachable means published AND under no parent or a
    # published one, the hub's own rule, so the chip never counts a page the hub leaves out.
    parent = aliased(Page)
    reachable = (Page.status == "published") & (
        Page.parent_id.is_(None) | (parent.status == "published")
    )
    published_count = func.coalesce(func.sum(case((reachable, 1), else_=0)), 0)
    stmt = (
        select(Tag, func.count(page_tags.c.page_id), published_count)
        .outerjoin(page_tags, page_tags.c.tag_id == Tag.id)
        .outerjoin(Page, Page.id == page_tags.c.page_id)
        .outerjoin(parent, parent.id == Page.parent_id)
        .group_by(Tag.id)
        .order_by(Tag.name)
    )
    rows = (await session.execute(stmt)).all()
    return [_to_read(tag, count, published) for tag, count, published in rows]


@router.post(
    "",
    response_model=TagRead,
    status_code=status.HTTP_201_CREATED,
    responses={401: _401_DOC, 422: _422_DOC},
    summary="Create a tag.",
)
async def create_tag(
    body: TagCreate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> TagRead:
    """Admin create — AC-UPM02.04. Slug shape is schema-validated; global
    uniqueness is pre-checked here (and backstopped by `tags_slug_key`)."""
    exists = (
        await session.execute(select(Tag.id).where(Tag.slug == body.slug))
    ).scalar_one_or_none()
    if exists is not None:
        _raise_422()

    tag = Tag(
        slug=body.slug,
        name=body.name,
        color=body.color,
        description=body.description,
        feature_layout=body.feature_layout,
        feature_lightbox=body.feature_lightbox,
        feature_variant=body.feature_variant,
    )
    session.add(tag)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        _raise_422()
    await session.refresh(tag)
    return _to_read(tag, usage_count=0, published_count=0)


@router.put(
    "/{slug}",
    response_model=TagRead,
    responses={401: _401_DOC, 404: _404_DOC},
    summary="Update a tag's name and color (slug is immutable).",
)
async def update_tag(
    slug: str,
    body: TagUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> TagRead:
    """Admin update — AC-UPM02.05. Slug immutable (it's the /tag/{slug} URL)."""
    tag = await _tag_or_404(session, slug)
    tag.name = body.name
    tag.color = body.color
    # BACKLOG-0207 — omitted: left alone (see TagUpdate); sent, even as null: set.
    if "description" in body.model_fields_set:
        tag.description = body.description
    # BACKLOG-0403 — the feature-layout flag, the same PATCH-like rule as description.
    if "feature_layout" in body.model_fields_set:
        tag.feature_layout = body.feature_layout
    if "feature_lightbox" in body.model_fields_set:  # BACKLOG-0503, the same rule
        tag.feature_lightbox = body.feature_lightbox
    if "feature_variant" in body.model_fields_set:  # BACKLOG-0505, the same rule
        tag.feature_variant = body.feature_variant
    await session.flush()
    await session.refresh(tag)
    count, published = (
        await session.execute(
            select(
                func.count(page_tags.c.page_id),
                func.coalesce(func.sum(case((Page.status == "published", 1), else_=0)), 0),
            )
            .select_from(page_tags)
            .outerjoin(Page, Page.id == page_tags.c.page_id)
            .where(page_tags.c.tag_id == tag.id)
        )
    ).one()
    return _to_read(tag, usage_count=count, published_count=published)


@router.delete(
    "/{slug}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={401: _401_DOC, 404: _404_DOC},
    summary="Delete a tag. Detaches it from pages; pages are not deleted.",
)
async def delete_tag(
    slug: str,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    """Admin delete — AC-UPM02.06.

    Explicitly clears the join rows first (the FK CASCADE is the prod backstop;
    SQLite doesn't enforce FKs by default), then deletes the tag. Pages survive.
    """
    tag = await _tag_or_404(session, slug)
    await session.execute(delete(page_tags).where(page_tags.c.tag_id == tag.id))
    await session.delete(tag)


@router.get(
    "/{slug}/pages",
    response_model=TagPagesResponse,
    responses={404: _404_DOC},
    summary="List the pages carrying a tag (public) — powers the tag hub.",
)
async def get_tag_pages(
    slug: str, session: AsyncSession = _SESSION_DEP
) -> TagPagesResponse:
    """Public — the tag plus its PUBLISHED pages, each with a hierarchical URL.

    Powers the `/tag/{slug}` hub (TaggedPages component) and the round-trip from
    the home-page tag list. 404 if the tag doesn't exist. Pages are ordered
    most-recently-updated first. Parent slugs are resolved in one query (no N+1)
    so children get their `/parent/child` URL.

    BACKLOG-0203 — the same parent query also carries the parent's `module_key`,
    returned on each item as `parent_module_key`. The frontend's tag route uses it to
    decide whether this hub is a DUPLICATE of a module's own tag collection (every page
    a child of one blog pillar → the hub 301s to `/{pillar}?tag={slug}`, Madi's ruling
    in BACKLOG-0199 AC-5). The backend states the fact and names no module; which module
    keys own a tag collection is the frontend registry's to say, because that is where
    a module declares its public surfaces (ADR-0029 / ADR-0047).

    Draft exclusion (SEC — 2026-07-16 disclosure fix): this endpoint is a purely
    PUBLIC discovery surface — the `/tag/{slug}` hub a visitor lands on — so it
    returns ONLY `status == 'published'` pages, unconditionally, for every caller.
    It is deliberately NOT auth-aware like `list_pages` (pages.py): that endpoint
    doubles as the EDITOR's page-list dashboard, which legitimately needs drafts;
    the tag hub has no admin-dashboard role, so threading auth in would add a draft-
    exposure surface with no workflow that needs it. An editor previewing a draft
    reaches it by its real URL (`get_page`, which IS auth-aware), never through this
    aggregate. Under-exposing a draft here is safe; over-exposing was the bug.

    The filter is applied to the QUERY, before the TAG_HUB_MIN_PAGES threshold below,
    so the threshold counts only published pages — a hub of 2 published + 1 draft
    must not clear a threshold of 3 while showing 2, and a purely-draft tag must fall
    below the threshold (404), not render empty at it. ADR-0028 does NOT cover this:
    that ADR accepts *authenticated* author-tier draft visibility ("colleagues on the
    same site"), never anonymous public visibility, which is what this leaked.
    """
    tag = await _tag_or_404(session, slug)
    # BACKLOG-0538 — the parent is joined here, as PUBLISHED, alongside the page's own filter.
    # A published child under a draft pillar is unreachable (its URL 404s, the page list
    # omits it), and listing it would publish the draft pillar's slug. In the query, not
    # after it, for the same reason as the status filter: the threshold counts only pages a
    # visitor can open. The parent's slug and `module_key` (BACKLOG-0203) ride the same join,
    # so the hub stays one query however many pages carry the tag.
    parent = aliased(Page)
    rows = (
        await session.execute(
            select(Page.slug, Page.title, parent.slug, parent.module_key)
            .join(page_tags, page_tags.c.page_id == Page.id)
            .outerjoin(parent, parent.id == Page.parent_id)
            .where(page_tags.c.tag_id == tag.id)
            # Public surface: published pages only. Applied HERE (not after the
            # count) so the threshold below sees the published tally, never the
            # draft-inflated one.
            .where(Page.status == "published")
            .where(or_(Page.parent_id.is_(None), parent.status == "published"))
            .order_by(Page.updated_at.desc())
        )
    ).all()

    # Tag-hub threshold (server-side authoritative), evaluated on the PUBLISHED set.
    # Below it, the hub does not exist → 404; the frontend asks the redirect map for
    # the path and otherwise renders an honest 404 (BACKLOG-0202 — never a 302 → home,
    # AC-UPM03.04). Unknown tags already 404'd above, and a tag whose only pages are
    # drafts, or sit under a draft parent, also falls here — all collapse to the same
    # visitor result.
    if len(rows) < TAG_HUB_MIN_PAGES:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    items = [
        TagPageItem(
            slug=page_slug,
            title=title,
            parent_slug=parent_slug,
            parent_module_key=parent_module_key if parent_slug is not None else None,
            url=f"/{parent_slug}/{page_slug}" if parent_slug is not None else f"/{page_slug}",
        )
        for page_slug, title, parent_slug, parent_module_key in rows
    ]

    return TagPagesResponse(
        tag=TagBrief(
            slug=tag.slug,
            name=tag.name,
            color=tag.color,
            feature_layout=bool(tag.feature_layout),
            feature_lightbox=tag.feature_lightbox is not False,
            feature_variant=variant_of(tag),
        ),
        pages=items,
    )
