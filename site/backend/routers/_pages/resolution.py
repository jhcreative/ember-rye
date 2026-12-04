"""Resolving pages and projecting them for a response: the address resolvers, the list item,
tags, the byline, `_to_read`, and the parent checks.

Moved verbatim out of `routers/pages.py` (BACKLOG-0233); behaviour unchanged."""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from typing import cast, get_args

from fastapi import status
from sqlalchemy import Select, asc, delete, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.hero_preview import page_preview
from core.image_alt import image_alt
from core.media_dimensions import media_dimensions_for
from core.media_meta import media_credit
from models import Page, SiteSettings, Tag, User, page_tags
from routers._pages._common import _block_adapter, _raise_422
from routers._pages.author_page import author_page_path
from routers._pages.card_image import _valid_card_id, load_site_galleries, resolve_card_image
from schemas.blocks import MAX_BLOCKS_PER_PAGE, ContentMode, ImageBlock, SectionBlock
from schemas.feeds import validate_feed_binding
from schemas.galleries import GalleryBinding
from schemas.hero import HeroText
from schemas.page_cards import CardAspect
from schemas.pages import (
    HeroLayout,
    PageLayout,
    PageListItem,
    PageMode,
    PageNavArea,
    PageRead,
    PageStatus,
    PublicAuthorName,
)
from schemas.structured_data import structured_data_adapter
from schemas.tags import TagBrief, variant_of


async def _toplevel_or_404(
    session: AsyncSession, slug: str, *, include_drafts: bool
) -> Page:
    """Resolve a top-level page (parent_id IS NULL) by slug, or 404.

    A bare `/{slug}` addresses top-level pages only; a child slug does not resolve
    here (it lives under its parent's path). Top-level slugs are unique, so this is
    unambiguous. For the public (`include_drafts=False`), a draft page 404s.
    """
    stmt = select(Page).where(Page.slug == slug, Page.parent_id.is_(None))
    if not include_drafts:
        stmt = stmt.where(Page.status == "published")
    page = (await session.execute(stmt)).scalar_one_or_none()
    if page is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return page


async def _child_or_404(
    session: AsyncSession, parent_slug: str, child_slug: str, *, include_drafts: bool
) -> Page:
    """Resolve a child page by its hierarchical path, or 404.

    The parent must be a real top-level page and the child must sit directly under
    it. Any miss (unknown parent, parent-not-top-level, child-not-under-parent)
    collapses to 404. For the public (`include_drafts=False`) BOTH parent and child
    must be published — a draft anywhere on the path collapses to the same 404.
    """
    parent_stmt = select(Page.id).where(
        Page.slug == parent_slug, Page.parent_id.is_(None)
    )
    if not include_drafts:
        parent_stmt = parent_stmt.where(Page.status == "published")
    parent_id = (await session.execute(parent_stmt)).scalar_one_or_none()
    if parent_id is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    child_stmt = select(Page).where(Page.slug == child_slug, Page.parent_id == parent_id)
    if not include_drafts:
        child_stmt = child_stmt.where(Page.status == "published")
    child = (await session.execute(child_stmt)).scalar_one_or_none()
    if child is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return child


def _ordered_select(include_drafts: bool, *, author_scope: str | None = None) -> Select[Page]:
    """Canonical list-ordering SELECT — home first, then sort_order, then created_at.

    Flat order across the whole table; the frontend groups by `parent_slug` and
    orders each group by `sort_order`. When `include_drafts` is False, drafts are
    excluded (public visibility). `author_scope` (ADR-0027) restricts the result
    to pages authored by that email — set by the caller only when the requester
    is `author`-tier; every other role passes `None` and sees everything, home
    included (home has no meaningful "owner" for this purpose).
    """
    stmt = select(Page)
    if not include_drafts:
        stmt = stmt.where(Page.status == "published")
    if author_scope is not None:
        stmt = stmt.where(Page.author == author_scope)
    return stmt.order_by(
        Page.is_home.desc(), asc(Page.sort_order), asc(Page.created_at)
    )


async def _children_of(
    session: AsyncSession, parent_id: uuid.UUID, *, include_drafts: bool
) -> list[Page]:
    stmt = select(Page).where(Page.parent_id == parent_id)
    if not include_drafts:
        stmt = stmt.where(Page.status == "published")
    stmt = stmt.order_by(asc(Page.sort_order), asc(Page.created_at))
    return list((await session.execute(stmt)).scalars().all())


def _list_item(
    page: Page,
    parent_slug: str | None,
    *,
    resolve_card: bool = False,
    site_galleries: Sequence[dict[str, object]] = (),
) -> PageListItem:
    """ORM row → PageListItem, with parent_slug resolved by the caller.

    `parent_slug` is not an ORM attribute (the table stores `parent_id`), so the
    caller supplies it. We construct the schema explicitly rather than via
    `model_validate` + mutate, to avoid depending on from_attributes' handling of
    the absent attribute.

    `resolve_card` (ALBUM-02) computes the effective card cover (thumbnail → hero →
    gallery → block): set for a pillar's children, and for the flat list only when the
    caller asks (`GET /api/pages?covers=true`, the Workbench page list — ADR-0105), so the
    public nav and the sitemap pay nothing for a cover they never render.
    """
    card_media_id, card_focal_x, card_focal_y = (
        resolve_card_image(page, site_galleries) if resolve_card else (None, None, None)
    )
    return PageListItem(
        id=page.id,
        slug=page.slug,
        title=page.title,
        parent_slug=parent_slug,
        sort_order=page.sort_order,
        is_home=page.is_home,
        status=cast(PageStatus, page.status),
        # page_mode/module_key ride in the slim list so the nav/resolver can tell a
        # module-mount page from a content page without a second fetch (ADR-0029 §1).
        # Omitting them here let both silently fall back to the schema defaults
        # ('navigation'/None) — every module page mis-listed as navigation.
        page_mode=cast(PageMode, page.page_mode),
        module_key=page.module_key,
        # nav_area (FOOTERNAV) rides in the slim list so the header nav filters to
        # pillars, the footer nav selects its own set, and the editor badges the
        # placement column — all from the one /api/pages fetch.
        nav_area=cast(PageNavArea, page.nav_area),
        # meta_description — the authored sentence. Rides the slim list so a pillar's
        # child card can carry a summary under its title (the grid is that section's
        # secondary navigation). Unconditional: it is one already-loaded column, so
        # gating it behind resolve_card would buy nothing and give the flat list a
        # second shape to reason about.
        meta_description=page.meta_description,
        # thumbnail (ALBUM-01) — the AUTHORED cover; rides the slim list for the editor.
        thumbnail_media_id=page.thumbnail_media_id,
        thumbnail_focal_x=page.thumbnail_focal_x,
        thumbnail_focal_y=page.thumbnail_focal_y,
        # card_* (ALBUM-02) — the EFFECTIVE cover the grid renders (fallback-resolved),
        # computed only when resolve_card=True (a pillar's children; ?covers=true).
        card_media_id=card_media_id,
        card_focal_x=card_focal_x,
        card_focal_y=card_focal_y,
        created_at=page.created_at,
        updated_at=page.updated_at,
    )


async def _tags_of(session: AsyncSession, page_id: uuid.UUID) -> list[TagBrief]:
    """The page's tags as slim briefs, ordered by name (UPM-02).

    BACKLOG-0403 — each brief carries `feature_layout` (NULL → false): the public post render
    and the editor's Content tab both decide the feature template from these briefs, so the
    author sees the template the reader will.
    """
    stmt = (
        select(Tag)
        .join(page_tags, page_tags.c.tag_id == Tag.id)
        .where(page_tags.c.page_id == page_id)
        .order_by(Tag.name)
    )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        TagBrief(
            slug=t.slug,
            name=t.name,
            color=t.color,
            feature_layout=bool(t.feature_layout),
            feature_lightbox=t.feature_lightbox is not False,  # BACKLOG-0503: NULL is on
            feature_variant=variant_of(t),  # BACKLOG-0505: NULL is text-led
        )
        for t in rows
    ]


async def _reconcile_tags(session: AsyncSession, page_id: uuid.UUID, tag_slugs: list[str]) -> None:
    """Set-reconcile a page's tags to exactly `tag_slugs` (UPM-02 AC-UPM02.07).

    The array is the full desired set, not a delta. Unknown slug → 422. We clear
    the existing join rows and insert the desired set — simple and correct at a
    page's tag-count scale (no diffing needed). De-duped via a set so a repeated
    slug in the body is harmless.
    """
    wanted = list(dict.fromkeys(tag_slugs))  # de-dupe, preserve order
    if not wanted:
        await session.execute(delete(page_tags).where(page_tags.c.page_id == page_id))
        return
    found = {
        slug: tid
        for tid, slug in (
            await session.execute(select(Tag.id, Tag.slug).where(Tag.slug.in_(wanted)))
        ).all()
    }
    if set(found) != set(wanted):
        _raise_422()  # at least one slug names no existing tag
    await session.execute(delete(page_tags).where(page_tags.c.page_id == page_id))
    for tid in found.values():
        await session.execute(insert(page_tags).values(page_id=page_id, tag_id=tid))


async def _author_display_name_of(
    session: AsyncSession, author_email: str | None
) -> PublicAuthorName | None:
    """Resolve a page's author (a LOGIN EMAIL) to an email-free display-name projection.

    Returns the authoring operator's `{first_name, last_name}` — or None when the page
    has no author, the author's `User` row is gone, or that row carries no usable name
    (both fields blank). None is the honest "no name" signal the frontend byline turns
    into the site/Organization fallback (BLOG-07 AC-07.02) — never an id, never an email.

    SECURITY (pedagogical — this is the no-email boundary, Orly B-5; PII to the open web):
    `author_email` is `Page.author`, the operator's login email. It is used HERE ONLY as
    a lookup key in the WHERE clause; the SELECT projects `first_name`/`last_name` and
    NOTHING ELSE, so the email is never read out of the database into the returned shape.
    `PublicAuthorName` has no email field either, so an email cannot be assigned into the
    projection by construction — not merely filtered at the edge. This is what keeps the
    published byline / `BlogPosting.author` / any module RSS free of the login email: the
    email is structurally unable to travel this path.
    """
    if not author_email:
        return None
    row = (
        await session.execute(
            select(User.first_name, User.last_name).where(User.email == author_email)
        )
    ).one_or_none()
    if row is None:
        return None  # author row deleted/renamed — degrade to the site/Org fallback
    first = (row.first_name or "").strip()
    last = (row.last_name or "").strip()
    if not first and not last:
        return None  # a name was never set — honest null → Org fallback downstream
    return PublicAuthorName(first_name=first or None, last_name=last or None)


# The accounts that OPERATE the site rather than write for it (BACKLOG-0209): on a client
# build `agency` is JHC and `admin` is the account manager. Neither one's personal name is a
# byline a reader should see unless an editor sets it deliberately — the hemp post on
# rockstarblends.com was bylined "John Hiemstra" because the operator account created it.
_OPERATOR_ROLES = frozenset({"agency", "admin"})


def _clean_byline(value: str | None) -> str | None:
    """A byline as stored: internal whitespace collapsed, blank → None (not set)."""
    if value is None:
        return None
    return " ".join(value.split()) or None


def _name_parts(display: str | None) -> PublicAuthorName | None:
    """A free-text display name → the existing first/last projection, losslessly.

    `PublicAuthorName` is the one shape every byline consumer already reads (the frontend
    `displayName` joins the parts with a single space), so a byline travels through it
    rather than growing a second shape. Split at the LAST space: "Heather Reilly Hiemstra"
    → ("Heather Reilly", "Hiemstra"), which joins back to exactly the stored string.
    """
    text = _clean_byline(display)
    if text is None:
        return None
    first, _, last = text.rpartition(" ")
    if not first:
        return PublicAuthorName(first_name=last, last_name=None)
    return PublicAuthorName(first_name=first, last_name=last)


async def _byline_of(session: AsyncSession, page: Page) -> PublicAuthorName | None:
    """The name a READER sees for this page — the byline and `BlogPosting.author` (0209).

    Resolution, first hit wins:
      1. `page.byline` — set deliberately by an editor; never overwritten by anything here.
      2. the OWNER's own name (`Page.author`'s User row), when the owner is a client-side
         writer (`author` / `editor`) with a name. The RockstarPodcast pipeline account
         (author, "Heather Reilly Hiemstra") keeps its name this way.
      3. the site's `default_byline`.
      4. None → the frontend's Organization fallback (BLOG-07 AC-07.02).
    An operator-owned page (`agency`/`admin`) skips step 2, so the operator's personal name
    reaches a public byline only if an editor typed it in step 1.

    Why ownership is NOT touched: `Page.author` is the ADR-0027 ownership key, and since
    0216 it gates what an author may upload. Rewriting it to fix a byline would transfer
    ownership. The byline is a separate fact precisely so the owner never has to change.

    SECURITY (unchanged boundary, Orly B-5): the owner's email is used only as the WHERE key
    and never selected; every return is `PublicAuthorName`, which has no email field.
    """
    explicit = _name_parts(page.byline)
    if explicit is not None:
        return explicit
    if page.author:
        row = (
            await session.execute(
                select(User.first_name, User.last_name, User.role).where(
                    User.email == page.author
                )
            )
        ).one_or_none()
        if row is not None and row.role not in _OPERATOR_ROLES:
            first = (row.first_name or "").strip()
            last = (row.last_name or "").strip()
            if first or last:
                return PublicAuthorName(first_name=first or None, last_name=last or None)
    default = (
        await session.execute(select(SiteSettings.default_byline).where(SiteSettings.id == 1))
    ).scalar_one_or_none()
    return _name_parts(default)


async def _to_read(
    session: AsyncSession, page: Page, parent_slug: str | None, *, include_drafts: bool
) -> PageRead:
    """ORM row → PageRead, resolving parent_slug, children (UPM-01) and tags (UPM-02).

    Children are loaded for a top-level page (a pillar lists them; a leaf yields
    an empty list). A child page itself carries no children (one-level model).
    `include_drafts` scopes which children are listed — the public render of a
    pillar shows only its published children; the admin editor sees all.
    """
    site_galleries = await load_site_galleries(session)
    children: list[PageListItem] = []
    if page.parent_id is None:
        child_rows = await _children_of(session, page.id, include_drafts=include_drafts)
        children = [
            _list_item(c, page.slug, resolve_card=True, site_galleries=site_galleries)
            for c in child_rows
        ]
    tags = await _tags_of(session, page.id)
    # The page's EFFECTIVE cover on its OWN read too (v0.9.83, John 2026-09-20) — not only on
    # its parent's children[]. The ecom cart line caches whichever picture the surface that
    # added it could see: the shop card had this resolved cover, the product page had only the
    # authored thumbnail, so the same product showed a picture from one door and none from the
    # other. Pure + in-memory over already-loaded jsonb and the site registry read above.
    card_media_id, card_focal_x, card_focal_y = resolve_card_image(page, site_galleries)
    # BACKLOG-0227 — the description of the picture this page shares as og:image: the SAME
    # first page rung the frontend picks (hero, else the effective cover), described library
    # alt → placement alt (core.image_alt). None → the meta builder uses the title.
    share_image_id = page.hero_media_id if _valid_card_id(page.hero_media_id) else card_media_id
    share_image_alt = await image_alt(session, page, share_image_id)
    share_image_credit = (await media_credit(session, share_image_id))["credit"]  # BACKLOG-0342
    blocks = [_block_adapter.validate_python(b) for b in (page.blocks or [])]
    # BACKLOG-0201 — the intrinsic sizes a "whole image" block needs to reserve its real box.
    # One bounded query, and only when the page actually has a block that CONSUMES a size: a
    # page of cropped images and text runs no query at all. The bound is the page's own block
    # cap — at most one sized media id per block — applied again here because the column is
    # jsonb the importer writes without the write schema (see core.media_dimensions).
    #
    # BACKLOG-0111 (2026-09-22) adds the Section's floated figure, its last unsized producer:
    # `width: 100%; height: auto` in every band, so without the pair the browser reserves a
    # zero-height box and the prose beside it reflows on decode. Same rule as 0201's: only ids
    # a renderer turns into a box — a cover-fit block renders a fixed 3:2 crop and asks nothing.
    sized_ids = [
        b.media_id
        for b in blocks
        if isinstance(b, ImageBlock) and b.fit == "contain" and b.media_id
    ] + [b.image.media_id for b in blocks if isinstance(b, SectionBlock) and b.image]
    media_dimensions = (
        await media_dimensions_for(session, sized_ids, limit=MAX_BLOCKS_PER_PAGE)
        if sized_ids
        else {}
    )
    # BACKLOG-0501 — what the parent MOUNTS, so a module claims its items by key, not by the
    # pillar's slug (renamable). One primary-key read, only for a child page.
    parent_module_key = (
        (
            await session.execute(select(Page.module_key).where(Page.id == page.parent_id))
        ).scalar_one_or_none()
        if page.parent_id is not None
        else None
    )
    byline = await _byline_of(session, page)
    return PageRead(
        id=page.id,
        slug=page.slug,
        title=page.title,
        parent_slug=parent_slug,
        parent_module_key=parent_module_key,
        sort_order=page.sort_order,
        is_home=page.is_home,
        status=cast(PageStatus, page.status),
        card_media_id=card_media_id,
        card_focal_x=card_focal_x,
        card_focal_y=card_focal_y,
        share_image_alt=share_image_alt,
        share_image_credit=share_image_credit,
        # SEC-04 — the raw-email `author` / `last_edited_by` are NOT wired into the
        # response. They are the operator LOGIN EMAIL and this same `_to_read` is the
        # body of the ANONYMOUS public GET, so returning them leaked the author's email
        # to the open web. The email lives only on the ORM row (`page.author`), where it
        # serves as the ADR-0027 ownership key (`require_page_owner` compares it to
        # `claims.sub` server-side). What travels the wire is the display-name projection
        # below — for both the creator and the last editor. Populated on every read; a
        # draft is gated by the 404 above for anon (AC-07.04), not by suppressing here.
        # BACKLOG-0209: the READER's byline, not the owner's name — see `_byline_of`.
        author_display_name=byline,
        # BACKLOG-0582: the page about that author, for `BlogPosting.author.url`. A post is a
        # child page, so a top-level page (a pillar, a brochure page) skips the read.
        author_url=await author_page_path(session, byline) if page.parent_id else None,
        byline=page.byline,
        # BACKLOG-0539: the last editor is an editor's fact. Only the Workbench's authorship
        # footer reads it, and it loads the signed-in preview (`include_drafts`); nothing
        # public renders it. So an anonymous read carries null whoever saved the page, rather
        # than filtering by role: a role filter would still publish every non-operator
        # editor's name to a reader who has no use for it.
        last_edited_by_display_name=(
            await _author_display_name_of(session, page.last_edited_by)
            if include_drafts
            else None
        ),
        created_at=page.created_at,
        updated_at=page.updated_at,
        published_at=page.published_at,
        html=page.html,
        js=page.js,
        scss=page.scss,
        tags=tags,
        feeds=[validate_feed_binding(f) for f in (page.feeds or [])],
        galleries=[GalleryBinding.model_validate(g) for g in (page.galleries or [])],
        content_mode=cast(ContentMode, page.content_mode),
        blocks=blocks,
        media_dimensions=media_dimensions,
        page_mode=cast(PageMode, page.page_mode),
        module_key=page.module_key,
        nav_area=cast(PageNavArea, page.nav_area),
        layout=cast(PageLayout, page.layout),
        hero_layout=cast(HeroLayout, page.hero_layout),
        hero_media_id=page.hero_media_id,
        hero_focal_x=page.hero_focal_x,
        hero_focal_y=page.hero_focal_y,
        # BACKLOG-0594: the photo hero's first frame, once its renditions are rendered.
        hero_preview=await page_preview(session, page),
        # HERO-02 — revalidated on the way OUT, exactly like blocks/galleries above:
        # the column is opaque jsonb, so the schema is the only thing that guarantees
        # the shape the frontend types promise.
        hero_text=HeroText.model_validate(page.hero_text) if page.hero_text else None,
        # BACKLOG-0149 — same posture: opaque jsonb in, the schema is the contract out.
        structured_data=(
            structured_data_adapter.validate_python(page.structured_data)
            if page.structured_data
            else None
        ),
        thumbnail_media_id=page.thumbnail_media_id,
        thumbnail_focal_x=page.thumbnail_focal_x,
        thumbnail_focal_y=page.thumbnail_focal_y,
        search_phrase=page.search_phrase,
        meta_description=page.meta_description,
        og_title=page.og_title,
        subtitle=page.subtitle,
        # m-2: an unknown value (a hand-edited or newer export) reads as null, i.e. 4:3, the way
        # `variant_of` reads an unknown variant; the Literal would otherwise 500 the read.
        card_aspect=cast(CardAspect, page.card_aspect)
        if page.card_aspect in get_args(CardAspect)
        else None,
        children=children,
    )


async def _resolve_parent_id(
    session: AsyncSession, parent_slug: str | None, *, code: str = "VALIDATION_ERROR"
) -> uuid.UUID | None:
    """Map a parent_slug to a top-level parent's id, or 422 if it isn't one.

    None → top-level (no parent). A slug must name an existing **top-level** page
    (the one-level rule: a child cannot be a parent). Anything else → 422.

    Note this RESOLUTION accepts a MODULE-mode top-level page: the only predicate is
    `parent_id IS NULL` (top-level), never `page_mode` — because `reorder_pages`
    legitimately resolves a module pillar to reorder its console children. The ADR-0047
    §1 refusal (a GENERIC create/reparent must not target a module pillar) is therefore
    a CALLER decision, applied at the create/reparent sites via `_is_module_pillar`, not
    baked into resolution here.

    `code` lets a caller ask for a SPECIFIC error code instead of the opaque generic
    (DOD-5). The reparent path passes `UNKNOWN_PARENT`; create/reorder keep the
    historical `VALIDATION_ERROR` (their callers document the generic 422).
    """
    if parent_slug is None:
        return None
    stmt = select(Page.id).where(Page.slug == parent_slug, Page.parent_id.is_(None))
    parent_id = (await session.execute(stmt)).scalar_one_or_none()
    if parent_id is None:
        # unknown parent, or the named page is itself a child (non-top-level).
        raise AppError(code, status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    return parent_id


async def _is_pillar(session: AsyncSession, parent_id: uuid.UUID | None) -> bool:
    """Is the resolved parent a PILLAR — top-level, `nav_area='header'`, not home?

    `_resolve_parent_id` only proves TOP-LEVEL (`parent_id IS NULL`), and top-level is
    not the same thing as a pillar: footer and private pages are top-level too. So a
    footer page resolved as a perfectly valid parent, and `privacy/about` was reachable
    — a page at a path no navigation offers, gone from the footer it used to sit in, and
    404 at the URL everything linked to. That is how johnhiemstra.com's About page
    disappeared on 2026-09-11.

    Home is excluded for the same reason it is excluded from the pillar count: it is the
    site root, not a section, and `/` + child reads as a path nobody designed.

    A CALLER decision, like `_is_module_pillar` and for the same reason — `reorder_pages`
    legitimately resolves a non-pillar top-level page to order whatever children it
    already has, and this refusal must not reach back and break that.
    """
    if parent_id is None:
        return True  # top-level is always allowed; there is no parent to judge
    stmt = select(Page.id).where(
        Page.id == parent_id,
        Page.parent_id.is_(None),
        Page.nav_area == "header",
        Page.is_home.is_(False),
    )
    return (await session.execute(stmt)).scalar_one_or_none() is not None


async def _is_module_pillar(session: AsyncSession, parent_id: uuid.UUID | None) -> bool:
    """Is the resolved parent a `page_mode='module'` pillar (ADR-0047 §1)?

    A module pillar (e.g. /shop, /blog) owns its child pages' admin surface — its
    children are managed in the module's console, never created as plain pages in the
    global tree. So a GENERIC create/reparent naming a module pillar as parent is
    refused (the caller decides the specific rule): a plain content page cannot become
    a headless, item-less child of a module pillar. The module console opts past this
    with `PageCreate.under_module_pillar`.

    Kept as a tiny read next to `_resolve_parent_id` (which already loaded the parent id)
    rather than folded into it: `reorder_pages` legitimately resolves a module pillar to
    reorder its children, so the refusal is a CALLER decision, not a property of resolving
    a parent. Generic — keys on `page_mode`, never a module name (the ADR-0046 isolation).
    """
    if parent_id is None:
        return False
    mode = (
        await session.execute(select(Page.page_mode).where(Page.id == parent_id))
    ).scalar_one_or_none()
    return mode == "module"


def _clean_og_title(value: str | None) -> str | None:
    """BACKLOG-0226 — blank means "use the title", so it is stored as null, never ''."""
    return (value or "").strip() or None
