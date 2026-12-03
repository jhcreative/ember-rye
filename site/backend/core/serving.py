"""Stream a stored file as an immutable, sniff-proof HTTP response.

Both the media library (`routers/media.py`) and the brand-logo pipeline
(`routers/site_settings.py`) serve image bytes out of the storage backend with
the SAME two headers, so the logic lives here once (PQ-4, DRY).

SECURITY — `X-Content-Type-Options: nosniff` is load-bearing (Orly, ADR-0016
M-1): the content type we send is server-determined, but without `nosniff` a
browser may sniff a polyglot (image+HTML) and render it as HTML → stored XSS.
Keep it on every byte-serving response, permanently.

The bytes are content-addressed and immutable (the storage key carries a uuid),
so `Cache-Control: ...immutable` is safe and maximally cache-friendly.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator

from fastapi import status
from fastapi.responses import StreamingResponse

from core.errors import AppError
from core.storage import get_storage

_log = logging.getLogger(__name__)

_CHUNK = 65536  # 64 KiB — stream, don't buffer the whole file into memory.

IMMUTABLE_CACHE = "public, max-age=31536000, immutable"

#: An original served in place of a rendition that failed or was evicted (BACKLOG-0532, 0534).
#: It answers the rendition's URL as a stand-in, so it must not be kept as that URL for a year:
#: a minute, and the next request asks again (a remembered failure makes that ask cheap).
STAND_IN_CACHE = "public, max-age=60"


def stream_stored_file(
    storage_key: str,
    content_type: str,
    *,
    cache_control: str = IMMUTABLE_CACHE,
    warn_missing: bool = True,
) -> StreamingResponse:
    """Open `storage_key` from the active storage backend and stream it.

    The caller is responsible for having resolved a TRUSTED key (a row's
    `storage_key`, or a server-generated logo key) — this function does not
    accept a client path. `LocalStorage._resolve` is the second line of the
    path-traversal defense regardless.

    A key whose bytes are GONE resolves to 404, not 500. The row promised a file and
    storage does not have it, so the *resource* is genuinely absent — 500 would claim the
    server is broken, which is both untrue and unactionable for the client. This is not a
    theoretical state: `postgres-data` is a host bind-mount and `media-data` is a named
    docker volume (ADR-0049 era), so they have DIFFERENT lifecycles — `docker compose
    down -v`, a volume prune, or a restore of one and not the other leaves every media row
    pointing at bytes that no longer exist. Before this, that desync 500'd every image on
    the site.

    It IS an operational fault even though it is not a client fault, so it is logged at
    WARNING with the key. A silent 404 here would hide a half-restored instance. The one
    caller that expects a key to go missing, a rendition the focal-crop budget evicted
    (BACKLOG-0534), passes `warn_missing=False`: that is the budget working, not a restore.

    `cache_control` is the year-long immutable default for content-addressed bytes; an
    original standing in for a rendition passes `STAND_IN_CACHE` instead.
    """
    try:
        fh = get_storage().open(storage_key)
    except FileNotFoundError:
        if not warn_missing:
            raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND) from None
        _log.warning(
            "storage key %r is referenced by a row but missing from storage — serving 404. "
            "Check that the media volume and the database were restored together.",
            storage_key,
        )
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND) from None

    def _chunks() -> Iterator[bytes]:
        try:
            while True:
                chunk = fh.read(_CHUNK)
                if not chunk:
                    break
                yield chunk
        finally:
            fh.close()

    return StreamingResponse(
        _chunks(),
        media_type=content_type,
        headers={"Cache-Control": cache_control, "X-Content-Type-Options": "nosniff"},
    )
