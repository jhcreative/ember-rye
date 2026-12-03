"""A library image by its stable name: `GET /api/media/named/{alias}` (BACKLOG-0511).

A site layer (Alteration) can point at media only by URL, and a media URL carries the row's
uuid, which a cold rebuild and reseed changes. An editor can give an image an alias
(`PATCH /api/media/{id}`), and this route sends a request for that name to the image's
current uuid URL. The uuid URL does the serving, so the rendition allowlists, the format
negotiation and the immutable cache there apply unchanged.

SECURITY (Orly, 2026-11-24):
  - A 302 with `Cache-Control: no-cache`, NEVER a 301. A cached 301 would pin the old record
    after the alias is re-pointed. The target keeps its own immutable cache.
  - A RENDITION ONLY. The stored original keeps the uploaded bytes, camera metadata and GPS
    included (MINOR-5, BACKLOG-0514), and a stable, shareable URL to that is worse than a uuid
    one. So the route answers only for a request the uuid URL is certain to RE-ENCODE:
      * the query must name an allowlisted width (`w`), with an optional allowlisted crop
        (`ar` at a crop width; `fx`/`fy` with it) and the one quality token (`use=hero`).
        Anything else is a 400, decided from the query alone, before the alias is looked up,
        so the answer says nothing about whether a name exists. The redirect carries exactly
        those validated parameters, in that order.
      * the uuid URL falls back to the original when it cannot re-encode: a plain width at or
        above the source's (we never upscale), a source whose size is unknown (never probed,
        undecodable), or one past the decode cap. Those are the same 404 as an unknown alias,
        because that rendition does not exist and the original is not on offer.
  - An unknown alias is the same 404 as a junk uuid on the uuid route; there is no listing.
  - Its own prefix, `/api/media/named/`, so an alias can never be read as `{filename}`: the
    uuid route takes one path segment, this one two.
  - Not in `routers/media.py`, which sits at its BACKLOG-0233 ceiling.
"""

from __future__ import annotations

import math
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.db import get_session
from core.errors import AppError
from core.images import ALLOWED_VARIANT_WIDTHS, MAX_DECODE_PIXELS
from core.media_meta import ALIAS_RE, MEDIA_TEXT_MAX
from core.storage import get_storage
from models import Media
from routers.media import CROP_ASPECTS, CROP_VARIANT_WIDTHS

router = APIRouter(prefix="/api/media/named", tags=["media"])
_SESSION_DEP = Depends(get_session, scope="function")

#: The one quality token the uuid route reads (`?use=hero`); any other value is refused here
#: rather than silently served at the default, so a named URL means exactly what it says.
_USE_TOKENS = frozenset({"hero"})


def _rendition_query(request: Request) -> tuple[dict[str, str], int, bool]:
    """The validated rendition parameters, the width, and whether it is a crop; or a 400.

    Read from the query alone (no database), so a refusal is the same for every alias.
    """

    def refuse(detail: str) -> AppError:
        return AppError(
            "MEDIA_RENDITION_REQUIRED",
            status=status.HTTP_400_BAD_REQUEST,
            message=f"A named image is served only as a rendition: {detail}.",
        )

    q = request.query_params
    widths = ", ".join(str(w) for w in ALLOWED_VARIANT_WIDTHS)
    try:
        w = int(q.get("w", ""))
    except ValueError:
        raise refuse(f"add ?w= with one of {widths}") from None
    ar = q.get("ar")
    out = {"w": str(w)}
    if ar is not None:
        if ar not in CROP_ASPECTS or w not in CROP_VARIANT_WIDTHS:
            crop_widths = " or ".join(str(x) for x in CROP_VARIANT_WIDTHS)
            raise refuse(f"a crop takes ?ar= one of {', '.join(CROP_ASPECTS)} at ?w={crop_widths}")
        out["ar"] = ar
        for axis in ("fx", "fy"):
            if (raw := q.get(axis)) is None:
                continue
            try:
                value = float(raw)
            except ValueError:
                raise refuse(f"?{axis}= is a number from 0 to 1") from None
            if not math.isfinite(value):
                raise refuse(f"?{axis}= is a number from 0 to 1")
            out[axis] = raw
    elif w not in ALLOWED_VARIANT_WIDTHS:
        raise refuse(f"add ?w= with one of {widths}")
    if (use := q.get("use")) is not None:
        if use not in _USE_TOKENS:
            raise refuse("?use= takes only hero")
        out["use"] = use
    return out, w, ar is not None


def _not_found() -> AppError:
    # The uuid route's own 404, word for word: an unknown name and a missing rendition are
    # indistinguishable from a junk uuid.
    return AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)


@router.get(
    "/{alias}",
    status_code=status.HTTP_302_FOUND,
    response_class=RedirectResponse,
    summary="A named library image's rendition (public): a 302 to its current uuid URL.",
    responses={
        302: {"description": "To `/api/media/{uuid}.{ext}?{the rendition}`; no-cache."},
        400: {"description": "The query names no listed rendition (checked before the lookup)."},
        404: {"description": "No such name, or no rendition of that image at that width."},
    },
)
async def named_media(
    alias: str, request: Request, session: AsyncSession = _SESSION_DEP
) -> RedirectResponse:
    query, width, cropped = _rendition_query(request)
    if len(alias) > MEDIA_TEXT_MAX["alias"] or not ALIAS_RE.fullmatch(alias):
        raise _not_found()  # never stored, so never found: no query spent on it
    row = (
        await session.execute(
            select(Media.storage_key, Media.width, Media.height).where(Media.alias == alias)
        )
    ).one_or_none()
    await session.commit()  # end the read now (BACKLOG-0305): nothing below touches the DB
    if row is None:
        raise _not_found()
    key, src_w, src_h = row
    # The cases where the uuid URL would answer with the ORIGINAL rather than a re-encode.
    if src_w is None or src_h is None or src_w * src_h > MAX_DECODE_PIXELS:
        raise _not_found()
    if not cropped and src_w <= width:
        raise _not_found()
    target = f"{get_storage().url_for(key)}?{urlencode(query)}"
    return RedirectResponse(
        target, status_code=status.HTTP_302_FOUND, headers={"Cache-Control": "no-cache"}
    )
