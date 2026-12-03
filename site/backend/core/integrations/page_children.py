"""A pillar's child pages as a feed source (BACKLOG-0513).

HRH builds a carousel of its seven life chain films from the pillar's own child pages, and had
no feed that listed them: its seed wrote a `static` feed instead (title, url, image, alt), so an
editor's change to a film page never reached the slider until the seed ran again. This is the
live version of that list.

WHY A CORE ENTRY ON THE MODULE-FEED SEAM, NOT A FOURTH BINDING KIND. The module-feed seam
already does everything this needs: an in-process provider (no fetch, no SSRF surface), a
runtime scope list the Workbench picker shows as a second selector, the save-time
UNKNOWN_MODULE_FEED check, the composer's `/inspect-module`, and the open-record card in the
slider. A new `kind` would have repeated each of those in the schema union, the data endpoint,
the inspector and the editor. Core declares one source, `pages → children`, beside the
scaffold-generated ones (`module_feeds._CORE_MODULE_FEED_SOURCE_DATA`), and registers its
provider here.

THE SCOPE IS THE PILLAR'S ID (`pillar:<uuid>`), not its slug. BACKLOG-0501 is the lesson: a
pillar's slug is the author's to change, and a feed keyed on it went empty with no error when
HRH renamed `/blog`. The id survives a rename, and an export/import keeps it (the importer
writes rows under their own ids). A cold reseed mints new ids, and the seed that mints them is
the one that writes the binding.

DRAFT SAFETY — the blog's two obligations (`modules/blog/backend/posts.py`), single-sourced in
`_published_pillar` and `_children_select`:

  1. Every child listed is itself `status == 'published'`. A draft child never appears.
  2. The pillar must be published. A draft pillar yields NOTHING, so no child of a page the
     public cannot see is exposed through a feed on a page it can.

The scope list (`page_children_scopes`) is editor-only (the `/module-scopes` route), but it
follows the same rule anyway: it names only published pillars with at least one published
child, so a draft's title does not leak through the picker either, and every option it offers
yields a non-empty slider.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from core import db
from core.integrations.module_feeds import (
    register_module_feed_provider,
    register_module_feed_scopes,
)
from models import Media, Page
from routers._pages.card_image import load_site_galleries, resolve_card_image
from schemas.feeds import ModuleFeedScope

# The core source's identity on the module-feed seam. Declared in
# `module_feeds._CORE_MODULE_FEED_SOURCE_DATA`; these two names must match it.
PAGES_FEED_KEY = "pages"
CHILDREN_FEED_REF = "children"

# The one scope facet. The value is the pillar page's uuid.
_PILLAR_FACET = "pillar"

__all__ = [
    "CHILDREN_FEED_REF",
    "PAGES_FEED_KEY",
    "page_children_records",
    "page_children_scopes",
    "register_page_children_feed",
]


def _parse_pillar_scope(scope: str | None) -> uuid.UUID | None:
    """`"pillar:<uuid>"` → the uuid. None, another facet, or a value that is not a uuid → None.

    None here means "nothing to list", never "every page": this feed has no unscoped form, so
    the provider returns `[]` for it rather than inventing a default pillar.
    """
    if not scope:
        return None
    facet, _, value = scope.partition(":")
    if facet != _PILLAR_FACET or not value:
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


async def _published_pillar(session: AsyncSession, pillar_id: uuid.UUID) -> Page | None:
    """The pillar IFF it is a published top-level page (obligation 2), else None.

    Top-level because a child's public address is `/{pillar}/{child}`: the records' links are
    built from these two slugs, and a page deeper in the tree would need a path this does not
    build. The home page is excluded for the same reason (its children have no `/home/…`).
    """
    return (
        await session.execute(
            select(Page).where(
                Page.id == pillar_id,
                Page.parent_id.is_(None),
                Page.is_home.is_(False),
                Page.status == "published",
            )
        )
    ).scalar_one_or_none()


def _children_select(pillar_id: uuid.UUID) -> Any:
    """The pillar's PUBLISHED children (obligation 1), in the order the page tree shows them:
    `sort_order`, then `created_at`, then `slug` so two equal rows never swap between renders."""
    return (
        select(Page)
        .where(Page.parent_id == pillar_id, Page.status == "published")
        .order_by(Page.sort_order.asc(), Page.created_at.asc(), Page.slug.asc())
    )


def _child_record(
    child: Page, pillar_slug: str, cover_id: str | None, alt: str | None
) -> dict[str, object]:
    """One published child → a feed record with the well-known keys the slider's card reads.

    `title`, `link` (site-relative `/{pillar}/{child}`), `description` (the page's
    `meta_description`, its one-sentence summary on every other card), and the cover as
    `image_url` + `image_media_id` (ADR-0083: the id is what lets the card build renditions).
    `image_alt` is the library's own description of the cover, for an author's template; the
    default card treats the image as decorative beside the name it labels. `subtitle` rides
    along when the page has one. An absent value is an absent key (PQ-5), so `{{^image_url}}`
    works in a template.
    """
    rec: dict[str, object] = {
        "title": child.title,
        "link": f"/{pillar_slug}/{child.slug}",
        "description": child.meta_description or "",
    }
    if child.subtitle:
        rec["subtitle"] = child.subtitle
    if cover_id:
        rec["image_url"] = f"/api/media/{cover_id}"
        rec["image_media_id"] = cover_id
        if alt:
            rec["image_alt"] = alt
    return rec


async def page_children_records(
    session: AsyncSession, limit: int, scope: str | None
) -> list[dict[str, object]]:
    """The scoped pillar's published children as feed records, capped at `limit`.

    `[]` for every honest empty case: no scope, a scope that is not a pillar id, a pillar that
    is missing, nested, home or draft, or a pillar with no published child.
    """
    pillar_id = _parse_pillar_scope(scope)
    if pillar_id is None:
        return []
    pillar = await _published_pillar(session, pillar_id)
    if pillar is None:
        return []
    children: list[Page] = list(
        (await session.execute(_children_select(pillar.id).limit(limit))).scalars()
    )
    if not children:
        return []
    site_galleries = await load_site_galleries(session)  # once per feed, never per card
    covers = {c.id: resolve_card_image(c, site_galleries)[0] for c in children}
    cover_ids = [uuid.UUID(m) for m in covers.values() if m]
    alts: dict[str, str | None] = {}
    if cover_ids:
        rows = await session.execute(select(Media.id, Media.alt).where(Media.id.in_(cover_ids)))
        alts = {str(mid): alt for mid, alt in rows.all()}
    return [
        _child_record(c, pillar.slug, covers[c.id], alts.get(covers[c.id] or "")) for c in children
    ]


async def page_children_scopes(session: AsyncSession) -> list[ModuleFeedScope]:
    """The published top-level pages with at least one published child: the picker's options.

    Labelled with the page's title, in the page tree's own order, so the picker reads like the
    site's navigation.
    """
    child = aliased(Page)
    has_published_child = exists().where(child.parent_id == Page.id, child.status == "published")
    rows = (
        await session.execute(
            select(Page.id, Page.title)
            .where(
                Page.parent_id.is_(None),
                Page.is_home.is_(False),
                Page.status == "published",
                has_published_child,
            )
            .order_by(Page.sort_order.asc(), Page.created_at.asc())
        )
    ).all()
    return [
        ModuleFeedScope(value=f"{_PILLAR_FACET}:{pid}", label=title[:120], group="Pillar")
        for pid, title in rows
    ]


# The session factory is read off `core.db` at call time (not imported by name) so a test can
# point the provider at its own database the way the request path is pointed.
async def _provider(limit: int, scope: str | None = None) -> list[dict[str, object]]:
    async with db.async_session_factory() as session:
        return await page_children_records(session, limit, scope)


async def _scopes_provider() -> list[ModuleFeedScope]:
    async with db.async_session_factory() as session:
        return await page_children_scopes(session)


def register_page_children_feed() -> None:
    """Register the core Pages → Child pages feed. Idempotent; `main.py` calls it at boot by name,
    so the registration is a visible call rather than an unused import kept alive by a noqa."""
    register_module_feed_provider(PAGES_FEED_KEY, CHILDREN_FEED_REF, _provider)
    register_module_feed_scopes(PAGES_FEED_KEY, CHILDREN_FEED_REF, _scopes_provider)


# Also on import, which the feed tests rely on (they import this module, then reset the registry).
register_page_children_feed()
