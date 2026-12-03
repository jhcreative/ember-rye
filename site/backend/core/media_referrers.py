"""Everything that points at a media row — the question `DELETE /api/media/{id}` asks first
(BACKLOG-0198).

WHY A WALK, NOT A CASCADE. A media row is referenced six ways in core and the DB can enforce
only one of them: `page_media` is a real join with a CASCADE; `pages.hero_media_id`,
`pages.thumbnail_media_id`, the `media_id` inside a page's blocks, the items of the site
gallery registry and `site_settings.footer_image_media_id` (0511) are STRINGS inside columns
and JSON — a cascade cannot see them. Deleting a row those still name would leave a page
whose cover 404s on the next render, which is exactly the orphan `core.media_integrity` was
written to catch after the fact. So the delete is
refused while anything names the row, and the refusal SAYS what does (DOD-5), so the merchant
can go and unpick it rather than guess.

THE MODULE SEAM. A module keeps its own references (an ecom option value's picture, the trust
strip's mark, a provider's portrait). Core cannot import a module, so the same importlib-per-
installed-module idiom `core.portability.modules` uses applies: a module that has references
to declare exposes

    async def media_referrers(session) -> dict[str, list[MediaReferrer]]   # media id → refs

at `modules.<key>.backend.media_refs` (lowercased id strings; only ids that ARE named). A
module without that file has NOTHING to declare —
it is an opt-out, not an omission, because a module that keeps a media FK and omits the seam
would let a delete NULL its reference silently (the ecom and providers FKs are `SET NULL`).
The two modules that keep such a column both implement it; a new one that adds a media
column must add the seam in the same commit — ADR-0098 (module-contributed contracts) records
this as its third seam beside health fields and portability.

THE WALK IS NOT LOCKED. The delete reads the index, deletes, commits; a page saved between
the read and the commit can name the row after it is gone. Accepted for a single-editor
product — `core.media_integrity` names the orphan afterwards — and stated here so it is a
decision, not an oversight.
"""

from __future__ import annotations

import importlib
import uuid
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.modules import INSTALLED_MODULES
from models import Page, SiteSettings, page_media


@dataclass(frozen=True)
class MediaReferrer:
    """One thing that names the media row, in words the merchant can act on.

    `kind` is a stable token the client may branch on; `label` is the human line
    ("Page: About — cover"); `href` is where to go to unpick it, when there is such a place.
    """

    kind: str
    label: str
    href: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _media_ids_in(value: Any) -> set[str]:
    """Every media pointer anywhere inside a JSON value, lowercased.

    A pointer is any key that IS `media_id` or ENDS `_media_id` — the schemas spell them
    `media_id` (figure, image block, gallery item), `background_media_id` (a blockquote's
    scrim, schemas/blocks.py) and `image_media_id` (a page's structured-data Person image,
    schemas/structured_data.py). The first cut read `media_id` alone and would have let a
    delete orphan a blockquote background (Orly's cold read, 2026-09-22). The suffix rule
    means a NEW pointer name in a block schema is covered without anyone remembering this
    file — the one convention the schemas already keep.
    """
    found: set[str] = set()
    if isinstance(value, dict):
        for key, v in value.items():
            if (key == "media_id" or key.endswith("_media_id")) and isinstance(v, str) and v:
                found.add(v.lower())
        for v in value.values():
            found |= _media_ids_in(v)
    elif isinstance(value, list):
        for v in value:
            found |= _media_ids_in(v)
    return found


ReferrerIndex = dict[str, list[MediaReferrer]]
"""Lowercased media id → what names it. Only ids that ARE named appear."""


def _add(index: ReferrerIndex, media_id: str | None, ref: MediaReferrer) -> None:
    if media_id:
        index.setdefault(media_id.lower(), []).append(ref)


async def core_index(session: AsyncSession) -> ReferrerIndex:
    """One pass over everything in core that can name a media row. A pass, not a lookup: the
    Images tab needs the answer for every card at once, and a per-id walk would read every
    page N times."""
    index: ReferrerIndex = {}

    # 1. The page↔image links (the Images tab's attachments).
    linked = (
        await session.execute(
            select(Page.slug, Page.title, page_media.c.media_id)
            .join(page_media, page_media.c.page_id == Page.id)
            .order_by(Page.slug)
        )
    ).all()
    for slug, title, mid in linked:
        _add(
            index,
            str(mid),
            MediaReferrer(
                "page_link", f"Page: {title} — attached image", f"/workbench/{slug}/media"
            ),
        )

    # 2–4. The string columns, the blocks, and the page's structured-data entity (a Person's
    # `image_media_id`, BACKLOG-0149 — emitted into public JSON-LD).
    pages = (
        await session.execute(
            select(
                Page.slug,
                Page.title,
                Page.hero_media_id,
                Page.thumbnail_media_id,
                Page.blocks,
                Page.structured_data,
            )
        )
    ).all()
    for slug, title, hero, thumb, blocks, structured in pages:
        _add(index, hero, MediaReferrer("page_hero", f"Page: {title} — hero", f"/workbench/{slug}"))
        _add(
            index,
            thumb,
            MediaReferrer("page_thumbnail", f"Page: {title} — thumbnail", f"/workbench/{slug}"),
        )
        for mid in _media_ids_in(blocks or []):
            _add(
                index,
                mid,
                MediaReferrer("page_block", f"Page: {title} — a block", f"/workbench/{slug}"),
            )
        for mid in _media_ids_in(structured or {}):
            _add(
                index,
                mid,
                MediaReferrer(
                    "page_structured_data",
                    f"Page: {title} — structured data image",
                    f"/workbench/{slug}",
                ),
            )

    # 5. The site gallery registry (BIND-01): every gallery's items name a media_id.
    settings = (await session.execute(select(SiteSettings))).scalars().first()
    for gallery in (settings.galleries if settings else None) or []:
        if not isinstance(gallery, dict):
            continue
        name = str(gallery.get("name") or "?")
        for mid in _media_ids_in(gallery):
            _add(
                index,
                mid,
                MediaReferrer("site_gallery", f"Gallery: {name}", "/workbench/content/galleries"),
            )

    # 6. The footer's background photograph (BACKLOG-0511), set on Site > Brand.
    _add(
        index,
        settings.footer_image_media_id if settings else None,
        MediaReferrer("site_footer_image", "Site: footer image", "/workbench/site/brand"),
    )
    # 7. The 404 page's picture (BACKLOG-0559), set on Site > Brand.
    _add(
        index,
        settings.not_found_media_id if settings else None,
        MediaReferrer("site_not_found_image", "Site: 404 picture", "/workbench/site/brand"),
    )
    return index


async def module_index(session: AsyncSession) -> ReferrerIndex:
    index: ReferrerIndex = {}
    for key in sorted(INSTALLED_MODULES):
        try:
            mod = importlib.import_module(f"modules.{key}.backend.media_refs")
        except ModuleNotFoundError as exc:
            # Only the SEAM being absent is an opt-out. An import failing INSIDE a seam that
            # exists is a broken module, and swallowing it would silently turn a refusal
            # into a delete.
            if exc.name == f"modules.{key}.backend.media_refs":
                continue
            raise
        seam = getattr(mod, "media_referrers", None)
        if not callable(seam):
            continue
        contributed: ReferrerIndex = await seam(session)
        for mid, refs in contributed.items():
            for ref in refs:
                _add(index, mid, ref)
    return index


async def index(session: AsyncSession) -> ReferrerIndex:
    """Every named media id → its referrers, core first then modules, in a stable order."""
    merged = await core_index(session)
    for mid, refs in (await module_index(session)).items():
        merged.setdefault(mid, []).extend(refs)
    return merged


async def referrers(session: AsyncSession, media_id: uuid.UUID) -> list[MediaReferrer]:
    return (await index(session)).get(str(media_id).lower(), [])


def describe(items: Iterable[MediaReferrer]) -> list[dict[str, Any]]:
    return [r.as_dict() for r in items]
