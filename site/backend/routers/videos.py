"""GET /api/videos — the published pages' films, for the video sitemap (BACKLOG-0447 AC-4).

PUBLIC, and ALWAYS the public view: a signed-in editor's cookie reveals no draft here, because the
one consumer is `/sitemap.xml`, which a crawler reads. The visibility rule is the page list's
(`GET /api/pages`): published only, and a published child under a draft parent is left out (its
URL 404s, so the sitemap must not name it). Only Blocks-mode pages: a Code-mode page renders its
buffers, not its blocks, and states no VideoObject.

One query, bounded by the site's page count (the same rows the page list already reads), and only
the columns it needs. Each FILM is re-validated against the edge's own schema, one at a time: a film
that fails (a row written around the edge, a key a later box added, an old over-length title) is
dropped and logged by page slug and youtube_id, and the rest of its gallery is kept. A gallery whose
own fields fail (its title, its cover) keeps its films under the bare frame. So one bad film never
takes the sitemap down, and never takes its neighbours out of it while the page's JSON-LD still
states them (one source, BACKLOG-0396; cold review 2026-10-22).
"""

from __future__ import annotations

import logging
import uuid

from fastapi import APIRouter, Depends
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import asc, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import get_session
from models import Page
from schemas.page_videos import PageFilmBlock, PageVideos
from schemas.video_block import MAX_FILMS_PER_GALLERY, VideoGalleryItem

router = APIRouter(prefix="/api/videos", tags=["pages"])

_SESSION_DEP = Depends(get_session, scope="function")
_FILM_TYPES = frozenset({"video", "video_gallery"})
_film: TypeAdapter[PageFilmBlock] = TypeAdapter(PageFilmBlock)


_film_item: TypeAdapter[VideoGalleryItem] = TypeAdapter(VideoGalleryItem)
_log = logging.getLogger(__name__)
# The gallery fields a film needs to be stated at all; everything else on the frame is optional.
_BARE_FRAME = ("type", "aspect")


def _id_of(raw: object) -> str:
    """The film's youtube_id for the log line, bounded: a stored value can be anything."""
    yid = raw.get("youtube_id") if isinstance(raw, dict) else None
    return repr(yid)[:40]


def _dropped(slug: str, raw: object) -> None:
    # A page slug and a YouTube id: public addresses both, no PII, so the line is safe to keep.
    _log.warning(
        "video sitemap: dropped a stored film on page %r, youtube_id=%s", slug, _id_of(raw)
    )


def _gallery(raw: dict[str, object], slug: str) -> PageFilmBlock | None:
    """A stored gallery with each film validated on its own; the valid films are kept."""
    items = raw.get("items")
    films: list[object] = []
    for item in items if isinstance(items, list) else []:
        try:
            films.append(_film_item.validate_python(item).model_dump(mode="json"))
        except ValidationError:
            _dropped(slug, item)
    if not films:
        return None
    if len(films) > MAX_FILMS_PER_GALLERY:
        # Over the cap (written around the edge, or before the cap): the frame would fail on
        # `items`, the bare-frame retry the same way, and every film would be logged as a bad
        # film, hiding the real cause (second cold review #5). The first films, in the author's
        # order, are stated, and the line names the cap. Truncated before the first try, so the
        # gallery's own title and cover are kept too.
        _log.warning(
            "video sitemap: a gallery on page %r is over the cap (%d films, at most %d); "
            "the first %d kept",
            slug,
            len(films),
            MAX_FILMS_PER_GALLERY,
            MAX_FILMS_PER_GALLERY,
        )
        films = films[:MAX_FILMS_PER_GALLERY]
    try:
        return _film.validate_python({**raw, "items": films})
    except ValidationError:
        # The frame itself fails (an old over-length title, a key a later box added): the films
        # are still the page's films, so they are stated under the bare frame.
        _log.warning("video sitemap: a gallery's own fields failed on page %r; films kept", slug)
        bare = {k: raw[k] for k in _BARE_FRAME if k in raw}
        try:
            return _film.validate_python({**bare, "items": films})
        except ValidationError:
            for film in films:
                _dropped(slug, film)
            return None


def _films(blocks: object, slug: str) -> list[PageFilmBlock]:
    out: list[PageFilmBlock] = []
    for raw in blocks if isinstance(blocks, list) else []:
        if not isinstance(raw, dict) or raw.get("type") not in _FILM_TYPES:
            continue
        if raw.get("type") == "video_gallery":
            gallery = _gallery(raw, slug)
            if gallery is not None:
                out.append(gallery)
            continue
        try:
            out.append(_film.validate_python(raw))
        except ValidationError:
            _dropped(slug, raw)
    return out


@router.get(
    "",
    response_model=list[PageVideos],
    summary="The published pages' Video and Video gallery blocks (for the video sitemap).",
)
async def list_page_videos(session: AsyncSession = _SESSION_DEP) -> list[PageVideos]:
    stmt = (
        select(Page.id, Page.slug, Page.parent_id, Page.is_home, Page.content_mode, Page.blocks)
        .where(Page.status == "published")
        .order_by(Page.is_home.desc(), asc(Page.sort_order), asc(Page.created_at))
    )
    rows = (await session.execute(stmt)).all()
    slug_of: dict[uuid.UUID, str] = {r.id: r.slug for r in rows}
    out: list[PageVideos] = []
    for r in rows:
        parent = None if r.parent_id is None else slug_of.get(r.parent_id)
        if r.parent_id is not None and parent is None:
            continue  # a published child under a draft parent: unreachable, so not listed
        if r.content_mode != "blocks":
            continue
        films = _films(r.blocks, r.slug)
        if films:
            out.append(PageVideos(slug=r.slug, parent_slug=parent, is_home=r.is_home, blocks=films))
    return out
