"""Strip the metadata of every original already in a site's library (BACKLOG-0514, done-when 2).

Uploads, the byte restore and the seed strip from now on (`core.images.admit_image`). What was
stored before, and everything an import brings (the importer stays byte-exact: Orly's
condition 4), still carries its camera metadata. This pass cleans it.

DRY RUN FIRST. `apply=False` reads every original and reports what it would change, and writes
nothing: not a byte of storage, not a column. Running it with `apply=True` on a live site is
John's go (OPS-5). `scripts/strip_media_metadata.py` is the command.

SECURITY: what this defends against. The same disclosure `admit_image` closes at upload (GPS,
device serials, hidden thumbnails and motion clips in a public original), for the files that
predate it. Three choices follow from that:
  - A FRESH KEY for every changed original, as the byte restore takes. Originals are served
    `immutable`, and every cached rendition derives from the key, so rewriting in place would
    leave the old bytes in every cache that holds the old URL and a sideways rendition beside an
    upright original. The serve route resolves by the trailing uuid, so every reference holds.
  - THE OLD FILE IS DELETED, with its renditions, once the row points at the new one. Left on
    disk it is the same GPS behind a URL nobody serves, and a backup carries it out.
  - A file the stripper cannot walk is REPORTED, not touched. Upload refuses such a file; here it
    is already stored and published, so removing it is a decision for a person, not this pass.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from io import BytesIO

from sqlalchemy import asc, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.image_metadata import STRIPPERS, StripRefused
from core.images import probe_dimensions, sniff_image
from core.storage import Storage
from models import Media

logger = logging.getLogger(__name__)


@dataclass
class Outcome:
    """One row's result. `action`: clean | would strip | stripped | missing | refused."""

    media_id: str
    storage_key: str
    action: str
    size_before: int | None = None
    size_after: int | None = None
    dims_before: tuple[int | None, int | None] = (None, None)
    dims_after: tuple[int, int] | None = None
    dropped: list[str] = field(default_factory=list)
    new_key: str | None = None
    reason: str = ""


def _fresh_key(record: Media, ext: str) -> str:
    """`media/{slug}-s{token}-{uuid}.{ext}`: the old decorative slug, a token distinct per pass,
    the row's uuid last (the serve route reads it from there)."""
    prefix, _, name = record.storage_key.rpartition("/")
    stem = name.rsplit(".", 1)[0]
    slug = stem[:-36].rstrip("-") if stem.endswith(str(record.id)) else ""
    token = f"s{uuid.uuid4().hex[:8]}"
    head = f"{slug}-{token}" if slug else token
    return f"{prefix or 'media'}/{head}-{record.id}.{ext}"


async def strip_library(session: AsyncSession, storage: Storage, *, apply: bool) -> list[Outcome]:
    """Report (and with `apply`, perform) the strip for every media row, oldest first.

    Each applied row commits on its own, so an interrupted pass keeps what it finished and the
    next run picks up the rest: a stripped original strips to itself, and reports `clean`.
    """
    rows = (await session.execute(select(Media).order_by(asc(Media.created_at)))).scalars().all()
    report: list[Outcome] = []
    for record in rows:
        out = Outcome(
            str(record.id), record.storage_key, "clean", dims_before=(record.width, record.height)
        )
        report.append(out)
        try:
            with storage.open(record.storage_key) as fh:
                data = fh.read()
        except (OSError, ValueError) as exc:  # missing, or a key that escapes MEDIA_ROOT
            out.action, out.reason = "missing", type(exc).__name__
            continue
        sniffed = sniff_image(data)
        if sniffed is None:
            out.action, out.reason = "refused", "not an accepted raster image"
            continue
        content_type, ext = sniffed
        try:
            stripped = STRIPPERS[ext](data, out.dropped)
        except StripRefused as exc:
            out.action, out.reason = "refused", f"the container cannot be walked: {exc}"
            continue
        out.size_before, out.size_after = len(data), len(stripped)
        dims = probe_dimensions(stripped)
        out.dims_after = dims
        if stripped == data and (dims is None or dims == (record.width, record.height)):
            out.dropped.clear()
            continue
        if stripped == data:
            out.dropped = ["stored size recorded unrotated (Orientation)"]
        if not apply:
            out.action = "would strip"
            continue

        old_key, new_key = record.storage_key, _fresh_key(record, ext)
        storage.save(new_key, BytesIO(stripped), content_type)
        record.storage_key, record.content_type, record.size_bytes = (
            new_key,
            content_type,
            len(stripped),
        )
        if dims is not None:
            record.width, record.height = dims
        await session.commit()
        out.action, out.new_key = "stripped", new_key
        try:
            storage.delete_with_renditions(old_key)
        except (OSError, ValueError):
            # The row already points at the clean file, so nothing serves the old one; say so
            # rather than fail the pass, and name it for the person who removes it by hand.
            out.reason = f"the old original at {old_key!r} could not be deleted"
            logger.warning(
                "media %s stripped; its old original %r was not removed", record.id, old_key
            )
    return report
