"""Media endpoints — /api/media* (ADR-0009).

  POST   /api/media                       — upload (multipart). Validates,
                                             stores, rows it. Optional `page_id`
                                             form field attaches the new image to
                                             that page in one step. Editor tier:
                                             anywhere. Author: ONLY with the
                                             `page_id` of a page it owns
                                             (BACKLOG-0216, `_authorize_upload`).
  GET    /api/media                       — admin list (the whole media library).
  GET    /api/media/by-page/{page_id}     — admin list (images ON a page).
  POST   /api/media/by-page/{page_id}     — admin attach an existing image to a
                                             page (reuse). Idempotent.
  DELETE /api/media/by-page/{page_id}/{media_id}
                                          — admin detach (page link only; the
                                             image stays in the shared library).
  GET    /api/media/{id}                  — public fetch (streams the bytes).

SECURITY (Orly, ADR-0009):
  - Writes require editor tier or above (require_editor — agency/admin/editor;
    ADR-0027), exactly like page writes — with ONE exception (BACKLOG-0216, ADR-0027
    addendum 2026-09-24): an `author` may upload a NEW image onto a page it owns,
    per-account rate-limited, and nothing else here. Public can only GET an item —
    images are public on the rendered site.
  - We TRUST THE BYTES, NOT THE CLIENT. The MIME type is determined by sniffing
    magic bytes (`core.images.sniff_image`), never from the request Content-Type or filename.
    A file that isn't a recognized raster image is rejected (415). SVG is
    deliberately absent — it can carry script (XSS); re-add only behind sanitizing.
  - STORED bytes keep only Orly's metadata allowlist, GPS gone (`images.admit_image`, BACKLOG-0514).
  - Size is capped (MAX_UPLOAD_BYTES); one byte over → 413. We read at most
    cap+1 bytes so an oversized upload can't balloon memory.
  - The storage KEY is server-generated `media/{uuid}.{ext}` with ext from the
    SNIFFED type. The client filename is stored as display metadata only and
    never touches a path (path-traversal / key-injection defense).
  - The page↔image links (page_media) carry no bytes — attach/detach is a
    join-row write, admin-only, with both ids validated to exist (404 otherwise).
    Detach removes the LINK only; the upload stays in the shared library (reuse,
    never a silent cascade into the library — PQ-5).
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from io import BytesIO
from typing import Any

from fastapi import APIRouter, Depends, Form, Header, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import asc, delete, desc, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from core import media_referrers
from core.audit import record_event
from core.auth import ROLES_EDITOR_TIER, require_editor, require_user
from core.config import get_settings
from core.db import get_session
from core.errors import AppError
from core.images import (
    ALLOWED_VARIANT_HEIGHTS,
    ALLOWED_VARIANT_WIDTHS,
    DEFAULT_AVIF_QUALITY,
    DEFAULT_WEBP_QUALITY,
    HERO_AVIF_QUALITY,
    HERO_WEBP_QUALITY,
    admit_image,
    crop_key,
    crop_to_aspect,
    is_focal_crop_key,
    probe_dimensions,
    resize_to_height,
    resize_to_width,
)
from core.media_meta import MEDIA_TEXT_MAX, apply_media_update
from core.page_ownership import require_page_owner
from core.rate_limit import author_upload_limiter
from core.render_failures import FAILED_RENDERS_MAX as FAILED_RENDERS_MAX  # re-exported (tests)
from core.render_failures import _failed_recently, _remember_failure
from core.render_failures import _failed_renders as _failed_renders  # re-exported (tests)
from core.request_context import client_ip, request_id_of
from core.serving import IMMUTABLE_CACHE, STAND_IN_CACHE, stream_stored_file
from core.storage import Storage, get_storage
from models import Media, Page, page_media
from schemas.media import MediaAttach, MediaRead, MediaReferrerRead, MediaUpdate

router = APIRouter(prefix="/api/media", tags=["media"])
logger = logging.getLogger(__name__)

# --- Responsive-variant rendering controls (GALLERY-02 / Orly Medium) ---------
# The public `?w=` serve path renders a variant on a cache miss. Two controls keep
# that from being an availability lever:
#   1. A per-(variant_key) lock so concurrent cold-cache requests for the SAME
#      variant collapse to ONE render instead of N identical CPU burns.
#   2. A global semaphore bounding TOTAL concurrent renders, so a diverse-key burst
#      can't exhaust the threadpool (below) and starve every other request.
# And the render itself runs via run_in_threadpool, off the event loop, so a single
# large encode never blocks unrelated requests.
_VARIANT_RENDER_SEM = asyncio.Semaphore(4)
# Keyed by variant_key; each entry is (lock, holders + waiters). An entry exists ONLY while
# someone holds or waits on that key, and the last one out removes it (BACKLOG-0117). This
# comment used to claim the dict was bounded like the disk cache; it was never pruned, so
# every key a public `GET /api/media/...` ever minted left a Lock behind for the life of the
# process — media count × VARIANTS_PER_MEDIA (below), reachable without an account. Now its
# size is bounded by concurrent requests, which the render semaphore and the edge caps bound.
# Single event loop, and no await between the read and the write, so the count cannot race.
_variant_locks: dict[str, tuple[asyncio.Lock, int]] = {}


@asynccontextmanager
async def _variant_lock(key: str) -> AsyncIterator[None]:
    lock, users = _variant_locks.get(key, (asyncio.Lock(), 0))
    _variant_locks[key] = (lock, users + 1)
    try:
        async with lock:
            yield
    finally:
        _, users = _variant_locks[key]
        if users <= 1:
            del _variant_locks[key]
        else:
            _variant_locks[key] = (lock, users - 1)


def _vary_on_accept(resp: StreamingResponse) -> StreamingResponse:
    """Mark a response as content-negotiated. Non-optional: one URL now has an AVIF and a WebP
    representation, and a shared cache without this will hand the wrong one to the next
    visitor — which fails ONLY for the browser that cannot decode what it got."""
    resp.headers["Vary"] = "Accept"
    return resp


def _variant_cached(storage: Any, variant_key: str) -> bool:
    try:
        storage.open(variant_key).close()
        return True
    except FileNotFoundError:
        return False


class _RenderFailed(Exception):
    """The encoder or the save refused a variant; the route serves the original (0532)."""


def _render_blocking(
    storage: Any,
    source_key: str,
    variant_key: str,
    render: Callable[[bytes], bytes | None],
    after: Callable[[], None] | None = None,
) -> bool:
    """Read source → `render` → store, then `after`. Blocking I/O + CPU, so ALWAYS called via
    run_in_threadpool. One body for the width, height and crop paths, so they cannot drift.
    Returns False when no variant was produced (source already <= the size, undecodable, over the
    decode cap, or the source bytes are GONE) → the caller serves the original, which resolves a
    missing source to one honest 404 in stream_stored_file rather than a 500 from a threadpool.
    Raises `_RenderFailed` when the encoder or the save refuses: the caller remembers the key."""
    try:
        with storage.open(source_key) as fh:
            original = fh.read()
    except FileNotFoundError:
        return False
    try:
        variant = render(original)
        if variant is None:
            return False
        storage.save(variant_key, BytesIO(variant), "image/webp")
    except (OSError, ValueError, MemoryError) as exc:
        logger.warning("variant %r not rendered (%s); the original is served", variant_key, exc)
        raise _RenderFailed(variant_key) from exc
    if after is not None:
        # The focal-crop prune (0534): it must never raise, or a saved rendition becomes a 500.
        after()
    return True


async def _get_or_render(
    storage: Any,
    source_key: str,
    variant_key: str,
    render: Callable[[bytes], bytes | None],
    after: Callable[[], None] | None = None,
) -> bool:
    """Cache-or-render without blocking the event loop or letting concurrent cold-cache requests
    amplify CPU (GALLERY-02 / Orly Medium). True when a variant exists at `variant_key` (stream
    it), False when the caller should serve the original."""
    if _variant_cached(storage, variant_key):
        return True
    if _failed_recently(variant_key):
        return False
    async with _variant_lock(variant_key):
        # Re-check under the lock: a request we queued behind may have just rendered, or failed.
        if _variant_cached(storage, variant_key):
            return True
        if _failed_recently(variant_key):
            return False
        async with _VARIANT_RENDER_SEM:
            try:
                return await run_in_threadpool(
                    _render_blocking, storage, source_key, variant_key, render, after
                )
            except _RenderFailed:
                _remember_failure(variant_key)
                return False


async def get_or_render_variant(
    storage: Any,
    source_key: str,
    variant_key: str,
    width: int,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bool:
    """A width variant (`?w=`): downscale only, the derived height inside the encoder's limit."""
    return await _get_or_render(
        storage, source_key, variant_key, lambda b: resize_to_width(b, width, quality, fmt)
    )


# ── Height-based responsive variants (GALLERY-03 logo wall) ──────────────────
# The WIDTH-axis path bounds the wrong dimension for a fixed-HEIGHT row (see
# ALLOWED_VARIANT_HEIGHTS's comment): logo marks span every aspect ratio, so this keys on height
# instead, with the same lock, semaphore, threadpool and fallback.
async def get_or_render_height_variant(
    storage: Any,
    source_key: str,
    variant_key: str,
    height: int,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bool:
    return await _get_or_render(
        storage, source_key, variant_key, lambda b: resize_to_height(b, height, quality, fmt)
    )


# ── Server-side crop variants ────────────────────────────────────────────────
# Focal-point-aware cropped renditions at a fixed set of ALLOWLISTED aspects. Bounded
# EXACTLY like the downscale variants (Orly / GALLERY-02): a CLOSED set of aspects, a
# small width set, and — critically — the focal point QUANTIZED to a fixed grid BEFORE
# it enters the variant key, so a caller passing arbitrary fx/fy cannot flood the cache.
# The per-media bound is COMPUTED below (CROP_VARIANTS_PER_MEDIA, VARIANTS_PER_MEDIA) from
# every multiplier that reaches a key: aspect × width × focal grid² × quality token (`?use=
# hero` or not) × format (AVIF/WebP, from Accept). Today 5 × 2 × 11² × 2 × 2 = 4,840 crops,
# 4,880 variants in all. That is the KEY space, and 4,880 files of up to 193 KB was the disk
# bound until BACKLOG-0534 (0.3–0.5 GB an image, mintable anonymously). What PERSISTS is smaller:
# the centre's 40 crops, plus at most CROP_FOCAL_BUDGET focal crops per media, oldest out first
# (`_prune_focal_crops`). (726 here until 0117 was wrong); `test_the_per_media_variant_ceiling_
# is_computed_not_asserted` pins it, so a changed allowlist restates it. Non-hero images ask
# for the centre (0.5,0.5), a single focal bucket in practice. The aspects:
#   4x5 — mobile portrait cover crop (D-08): page/album og:image + hero mobile crop.
#   4x3 — pillar child-page card cover (ALBUM-03), John 2026-08-16: the card's box
#         (`.tlr-page-card-media`) went to 4:3 on 2026-08-15, so the source crop is 4:3 too,
#         not a 4:5 the browser trims. Its own entry: the hero's mobile crop and og:image
#         previews still want 4x5.
#   3x2 — body-image landscape crop (BLOCKS-05): every inline Image block renders at
#         this UNIFORM shape site-wide, server-cropped so the browser downloads a small
#         already-cropped rendition (no full-aspect download + client-side waste).
#   1x1 — the BLOG's square: post tiles on the index and the cover in the post's fold
#         (BACKLOG-0179, John 2026-09-21: "all images are 1:1 that we use for cover and
#         above the fold"). Its own entry, not a reuse: the other three keep their shapes.
#   16x9 — a gallery or a pillar's cards set to film stills (BACKLOG-0499; 4x5 and 1x1 serve
#         the other two choices). An `ar` not listed here falls through to the plain responsive
#         path (an UNCROPPED downscale): no 400, no error; the allowlist is the sole gate.
CROP_ASPECTS: dict[str, tuple[int, int]] = {
    "4x5": (4, 5),
    "3x2": (3, 2),
    "4x3": (4, 3),
    "1x1": (1, 1),
    "16x9": (16, 9),
}
CROP_VARIANT_WIDTHS = (400, 900)  # 1x-ish and 2x-ish renditions (each aspect)
FOCAL_QUANTUM = 0.1  # focal snapped to the nearest 10% before keying + cropping
FOCAL_BUCKETS = round(1 / FOCAL_QUANTUM) + 1  # 0.0 … 1.0 inclusive, per axis
_QUALITY_TOKENS = 2  # the default quality, or the hero's (`?use=hero`) — `qtag` in each key
_FORMATS = 2  # AVIF or WebP, chosen from the Accept header — `ext` in each key
CROP_VARIANTS_PER_MEDIA = (
    len(CROP_ASPECTS) * len(CROP_VARIANT_WIDTHS) * FOCAL_BUCKETS**2 * _QUALITY_TOKENS * _FORMATS
)
VARIANTS_PER_MEDIA = CROP_VARIANTS_PER_MEDIA + _QUALITY_TOKENS * _FORMATS * (
    len(ALLOWED_VARIANT_WIDTHS) + len(ALLOWED_VARIANT_HEIGHTS)
)
# Focal crops (any fx/fy but the centre) kept per media: a hero, a card and a cover, each in two
# aspects, two widths and both formats, with room to spare (design: docs/plans/2026-12-02-0534-…).
CROP_FOCAL_BUDGET = 48
# One focal point's working set (every crop at one fx/fy): the budget must hold it or a page's crops
# evict each other. Pinned in test_the_focal_budget_holds_one_focal_points_working_set.
CROP_FOCAL_WORKING_SET = len(CROP_ASPECTS) * len(CROP_VARIANT_WIDTHS) * _FORMATS * _QUALITY_TOKENS


def _quantize_focal(v: float | None) -> float:
    """Snap a 0..1 focal coord to the fixed grid — the crop-variant cache bound."""
    if v is None:
        return 0.5
    return round(min(1.0, max(0.0, v)) / FOCAL_QUANTUM) * FOCAL_QUANTUM


def _prune_focal_crops(storage: Any, source_key: str, keep: str) -> None:
    """Hold one media's focal crops to CROP_FOCAL_BUDGET, oldest written first out (BACKLOG-0534).
    `keep`, the crop just written, always stays. Eviction is by WRITE time (mtime; storage keeps
    no read time). It must never raise: it runs after the visitor's rendition is written, so a
    failure is logged and the next prune tries again."""
    try:
        focal = sorted(
            (mtime, key)
            for key, mtime in storage.renditions(source_key)
            if key != keep and is_focal_crop_key(key)
        )
        for _mtime, key in focal[: max(0, len(focal) + 1 - CROP_FOCAL_BUDGET)]:
            storage.delete(key)
    except Exception as exc:  # never raise: the docstring says why
        logger.warning("focal crops of %r not pruned (%s)", source_key, exc)


async def get_or_render_crop(
    storage: Any,
    source_key: str,
    variant_key: str,
    width: int,
    aspect_w: int,
    aspect_h: int,
    fx: float,
    fy: float,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bool:
    """A focal `aspect_w:aspect_h` crop: the same lock + render bound as the downscale paths, off
    the event loop. The aspect is a CROP_ASPECTS value from the serve route, never author-supplied
    width/height. A crop away from the centre is held to the media's budget once written."""
    focal = (fx, fy) != (0.5, 0.5)
    return await _get_or_render(
        storage,
        source_key,
        variant_key,
        lambda b: crop_to_aspect(b, width, aspect_w, aspect_h, fx, fy, quality, fmt),
        (lambda: _prune_focal_crops(storage, source_key, variant_key)) if focal else None,
    )


def _stream_variant(
    produced: bool, variant_key: str, content_type: str, source_key: str, source_type: str
) -> StreamingResponse:
    """The rendition with `Vary: Accept`; the original when none was produced (never upscale,
    never 500), or when it went between the cache check and the open (a focal crop evicted by
    the budget, BACKLOG-0534): never a 404 for an image the page names. Only an original that
    needs no rendition is immutable; a stand-in for a failed or evicted one is short-lived."""
    if produced:
        try:
            variant = stream_stored_file(variant_key, content_type, warn_missing=False)
            return _vary_on_accept(variant)
        except AppError:
            stand_in = True
    else:
        stand_in = _failed_recently(variant_key)
    cache = STAND_IN_CACHE if stand_in else IMMUTABLE_CACHE
    return stream_stored_file(source_key, source_type, cache_control=cache)


# Bound at import to keep Depends(...) / Form(...) out of signature defaults
# (ruff B008). FastAPI evaluates them on every request regardless.
_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)
_USER_DEP = Depends(require_user)
_PAGE_ID_FORM = Form(default=None)
_NAME_FORM = Form(default=None)


def _slugify(name: str) -> str:
    """Strict, keyword-safe slug from a user-supplied image name. ONLY [a-z0-9-]
    survive — every other character (dots and slashes included) collapses to a
    hyphen, so the result can never carry a path separator or `..` into the
    storage key (path-traversal / key-injection defense, ADR-0009; LocalStorage.
    _resolve is the second line). Capped to keep keys sane. Empty when the name has
    no usable characters — the caller then falls back to a uuid-only key.
    """
    s = re.sub(r"[^a-z0-9]+", "-", name.strip().lower())
    return s.strip("-")[:60]


def _to_read(m: Media, bytes_present: bool | None = None) -> MediaRead:
    return MediaRead(
        id=m.id,
        url=get_storage().url_for(m.storage_key),
        filename=m.filename,
        content_type=m.content_type,
        size_bytes=m.size_bytes,
        width=m.width,
        height=m.height,
        **{field: getattr(m, field) for field in MEDIA_TEXT_MAX},  # alt, caption, credit, link
        created_at=m.created_at,
        bytes_present=bytes_present,
    )


def _bytes_present(storage: Storage, key: str) -> bool:
    """`Storage.exists` with the same stance as `core.media_integrity`: a backend that
    cannot answer for a key is not evidence the bytes are there."""
    try:
        return storage.exists(key)
    except OSError:
        return False


async def _page_or_404(session: AsyncSession, page_id: uuid.UUID) -> Page:
    """The page `page_id` names, or 404. Keeps a bad id from creating an orphan
    link — and, on upload, from leaving orphaned bytes in storage."""
    page = await session.get(Page, page_id)
    if page is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    return page


async def _require_page(session: AsyncSession, page_id: uuid.UUID) -> None:
    """404 unless `page_id` names an existing page (`_page_or_404`, result unused)."""
    await _page_or_404(session, page_id)


async def _authorize_upload(
    session: AsyncSession, page_id: uuid.UUID | None, claims: dict[str, Any]
) -> None:
    """Who may put new image bytes on this site, and where (BACKLOG-0216, ADR-0027 addendum).

    WHAT:
      - editor tier (`agency`/`admin`/`editor`): anywhere, `page_id` optional — unchanged.
      - `author`: ONLY onto a page it owns. `page_id` is REQUIRED; the page must exist
        (404) and `Page.author` must be the caller (403, `require_page_owner`); then a
        per-ACCOUNT budget (`author_upload_limiter`, 429).
      - any other role: 403. Fail closed — this route opened from `require_editor` to
        `require_user`, and a role this function has not heard of must not inherit the
        wider door by accident.

    WHY: an author (a guest writer, the RockstarPodcast pipeline) could already point its
    own post at a Cover Image but could not supply one. It gains exactly that and nothing
    more: no library-wide upload, no attach-from-library, no delete, no byte restore —
    those routes stay `require_editor`.

    WHAT IT DEFENDS AGAINST, and why it runs FIRST in the handler, before the body is read
    into memory or anything touches storage:
      - an author planting an image on someone else's page (IDOR on `page_id`) — the
        ownership key is server-side (`Page.author` vs the session's `sub`), nothing the
        caller sends can move it;
      - an author filling the library with page-less orphans (no `page_id`) that nobody's
        page lists and nobody reviews;
      - a leaked author credential filling the disk — the hourly per-account budget.
    Starlette has already SPOOLED the multipart body to a temp file by the time any
    dependency runs (that is true of every upload route, editor ones included, and the edge
    caps the body size); what this ordering guarantees is that a refused caller's bytes are
    never read into the process, never sniffed by Pillow, and never written to storage.
    """
    role = claims.get("role")
    if role in ROLES_EDITOR_TIER:
        if page_id is not None:
            await _require_page(session, page_id)
        return
    if role != "author" or page_id is None:
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)
    require_page_owner(await _page_or_404(session, page_id), claims)
    # Counted only once the caller has proved it may upload here: a refused request writes
    # nothing, so it needs no budget, and counting refusals would let a stranger's probing
    # spend the author's allowance. `sub` is a str — `require_user` refused anything else.
    if not author_upload_limiter.check(str(claims["sub"])):
        raise AppError("RATE_LIMITED", status=status.HTTP_429_TOO_MANY_REQUESTS)


@router.post("", status_code=status.HTTP_201_CREATED, response_model=MediaRead)
async def upload_media(
    request: Request,
    file: UploadFile,
    page_id: uuid.UUID | None = _PAGE_ID_FORM,
    name: str | None = _NAME_FORM,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _USER_DEP,
) -> MediaRead:
    # Authorize — and validate the optional attach target — BEFORE reading or storing
    # bytes, so a refused caller or a bad page_id never leaves a file in storage.
    await _authorize_upload(session, page_id, claims)

    cap = get_settings().MAX_UPLOAD_BYTES
    # Read at most cap+1 — one byte over the limit is enough to reject without
    # buffering an unbounded upload into memory.
    data = await file.read(cap + 1)
    if len(data) > cap:
        raise AppError("FILE_TOO_LARGE", status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    admitted = admit_image(data)  # sniffed, and stripped of camera metadata (BACKLOG-0514)
    if admitted is None:
        raise AppError("UNSUPPORTED_MEDIA_TYPE", status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE)
    data, content_type, ext = admitted

    # AEO: a user-supplied name gives the URL keyword value. We slugify it hard
    # (only [a-z0-9-]) and fold it AHEAD of the uuid in the storage key, so the
    # public URL reads /api/media/{slug}-{uuid}.{ext} — keyword-rich, while the
    # trailing uuid still guarantees uniqueness and the slug can carry no path
    # separator. No name (or an empty slug) → a plain uuid key, exactly as before.
    media_id = uuid.uuid4()
    slug = _slugify(name) if name else ""
    stem = f"{slug}-{media_id}" if slug else f"{media_id}"
    storage_key = f"media/{stem}.{ext}"
    get_storage().save(storage_key, BytesIO(data), content_type)

    # Intrinsic dimensions, recorded at upload (MEDIA-DIM). Header-only probe, no decode.
    #
    # CORRECTED (Orly, F-5): an earlier version of this comment claimed `_open_header`'s
    # bomb bound and format allowlist "already ran inside sniff_image's sibling path
    # above". They did not — `sniff_image` is magic-byte matching and never touches
    # Pillow. This call is therefore the FIRST Pillow decode on upload bytes, which it was
    # not before MEDIA-DIM. It is header-only, bounded by MAX_DECODE_PIXELS and
    # ACCEPTED_FORMATS, behind authentication (editor tier, or since BACKLOG-0216 an author
    # uploading onto its own page — the author tier reaches this parser too, which is why the
    # bounds above are the control, not the role), and the same bytes already reached Pillow
    # on the first `?w=`/`?h=` serve — so this moves WHEN Pillow sees them, not WHETHER.
    #
    # It adds no second validation gate: it returns None rather than raising, so an
    # odd-but-accepted file still uploads and simply carries no dimensions.
    dimensions = probe_dimensions(data)

    record = Media(
        id=media_id,
        # Display name: the user-supplied name if given, else the client filename.
        # Display-only; never used in a path (the slug above is the path-safe form).
        filename=((name or file.filename) or f"{media_id}.{ext}")[:255],
        content_type=content_type,
        size_bytes=len(data),
        storage_key=storage_key,
        width=dimensions[0] if dimensions else None,
        height=dimensions[1] if dimensions else None,
    )
    session.add(record)
    await session.flush()  # persist the media row (FK target) before the link
    if page_id is not None:
        await session.execute(insert(page_media).values(page_id=page_id, media_id=media_id))
    await session.commit()
    if claims.get("role") == "author":
        # WHO put these bytes here (Orly, 0216 review O-2). A `Media` row has no uploader
        # column, so without this an author-tier upload — the tier a leaked pipeline
        # credential lands in — is attributable only by inference from the page it hangs off.
        # Written AFTER the upload commits and with its own commit: `record_event` rolls the
        # session back on an audit failure, which must never take the upload with it (and
        # never raises, so an audit outage cannot fail a good upload — AC-SEC03.B4). Author
        # tier only: editor-tier uploads include whole-site migrations, hundreds per import,
        # and hold the entire library anyway.
        await record_event(
            session,
            action="media.upload_author",
            actor=str(claims.get("sub")),
            actor_ip=client_ip(request),
            target_type="media",
            target_id=str(media_id),
            request_id=request_id_of(request),
            detail={"page_id": str(page_id), "size_bytes": len(data)},
        )
    await session.refresh(record)
    return _to_read(record, True)


@router.get("", response_model=list[MediaRead])
async def list_media(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[MediaRead]:
    """The whole media library — the editor's 'all images' list."""
    rows = (await session.execute(select(Media).order_by(desc(Media.created_at)))).scalars().all()
    return [_to_read(m) for m in rows]


@router.get("/by-page/{page_id}", response_model=list[MediaRead])
async def list_page_media(
    page_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[MediaRead]:
    """Images attached to a page — the editor's 'on this page' list, ordered by
    in-page sort_order then newest-first."""
    await _require_page(session, page_id)
    stmt = (
        select(Media)
        .join(page_media, page_media.c.media_id == Media.id)
        .where(page_media.c.page_id == page_id)
        .order_by(asc(page_media.c.sort_order), desc(Media.created_at))
    )
    rows = (await session.execute(stmt)).scalars().all()
    # BACKLOG-0144 — the importers dedupe against THIS list by deterministic name and used
    # to trust a match outright. A persisted DB plus a wiped media volume then produced a
    # complete-looking site with every image 404, and nothing on this surface said so. One
    # `exists()` per attached row is the cost of the listing telling the truth.
    storage = get_storage()
    return [_to_read(m, _bytes_present(storage, m.storage_key)) for m in rows]


@router.put("/{media_id}/bytes", response_model=MediaRead)
async def restore_media_bytes(
    media_id: uuid.UUID,
    file: UploadFile,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> MediaRead:
    """Put bytes back under an existing row whose bytes are gone (BACKLOG-0144).

    In place, so the id — referenced from blocks, galleries, `hero_media_id`, card and
    thumbnail fields — stays valid and nothing drifts. Deliberately NOT a general
    "replace this image": a row that still has its bytes answers 409, so this cannot be
    used to swap a published picture under an unchanged id. Same gates as upload (editor
    tier, size cap, sniffed type; the request's Content-Type and filename are never
    trusted). The storage key keeps its stem; the extension follows the sniffed type, so a
    row restored from a re-encode of the original serves under an honest extension.
    """
    record = await session.get(Media, media_id)
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    storage = get_storage()
    # NOT `_bytes_present`: that helper maps "cannot answer" to False, which is right for a
    # listing (unknown is not evidence of presence) and inverted here — an unreadable media
    # dir would let the 409 guard pass and overwrite a live image. Unknown refuses.
    try:
        present = storage.exists(record.storage_key)
    except OSError as e:
        raise AppError("STORAGE_UNAVAILABLE", status=status.HTTP_503_SERVICE_UNAVAILABLE) from e
    if present:
        raise AppError("BYTES_PRESENT", status=status.HTTP_409_CONFLICT)

    cap = get_settings().MAX_UPLOAD_BYTES
    data = await file.read(cap + 1)
    if len(data) > cap:
        raise AppError("FILE_TOO_LARGE", status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
    admitted = admit_image(data)  # sniffed, and stripped of camera metadata (BACKLOG-0514)
    if admitted is None:
        raise AppError("UNSUPPORTED_MEDIA_TYPE", status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE)
    data, content_type, ext = admitted

    # A FRESH key stem, not the old one with a new extension. Every cached rendition
    # (`{key}@{w}.webp`, `@h{h}`, the crop keys) derives from the storage key, and storage
    # cannot enumerate siblings to invalidate them — so a restore onto the old stem could
    # serve the new original beside a surviving old thumbnail. The serve route resolves by
    # the trailing uuid of the stem, so the id and every reference to it hold; only the
    # decorative prefix changes. Same shape as upload's `{slug}-{uuid}` with a restore token
    # between them, distinct per restore.
    prefix = record.storage_key.rsplit("/", 1)[0]
    storage_key = f"{prefix}/{_slugify(record.filename)}-r{uuid.uuid4().hex[:8]}-{record.id}.{ext}"
    storage.save(storage_key, BytesIO(data), content_type)
    dimensions = probe_dimensions(data)
    record.storage_key = storage_key
    record.content_type = content_type
    record.size_bytes = len(data)
    record.width = dimensions[0] if dimensions else None
    record.height = dimensions[1] if dimensions else None
    await session.commit()
    await session.refresh(record)
    return _to_read(record, True)


@router.patch("/{media_id}", response_model=MediaRead)
async def update_media(
    media_id: uuid.UUID,
    body: MediaUpdate,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> MediaRead:
    """Edit a library item's alt, caption, credit and credit link after upload (0251, 0342).

    Upload was the only writer of a picture's metadata, so a missing or wrong description
    could be fixed only by a direct DB write or a re-upload under a new id (every placement
    re-done by hand). Editor tier, like the library itself: a picture is shared across pages,
    so its description is not any one author's to set. Audited: the old and new length (never
    the text itself — the audit log carries event context, not content).
    """
    record = await session.get(Media, media_id)
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    detail = await apply_media_update(session, record, body.model_dump(exclude_unset=True))
    await session.commit()
    await record_event(
        session,
        action="media.update",
        actor=str(claims.get("sub")),
        actor_ip=client_ip(request),
        target_type="media",
        target_id=str(media_id),
        request_id=request_id_of(request),
        detail=detail,
    )
    await session.refresh(record)
    return _to_read(record)


@router.post("/by-page/{page_id}", status_code=status.HTTP_201_CREATED, response_model=MediaRead)
async def attach_media(
    page_id: uuid.UUID,
    body: MediaAttach,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> MediaRead:
    """Attach an existing library image to a page (reuse). Idempotent — a repeat
    attach is a no-op, not a duplicate (the composite PK is the DB backstop; the
    explicit pre-check keeps the SQLite test path honest)."""
    await _require_page(session, page_id)
    media = await session.get(Media, body.media_id)
    if media is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    already = (
        await session.execute(
            select(page_media.c.media_id).where(
                page_media.c.page_id == page_id,
                page_media.c.media_id == body.media_id,
            )
        )
    ).scalar_one_or_none()
    if already is None:
        await session.execute(insert(page_media).values(page_id=page_id, media_id=body.media_id))
        await session.commit()
    return _to_read(media)


@router.delete("/by-page/{page_id}/{media_id}", status_code=status.HTTP_204_NO_CONTENT)
async def detach_media(
    page_id: uuid.UUID,
    media_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    """Detach an image from a page. Removes the page↔image LINK only — the upload
    stays in the shared library, reusable on other pages (PQ-5: never a silent
    cascade into the library). 404 if the link wasn't there."""
    linked = (
        await session.execute(
            select(page_media.c.media_id).where(
                page_media.c.page_id == page_id,
                page_media.c.media_id == media_id,
            )
        )
    ).scalar_one_or_none()
    if linked is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    await session.execute(
        delete(page_media).where(
            page_media.c.page_id == page_id,
            page_media.c.media_id == media_id,
        )
    )
    await session.commit()


@router.get("/in-use", response_model=dict[str, list[MediaReferrerRead]])
async def media_in_use(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> dict[str, list[MediaReferrerRead]]:
    """Every media id something names → what names it (BACKLOG-0198). ONE pass, so the
    Images tab can offer Delete only on the uploads nothing uses and say "in use: N" on the
    rest — the same walk the delete consults, so the button and the refusal cannot disagree.
    Ids nothing names are absent, not present-and-empty."""
    return {
        mid: [MediaReferrerRead(**r.as_dict()) for r in refs]
        for mid, refs in (await media_referrers.index(session)).items()
    }


@router.delete("/{media_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_media(
    media_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    """Delete an upload — the row and its bytes, renditions included (BACKLOG-0198).

    REFUSED while anything names it: a page link, a hero, a thumbnail, an image block, a
    site gallery, or a module's own reference (the strip's mark, an option value's picture,
    a provider's portrait). The refusal is `MEDIA_IN_USE` with the referrers in
    `error.details.referrers`, each with a place to go — the merchant unpicks, then deletes;
    nothing cascades into a page (PQ-5, DOD-5). `detach_media` above stays the way to remove
    a LINK; this is the way to remove the UPLOAD.

    The bytes go in the same request as the row, and their absence is not an error: a row
    whose bytes are already gone (BACKLOG-0144) is exactly the row a merchant most wants to
    be rid of. An export taken before this call still carries the row — an export is a
    snapshot, and importing it re-creates the upload; that is correct and stated.
    """
    record = (await session.execute(select(Media).where(Media.id == media_id))).scalar_one_or_none()
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    in_use = await media_referrers.referrers(session, media_id)
    if in_use:
        raise AppError(
            "MEDIA_IN_USE",
            status=status.HTTP_409_CONFLICT,
            details={"referrers": media_referrers.describe(in_use)},
        )
    storage_key = record.storage_key
    await session.delete(record)
    await session.commit()
    # After the commit, so a storage failure can never leave a row that names bytes we
    # removed; the reverse (bytes that outlive a row) is a leak, not a lie, and the same
    # condition `check_media_integrity` already tolerates — so it is logged, not raised: the
    # delete the caller asked for HAS happened, and a 500 here would say it had not (Orly).
    try:
        await run_in_threadpool(get_storage().delete_with_renditions, storage_key)
    except (OSError, ValueError):
        logger.warning("media %s deleted; its bytes at %r were not removed", media_id, storage_key)


@router.get("/{filename}")
async def serve_media(
    filename: str,
    w: int | None = Query(default=None),
    h: int | None = Query(default=None),
    ar: str | None = Query(default=None),
    fx: float | None = Query(default=None),
    fy: float | None = Query(default=None),
    use: str | None = Query(default=None),
    accept: str = Header(default=""),
    session: AsyncSession = _SESSION_DEP,
) -> StreamingResponse:
    # `?w=` (optional) requests a responsive WebP rendition (GALLERY-01 / AC-5):
    # downscaled, cached, served small — galleries use it for thumbnails while the
    # lightbox loads the bare original. The width is honored ONLY if it is in the
    # fixed allowlist (ALLOWED_VARIANT_WIDTHS); any other value falls through to the
    # original — so one image yields at most |allowlist| cached variants (the
    # cache-flooding / DoS bound, Orly), and we never upscale (resize_to_width
    # returns None when the source is already smaller → we serve the original).
    #
    # The public URL is /api/media/{slug}-{uuid}.{ext}: the slug (AEO) and the extension
    # (cache-friendly, names the type) are decorative. The uuid is ALWAYS the stem's trailing 36
    # chars; a bare /api/media/{uuid}.{ext} still works. A non-uuid tail → 404, not a noisy 422.
    stem = filename.rsplit(".", 1)[0]
    try:
        media_id = uuid.UUID(stem[-36:])
    except ValueError:
        # Junk tail → a plain 404; `from None` drops the chain (expected input, not a fault).
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND) from None
    record = await session.get(Media, media_id)
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    # BACKLOG-0305: END THE READ BEFORE YOU WAIT. A cold rendition queues on the render semaphore,
    # and a read left open held a pooled connection for the whole wait (six queued reads, six of the
    # pool's 15). Copy out the two strings, commit, and never touch `session` or `record` again.
    source_key, source_type = record.storage_key, record.content_type
    del record
    await session.commit()

    storage = get_storage()

    # `?use=` selects the ENCODE QUALITY from a closed set, and nothing else. It is a token,
    # not a number, for the same reason `w` is an allowlist: a free `?q=` would let any caller
    # mint an unbounded number of cached renditions of every image — the cache-flooding bound
    # this module is built around (Orly / GALLERY-02). The set has two members, so the per-media
    # variant bound doubles and stays a fixed constant.
    #
    # An unrecognised token falls back to DEFAULT quality rather than 400-ing, matching how an
    # unlisted `ar` falls through — but note the comment at ALLOWED_VARIANT_WIDTHS: that silent
    # fall-through is a shape this codebase has already been bitten by, and it is tolerable
    # here ONLY because the failure is "slightly larger file", never "wrong image".
    # FORMAT NEGOTIATION. AVIF where the client says it can decode it, WebP everywhere else —
    # measured at -28% on the hero (238,320 -> 171,327 B) and, because our WebP path runs
    # `method=6`, it is also FASTER to encode. ~93% of browsers take AVIF; the rest are served
    # exactly what they were before.
    #
    # Driven by the Accept header, NOT by a query parameter, because the URL must stay the same
    # for both: the hero's `<link rel=preload>` and its CSS `background-image` have to request a
    # byte-identical URL or the browser fetches the image twice, and a format token in the URL
    # would mean the preload guessing what the CSS will ask for.
    #
    # `Vary: Accept` is therefore MANDATORY on any response this produces, and is set below. One
    # URL now has two representations; without Vary, any shared cache between us and the visitor
    # can hand an AVIF body to a browser that cannot decode it, and the image silently fails to
    # render for that visitor only.
    wants_avif = "image/avif" in accept
    fmt = "AVIF" if wants_avif else "WEBP"
    ext = "avif" if wants_avif else "webp"
    content_type = f"image/{ext}"
    if wants_avif:
        quality = HERO_AVIF_QUALITY if use == "hero" else DEFAULT_AVIF_QUALITY
        default_quality = DEFAULT_AVIF_QUALITY
    else:
        quality = HERO_WEBP_QUALITY if use == "hero" else DEFAULT_WEBP_QUALITY
        default_quality = DEFAULT_WEBP_QUALITY

    # Server-side crop path: an allowlisted aspect (CROP_ASPECTS) + an allowlisted crop
    # width render a focal-point-aware rendition at that aspect. The focal point is
    # QUANTIZED before it enters the key, so arbitrary fx/fy can't flood the cache (bound
    # documented at CROP_ASPECTS). A miss (undecodable / over the decode cap) serves the original.
    if ar in CROP_ASPECTS and w is not None and w in CROP_VARIANT_WIDTHS:
        aspect_w, aspect_h = CROP_ASPECTS[ar]
        qfx = _quantize_focal(fx)
        qfy = _quantize_focal(fy)
        # The quality token is IN THE KEY. Without it the first request to arrive decides
        # what every later one gets: a q70 hero render would be served to a content request
        # asking for q82, and vice versa, with no way to tell from the URL which you had.
        qtag = "" if quality == default_quality else f"-q{quality}"
        variant_key = crop_key(source_key, w, ar, qfx, qfy, qtag, ext)
        produced = await get_or_render_crop(
            storage, source_key, variant_key, w, aspect_w, aspect_h, qfx, qfy, quality, fmt
        )
        return _stream_variant(produced, variant_key, content_type, source_key, source_type)

    # Responsive variant path: only for an allowlisted width. Cached under a key
    # derived from the original's (a uuid-bearing, immutable key), so the variant
    # is itself content-addressed + immutable.
    if w is not None and w in ALLOWED_VARIANT_WIDTHS:
        # Same reasoning as the crop key above. The DEFAULT quality keeps the bare
        # `@{w}.webp` name it has always had, so every variant already rendered and cached on
        # a live instance stays valid and is not re-encoded on upgrade.
        qtag = "" if quality == default_quality else f"-q{quality}"
        variant_key = f"{source_key}@{w}{qtag}.{ext}"
        # Cache-or-render off the event loop, with same-key collapse + a global
        # render bound (see get_or_render_variant). On a miss that produces nothing
        # (source already <= w, or undecodable / over the decode cap) serve the
        # original — never upscale, never 500.
        produced = await get_or_render_variant(
            storage, source_key, variant_key, w, quality, fmt
        )
        return _stream_variant(produced, variant_key, content_type, source_key, source_type)

    # Responsive HEIGHT variant path (GALLERY-03 logo wall): the same rule as the width
    # path, on the other axis. `?h=` and `?w=` are never sent together by any caller
    # today, so no precedence rule is needed between them — this branch simply comes
    # after the width one in source order.
    if h is not None and h in ALLOWED_VARIANT_HEIGHTS:
        qtag = "" if quality == default_quality else f"-q{quality}"
        height_variant_key = f"{source_key}@h{h}{qtag}.{ext}"
        produced = await get_or_render_height_variant(
            storage, source_key, height_variant_key, h, quality, fmt
        )
        return _stream_variant(produced, height_variant_key, content_type, source_key, source_type)

    # Stream with immutable + nosniff headers — the shared serving helper owns
    # that policy (the nosniff XSS defense is documented there, ADR-0016 M-1).
    return stream_stored_file(source_key, source_type)
