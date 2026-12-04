"""Strip the metadata of the site's stored icon set (BACKLOG-0525, Orly's ruling R3).

Uploads strip from now on (`routers/site_settings.py`: the raster mark through `admit_image`, an
uploaded `.ico` through `core.icon_metadata`). A mark stored before that, or brought in by an
import (the importer stays byte-exact), still carries what the phone wrote. This pass cleans the
site's CURRENT `icon_mark` and `favicon_ico`, beside 0514's library pass, with its rules:

  - DRY RUN FIRST. `apply=False` writes nothing. `--apply` on a live site is John's go (OPS-5).
  - A FRESH KEY for a changed file, the row pointed at it, the old file deleted with its `?w=`
    renditions: left on disk it is the same GPS at a URL a cached page still asks for.
  - A file the stripper cannot walk is REPORTED, never touched. An SVG mark is not this pass's
    (the sanitiser's), and the generated `.ico` and apple-touch strip to themselves.

Not reachable here: marks replaced before the upgrade. `upload_icon` keeps prior generations on
replace and `Storage` has no list(), so their keys are recorded nowhere (named in the ticket).
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from io import BytesIO

from sqlalchemy.ext.asyncio import AsyncSession

from core.icon_metadata import looks_ico, strip_ico
from core.image_metadata import STRIPPERS, StripRefused
from core.images import sniff_image
from core.media_metadata_backfill import Outcome
from core.storage import Storage
from models import SiteSettings


def _raster(data: bytes) -> tuple[str, str, Callable[[bytes, list[str]], bytes]] | None:
    sniffed = sniff_image(data)
    return None if sniffed is None else (sniffed[0], sniffed[1], STRIPPERS[sniffed[1]])


def _ico(data: bytes) -> tuple[str, str, Callable[[bytes, list[str]], bytes]] | None:
    return ("image/x-icon", "ico", strip_ico) if looks_ico(data) else None


#: column → (the stem of a fresh key, how to recognise and strip what it names)
_COLUMNS = {
    "icon_mark": ("icon-mark", _raster),
    "favicon_ico": ("favicon", _ico),
}


async def strip_site_icons(
    session: AsyncSession, storage: Storage, *, apply: bool
) -> list[Outcome]:
    """Report (and with `apply`, perform) the strip of the current mark and `.ico`.

    `Outcome.media_id` holds the column name. An SVG mark, or a column that is empty, is not
    reported at all: there is nothing of this pass's to say about it.
    """
    row = await session.get(SiteSettings, 1)
    report: list[Outcome] = []
    if row is None:
        return report
    for column, (stem, recognise) in _COLUMNS.items():
        key: str | None = getattr(row, column)
        if not key or key.lower().endswith(".svg"):
            continue
        out = Outcome(column, key, "clean")
        report.append(out)
        try:
            with storage.open(key) as fh:
                data = fh.read()
        except (OSError, ValueError) as exc:  # missing, or a key that escapes MEDIA_ROOT
            out.action, out.reason = "missing", type(exc).__name__
            continue
        kind = recognise(data)
        if kind is None:
            out.action, out.reason = "refused", "not a file this pass recognises"
            continue
        content_type, ext, strip = kind
        try:
            stripped = strip(data, out.dropped)
        except StripRefused as exc:
            out.action, out.reason = "refused", f"the container cannot be walked: {exc}"
            continue
        out.size_before, out.size_after = len(data), len(stripped)
        if stripped == data:
            out.dropped.clear()
            continue
        if not apply:
            out.action = "would strip"
            continue

        prefix = key.rpartition("/")[0] or "site"
        new_key = f"{prefix}/{stem}-{uuid.uuid4()}.{ext}"
        storage.save(new_key, BytesIO(stripped), content_type)
        setattr(row, column, new_key)
        if column == "icon_mark":
            row.icon_mark_mime = content_type
        await session.commit()
        out.action, out.new_key = "stripped", new_key
        try:
            storage.delete_with_renditions(key)
        except (OSError, ValueError):
            out.reason = f"the old file at {key!r} could not be deleted"
    return report
