"""A library image's own words: alt, caption, credit and the credit's link (BACKLOG-0251, 0342).

Each is written in the library (`PATCH /api/media/{id}`) and travels with the picture to every
place it is shown without words of its own: alt to a cover, a hero and og:image (0227); caption
and credit under a post's cover and the credit into its `ImageObject` (0342). They belong to the
picture rather than to any one page because a licence does: a CC-BY photo carries its credit
wherever it goes.

Split out of `routers/media.py`, which sits at its BACKLOG-0233 ceiling.
"""

from __future__ import annotations

import re
import uuid
from typing import Any

from fastapi import status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.errors import AppError
from core.href import safe_href
from models import Media

#: The bounds, restated by migration 0063's CHECKs (and 0057's for alt; 0070's for alias).
#: `alias` (BACKLOG-0511) is the one member that is a NAME, not words: slug-shaped (ALIAS_RE).
#: It rides this map so every place that carries a library field (the read, the PATCH, the
#: export and the import's refusals) carries it too, with no second list to forget.
MEDIA_TEXT_MAX: dict[str, int] = {
    "alt": 300,
    "caption": 300,
    "credit": 200,
    "credit_url": 2048,
    "alias": 60,
}

#: BACKLOG-0511: lowercase letters and digits in hyphen-joined runs, the CHECK in migration 0070.
#: No dot, slash or underscore, so an alias can never read as a filename or a path.
ALIAS_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def media_text_problem(field: str, value: object) -> str | None:
    """Why an imported value can't be stored in `field`, or None (BACKLOG-0342, Orly's F1).

    The import writes rows without the API's schema, so it gets the API's rules here: text within
    the bound, and a credit link on the public href allow-list (`core.href.safe_href`, the one
    definition), so no consumer of the stored link ever needs to re-check it.
    """
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > MEDIA_TEXT_MAX[field]:
        return f"that is not text ≤ {MEDIA_TEXT_MAX[field]}"
    if field == "credit_url":
        try:
            safe_href(value)
        except ValueError as exc:
            return f"that is not a safe link ({exc})"
    if field == "alias" and not ALIAS_RE.fullmatch(value):
        return "that is not a lowercase slug (letters, digits and single hyphens)"
    return None


async def apply_media_update(
    session: AsyncSession, record: Media, sent: dict[str, str | None]
) -> dict[str, Any]:
    """Write only the fields the request SENT; blank or null clears one (never an empty string).

    An alias another item already holds is a 409 before anything is written (BACKLOG-0511): the
    name is unique, and a re-point is two edits (clear it there, set it here), never a silent
    steal. The database's UNIQUE is the backstop for two editors racing for one name.

    Returns the audit detail: each changed field's length before and after, never its text (the
    audit log carries event context, not content).
    """
    alias = (sent.get("alias") or "").strip() if "alias" in sent else ""
    if alias:
        holder = await session.scalar(select(Media.id).where(Media.alias == alias))
        if holder is not None and holder != record.id:
            raise AppError("MEDIA_ALIAS_TAKEN", status=status.HTTP_409_CONFLICT)
    detail: dict[str, Any] = {}
    for field, value in sent.items():
        before = getattr(record, field)
        after = (value or "").strip() or None
        setattr(record, field, after)
        detail[f"{field}_before_len"] = len(before or "")
        detail[f"{field}_after_len"] = len(after or "")
    return detail


async def media_credit(session: AsyncSession, media_id: str | None) -> dict[str, str | None]:
    """`caption`, `credit` and `credit_url` for one picture — one primary-key read, all None for
    no id, a non-UUID or a missing row. What a post's cover shows under it (BACKLOG-0342)."""
    empty: dict[str, str | None] = {"caption": None, "credit": None, "credit_url": None}
    if not media_id:
        return empty
    try:
        key = uuid.UUID(media_id)
    except ValueError:
        return empty
    row = (
        await session.execute(
            select(Media.caption, Media.credit, Media.credit_url).where(Media.id == key)
        )
    ).one_or_none()
    if row is None:
        return empty
    return {name: (value or "").strip() or None for name, value in zip(empty, row, strict=True)}
