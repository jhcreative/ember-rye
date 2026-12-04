"""Site settings — /api/site-settings (the Editor **Site** tab's published config).

  GET /api/site-settings  — PUBLIC. The footer + structured data read the
                            published contact info; no auth (it is public info).
  PUT /api/site-settings  — admin. Shared by the Site tab's contact-info form AND
                            the site-galleries / site-feeds tabs, each of which
                            autosaves only its own field. PATCH semantics: a field
                            absent from the wire is left unchanged; a field sent as
                            `null` is cleared (see `body.model_dump(exclude_unset)`
                            below).

Singleton (id = 1, seeded by migration 0010), so GET always returns the row and
PUT is always an UPDATE (never an INSERT branch). Values are trimmed; an empty
string is normalised to NULL so a blank field doesn't publish whitespace.
"""

from __future__ import annotations

import re
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth import require_editor
from core.config import get_settings
from core.contrast import AA_NORMAL_TEXT, contrast_ratio
from core.db import get_session
from core.errors import AppError
from core.icon_metadata import looks_ico, strip_ico
from core.icons import ICON_MIN_SOURCE_PX, IconError, generate_favicons
from core.image_metadata import StripRefused
from core.images import DEFAULT_WEBP_QUALITY, LogoError, _open, admit_image
from core.media_dimensions import media_dimensions_for
from core.registry_dates import stamp_created_at
from core.serving import stream_stored_file
from core.storage import get_storage
from core.svg_safe import SvgError, sanitize_svg
from models import Media, SiteSettings
from routers.media import get_or_render_variant
from schemas.feed_writes import feed_problems
from schemas.galleries import MAX_ITEMS_PER_GALLERY
from schemas.site_settings import (
    MAX_SITE_GALLERIES,
    MediaDimensions,
    SiteSettingsRead,
    SiteSettingsUpdate,
)

#: Hard ceiling on how many media ids the public `media_dimensions` sidecar will look up
#: in one read. Derived from what a PUT may legitimately store (20 galleries x 60 items),
#: but applied independently BECAUSE the write bound does not govern a column the importer
#: can write past it — see `_gallery_media_dimensions` (Orly, F-2).
_MAX_SIDECAR_IDS = MAX_SITE_GALLERIES * MAX_ITEMS_PER_GALLERY

router = APIRouter(prefix="/api/site-settings", tags=["site-settings"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)
_ALT_FORM = Form(default=None)
_FAVICON_FILE = File(default=None)

_SINGLETON_ID = 1

# The four brand-palette fields (HERO-01). Held apart from the contact loop
# below: they are NOT NULL, so the blank→NULL `_clean` normalisation is WRONG
# for them — None on the wire means "leave unchanged", never "clear".
_BRAND_FIELDS = ("brand_primary", "brand_secondary", "brand_background", "brand_text")

# Storage-key prefix for the site icon assets (and the dormant legacy logo). Distinct
# from media's `media/` prefix so the surfaces never collide; both live under one backend.
_ICON_PREFIX = "site"

# A served icon filename is server-generated (`icon-mark-{uuid}.svg`, `favicon-{uuid}.ico`,
# …); the serve route still pins it to this charset so nothing with a path separator or
# `..` reaches a storage key (path-traversal defense, belt-and-braces with LocalStorage).
_SAFE_FILENAME = re.compile(r"^[A-Za-z0-9._-]+$")

# Served content type by extension — every icon asset we produce/serve.
_CONTENT_TYPE_BY_EXT = {
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".gif": "image/gif",
}

async def _settings(session: AsyncSession) -> SiteSettings:
    """The singleton row, materialised on first access if absent.

    Migration 0010 seeds id=1, so in production this is a pure read. The fallback
    creates it when the row is missing (e.g. the SQLite test path uses
    `create_all`, not migrations) so the singleton is guaranteed — no broken-state
    404 to special-case.
    """
    row = (
        await session.execute(select(SiteSettings).where(SiteSettings.id == _SINGLETON_ID))
    ).scalar_one_or_none()
    if row is None:
        row = SiteSettings(id=_SINGLETON_ID)
        session.add(row)
        await session.flush()
        await session.refresh(row)
    return row


def _clean(value: str | None) -> str | None:
    """Trim; treat blank as cleared (NULL) so the footer never shows whitespace."""
    if value is None:
        return None
    trimmed = value.strip()
    return trimmed or None


def _icon_url(storage_key: str | None) -> str | None:
    """Stored icon-asset key → its served URL (this router's icon serve route).

    We persist storage KEYS, not URLs (so swapping the storage backend never rewrites
    rows); the public shape needs URLs. None → None so an unset icon reads as "none" and
    the frontend uses its bundled Tailor fallback.
    """
    if not storage_key:
        return None
    return f"{router.prefix}/icon/{Path(storage_key).name}"


async def _gallery_media_dimensions(
    session: AsyncSession, row: SiteSettings
) -> dict[str, MediaDimensions]:
    """Intrinsic dimensions for every media id referenced by `row.galleries` (MEDIA-DIM).

    One primary-key lookup, not an N+1 — but the id set is bounded HERE, by this read
    path, and that is not redundant with the write schema (Orly, F-2). `MAX_SITE_GALLERIES`
    x `MAX_ITEMS_PER_GALLERY` bounds what a PUT may store; it does not bound what is
    already IN the column. `core/portability/importer.py` writes `galleries` through
    `decanon_row` with no Pydantic validation, so an imported bundle can carry more.
    Unbounded, `Media.id.in_()` renders one bind parameter per id and asyncpg refuses past
    32,767 of them — measured: 66,000 ids is a hard 500 on this UNAUTHENTICATED endpoint,
    which is the whole site's SSR read. Slicing keeps a hostile column rendering the same
    large 200 it rendered before this sidecar existed.

    Ids whose dimensions are unknown — or non-positive — are simply absent from the
    result: the caller's test is presence, and a zero or negative would reach real markup
    as `width="0"` / `width="-1"`.

    Malformed ids are skipped rather than raising. `galleries` is opaque jsonb and this is
    a read path on a PUBLIC endpoint — a hand-edited row must not be able to 500 the site.
    """
    raw_ids: set[str] = set()
    for binding in row.galleries or []:
        if not isinstance(binding, dict):
            continue
        # `items` is `object` on this jsonb column's element type, so it is narrowed
        # before iteration rather than trusted — the same posture as the `dict` check
        # above, and the reason both exist: this is a PUBLIC read path over a column a
        # hand-edited row could put anything in.
        items = binding.get("items")
        if not isinstance(items, list):
            continue
        for item in items:
            if isinstance(item, dict) and item.get("media_id"):
                raw_ids.add(str(item["media_id"]))
    # The parse / bound / positive-dimension guards are the shared lookup's, not copied
    # here: `core.media_dimensions` is the one definition both public sidecars read
    # through (BACKLOG-0201 added the page read as the second caller).
    return await media_dimensions_for(session, raw_ids, limit=_MAX_SIDECAR_IDS)


async def _to_read(session: AsyncSession, row: SiteSettings) -> SiteSettingsRead:
    """Build the public read shape, mapping the stored icon keys → served URLs.

    Contact + brand fields, the mark MIME, and alt map straight off the model; only the
    asset-URL fields need the key→URL translation.

    Async since MEDIA-DIM: it also derives `media_dimensions` for the gallery media, which
    is one extra bounded query on a payload the SSR already fetches exactly once per render.
    """
    read = SiteSettingsRead.model_validate(row)
    read.icon_mark = _icon_url(row.icon_mark)
    read.favicon_ico = _icon_url(row.favicon_ico)
    read.favicon_svg = _icon_url(row.favicon_svg)
    read.apple_touch_png = _icon_url(row.apple_touch_png)
    read.media_dimensions = await _gallery_media_dimensions(session, row)
    read.feed_problems = feed_problems(row.feeds)
    return read


def _delete_icon_files(row: SiteSettings) -> None:
    """Remove any currently-stored icon assets (idempotent; missing → no-op).

    Called ONLY from the explicit `DELETE /icon` ("Remove icon"), where the author has
    asked for the set to be gone. Deliberately NOT called on replacement — see the note
    in `upload_icon`.
    """
    storage = get_storage()
    for key in (row.icon_mark, row.favicon_ico, row.favicon_svg, row.apple_touch_png):
        if key:
            storage.delete(key)


@router.get(
    "",
    response_model=SiteSettingsRead,
    summary="Read the published site settings (public).",
)
async def get_site_settings(
    session: AsyncSession = _SESSION_DEP,
) -> SiteSettingsRead:
    return await _to_read(session, await _settings(session))


@router.put(
    "",
    response_model=SiteSettingsRead,
    responses={401: {"description": "Admin authentication required."}},
    summary="Update the published site settings (admin).",
)
async def update_site_settings(
    body: SiteSettingsUpdate,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> SiteSettingsRead:
    row = await _settings(session)

    # Contact fields: real PATCH semantics via `exclude_unset` — a field genuinely
    # ABSENT from the incoming JSON is skipped (leave unchanged); a field explicitly
    # sent as `null` still comes through and is cleared by `_clean`. This is what
    # makes a partial body (the site-galleries / site-feeds tabs autosave only their
    # own field, e.g. `{"galleries": [...]}`) safe: every OTHER field they didn't
    # send is left alone instead of being read back as Pydantic's default `None` and
    # nulled (BIND-01 follow-up — a galleries-only PUT was wiping site_title/contact/
    # address/timezone on every save). The original Site/contact tab always sends
    # every field (see `toForm` in workbench.site.tsx), so this is a no-op for it.
    #
    # The brand fields, social_links, feeds, and galleries are excluded here — all
    # NOT NULL and follow the unchanged-on-None rule below, so running them through
    # `_clean` (which nulls blanks, and would coerce a NOT NULL column to NULL) is
    # wrong regardless of exclude_unset.
    # BACKLOG-0511 — the footer image must name a library image: a dangling id would ship a
    # broken background on every page. Shape is the schema's; existence is checked here.
    footer_image = body.footer_image_media_id
    if footer_image and await session.get(Media, uuid.UUID(footer_image)) is None:
        raise AppError("FOOTER_IMAGE_NOT_FOUND", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    # BACKLOG-0559 — the same rule for the 404 page's picture.
    not_found_image = body.not_found_media_id
    if not_found_image and await session.get(Media, uuid.UUID(not_found_image)) is None:
        raise AppError("NOT_FOUND_IMAGE_NOT_FOUND", status=status.HTTP_422_UNPROCESSABLE_CONTENT)

    for field, value in body.model_dump(exclude_unset=True).items():
        if field == "footer_text":
            # FOOT-01: a JSON panel, not a string — stored as validated; null clears.
            row.footer_text = value
            continue
        if field in (
            "wordmark_tracking_em",
            "hero_scrim_strength",
            "hero_column_title",
            "drop_cap",
            "blog_lead_card",
        ):
            # BACKLOG-0101 / 0546: a number (bounded by the schema), not text; null clears it.
            setattr(row, field, value)
            continue
        if field in _BRAND_FIELDS or field in ("social_links", "feeds", "galleries"):
            continue
        setattr(row, field, _clean(value))

    # Brand palette: a present value (already strict-hex-validated by the schema)
    # is set directly; None means "leave unchanged" so a colour is never nulled.
    for field in _BRAND_FIELDS:
        value = getattr(body, field)
        if value is not None:
            setattr(row, field, value)

    # Social links (FOOTERNAV): a present list is the full desired set (already
    # validated by the schema — platform enum, https url, no duplicate platform);
    # stored as plain jsonb dicts. None means "leave unchanged" so the NOT NULL
    # column is never written to NULL. An empty list explicitly clears them.
    if body.social_links is not None:
        row.social_links = [link.model_dump(mode="json") for link in body.social_links]

    # Site-level feed/gallery bindings (BIND-01): same full-replace / unchanged-on-None
    # contract as social_links above — already validated by the schema (shape, cap,
    # no-duplicate-name), stored as plain jsonb dicts. Each row's `created_at` is the
    # server's, never the client's (BACKLOG-0301, core/registry_dates): a row keeps the
    # date stored for its name, and a row the registry hasn't dated gets this save's.
    if body.feeds is not None:
        row.feeds = stamp_created_at(
            [binding.model_dump(mode="json") for binding in body.feeds], row.feeds
        )
    if body.galleries is not None:
        row.galleries = stamp_created_at(
            [binding.model_dump(mode="json") for binding in body.galleries], row.galleries
        )

    # ACCESSIBILITY INVARIANT (AC-2) — the governing body-text-on-background pair
    # must clear AA 4.5:1. Resolved against the FINAL values (an unchanged side
    # falls back to the existing row value), so a PUT that changes only one of the
    # two is still checked against the other. Below the floor → 422, no commit:
    # the palette never lands in a state that paints unreadable body copy.
    final_text = body.brand_text or row.brand_text
    final_background = body.brand_background or row.brand_background
    if contrast_ratio(final_text, final_background) < AA_NORMAL_TEXT:
        raise AppError("BRAND_TEXT_CONTRAST", status=status.HTTP_422_UNPROCESSABLE_CONTENT)

    await session.flush()
    await session.refresh(row)
    return await _to_read(session, row)


# --- Icon set (ICON-01) — supersedes the logo upload/serve routes -----------


def _is_svg(filename: str | None, content_type: str | None, head: bytes) -> bool:
    """True if this upload is an SVG — by MIME, extension, OR a content sniff, so a
    mislabelled file can't dodge the sanitiser by claiming to be a PNG."""
    if (content_type or "").split(";")[0].strip().lower() == "image/svg+xml":
        return True
    if (filename or "").lower().endswith(".svg"):
        return True
    head = head.lstrip()[:6].lower()
    return head.startswith(b"<svg") or head.startswith(b"<?xml")


def _process_mark(
    data: bytes, filename: str | None, content_type: str | None
) -> tuple[bytes, str, str, str | None]:
    """Validate the primary MARK → (store_bytes, ext, mime, svg_markup_or_None).

    SVG goes through the sanitiser (Orly) and is stored as its cleaned markup. A raster
    mark must decode (bomb-guarded) and clear the 300px floor; it is stored through
    `admit_image`, the door every stored original passes, so a phone-photographed logo loses
    its GPS (BACKLOG-0525, Orly's ruling R1). A mark that door refuses is ICON_UNREADABLE,
    never stored untouched. Raises AppError 422 on a refused source.
    """
    if _is_svg(filename, content_type, data[:64]):
        try:
            svg = sanitize_svg(data)
        except SvgError as exc:
            raise AppError(exc.code, status=status.HTTP_422_UNPROCESSABLE_CONTENT) from exc
        return svg.encode("utf-8"), "svg", "image/svg+xml", svg
    try:
        img = _open(data)
    except LogoError as exc:
        raise AppError("ICON_UNREADABLE", status=status.HTTP_422_UNPROCESSABLE_CONTENT) from exc
    if min(img.width, img.height) < ICON_MIN_SOURCE_PX:
        raise AppError("ICON_TOO_SMALL", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    admitted = admit_image(data)
    if admitted is None:
        raise AppError("ICON_UNREADABLE", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    stored, mime, ext = admitted
    return stored, ext, mime, None


def _build_favicon(
    mode: str,
    favicon: bytes | None,
    fav_name: str | None,
    fav_ct: str | None,
    mark_svg: str | None,
    mark_raster: bytes | None,
) -> tuple[bytes, str | None, bytes]:
    """Resolve the favicon → (ico_bytes, svg_markup_or_None, apple_touch_bytes).

    A multi-res .ico is ALWAYS produced (SVG favicons aren't universal). `mode="upload"`
    takes a user SVG (sanitised → rasterised) or .ico (used verbatim; apple-touch still
    derived from the mark). `mode="generate"` derives the whole set from the mark, keeping
    the mark's own SVG as the crisp `favicon.svg` when the mark is SVG. Raises AppError 422.
    """
    try:
        if mode == "upload":
            if not favicon:
                raise AppError("FAVICON_BAD", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
            if _is_svg(fav_name, fav_ct, favicon[:64]):
                try:
                    svg = sanitize_svg(favicon)
                except SvgError as exc:
                    raise AppError(exc.code, status=status.HTTP_422_UNPROCESSABLE_CONTENT) from exc
                fs = generate_favicons(svg_markup=svg)
                return fs.ico, svg, fs.apple_touch
            if looks_ico(favicon):
                # The operator's .ico keeps its frames, not their metadata (BACKLOG-0525, R2):
                # rebuilt from its directory, each PNG frame stripped. Apple-touch is still
                # derived from the mark.
                try:
                    favicon = strip_ico(favicon, [])
                except StripRefused as exc:
                    raise AppError(
                        "FAVICON_BAD", status=status.HTTP_422_UNPROCESSABLE_CONTENT
                    ) from exc
                fs = (
                    generate_favicons(svg_markup=mark_svg)
                    if mark_svg
                    else generate_favicons(raster=mark_raster)
                )
                return favicon, None, fs.apple_touch
            raise AppError("FAVICON_BAD", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
        # mode == "generate" (default): derive the whole set from the mark.
        if mark_svg:
            fs = generate_favicons(svg_markup=mark_svg)
            return fs.ico, mark_svg, fs.apple_touch
        fs = generate_favicons(raster=mark_raster)
        return fs.ico, None, fs.apple_touch
    except IconError as exc:
        raise AppError(exc.code, status=status.HTTP_422_UNPROCESSABLE_CONTENT) from exc


@router.post(
    "/icon",
    response_model=SiteSettingsRead,
    responses={
        401: {"description": "Admin authentication required."},
        413: {"description": "File exceeds the maximum upload size."},
        422: {"description": "Mark or favicon unreadable, too small, or unsafe."},
    },
    summary="Upload the site icon set — header mark + favicon (admin).",
)
async def upload_icon(
    mark: UploadFile,
    favicon_mode: str = Form(default="generate"),
    favicon: UploadFile | None = _FAVICON_FILE,
    alt: str | None = _ALT_FORM,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> SiteSettingsRead:
    """One MARK (SVG or PNG, served as-is) + a generated favicon set. `favicon_mode` is
    "generate" (derive from the mark) or "upload" (a supplied SVG / .ico). A multi-res
    .ico is always produced; the SVG favicon is kept when the source is SVG; an apple-touch
    PNG is always produced. Replacing an existing set LEAVES the prior files in storage.
    """
    cap = get_settings().MAX_UPLOAD_BYTES
    mark_data = await mark.read(cap + 1)
    if len(mark_data) > cap:
        raise AppError("FILE_TOO_LARGE", status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    # The decode and the favicon build are CPU and memory on untrusted bytes: off the event loop,
    # so one upload never stalls every other request (BACKLOG-0531).
    mark_store, mark_ext, mark_mime, mark_svg = await run_in_threadpool(
        _process_mark, mark_data, mark.filename, mark.content_type
    )

    fav_data: bytes | None = None
    if favicon is not None:
        fav_data = await favicon.read(cap + 1)
        if len(fav_data) > cap:
            raise AppError("FILE_TOO_LARGE", status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    ico_bytes, fav_svg, apple_bytes = await run_in_threadpool(
        _build_favicon,
        favicon_mode,
        fav_data,
        favicon.filename if favicon else None,
        favicon.content_type if favicon else None,
        mark_svg,
        None if mark_svg else mark_store,
    )

    row = await _settings(session)
    # The prior set is deliberately NOT deleted here. Icon URLs are uid-keyed
    # (`favicon-<uid>.ico`) and are baked into the document head by the root loader, so
    # every already-loaded tab, every cached HTML document and every crawler still holds
    # the OLD urls at the instant the author saves. Deleting on replace turned those into
    # hard 404s — visible to real visitors, and the cause of the icon-set e2e flake
    # (run 30206960798). Serving a stale-but-valid icon beats serving a 404.
    #
    # The trade is orphaned files: ~30KB per replace, never reclaimed. That is bounded in
    # practice (an author changes their logo a handful of times in a site's life) but not
    # in principle. Bounded retention — keep generation N-1, delete N-2 — needs somewhere
    # to record the prior keys, since `Storage` has no list(). Follow-up, not this fix.
    uid = uuid.uuid4()
    storage = get_storage()
    mark_key = f"{_ICON_PREFIX}/icon-mark-{uid}.{mark_ext}"
    ico_key = f"{_ICON_PREFIX}/favicon-{uid}.ico"
    apple_key = f"{_ICON_PREFIX}/apple-touch-{uid}.png"
    storage.save(mark_key, BytesIO(mark_store), mark_mime)
    storage.save(ico_key, BytesIO(ico_bytes), "image/x-icon")
    storage.save(apple_key, BytesIO(apple_bytes), "image/png")
    svg_key: str | None = None
    if fav_svg is not None:
        svg_key = f"{_ICON_PREFIX}/favicon-{uid}.svg"
        storage.save(svg_key, BytesIO(fav_svg.encode("utf-8")), "image/svg+xml")

    row.icon_mark = mark_key
    row.icon_mark_mime = mark_mime
    row.favicon_ico = ico_key
    row.favicon_svg = svg_key
    row.apple_touch_png = apple_key
    row.icon_alt = _clean(alt) or (get_settings().SITE_NAME or None)
    await session.flush()
    await session.refresh(row)
    return await _to_read(session, row)


@router.delete(
    "/icon",
    response_model=SiteSettingsRead,
    responses={401: {"description": "Admin authentication required."}},
    summary="Clear the site icon set (admin).",
)
async def delete_icon(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> SiteSettingsRead:
    """Clear the icon set: delete the stored files and null the columns. The frontend then
    falls back to the bundled Tailor default mark + favicon."""
    row = await _settings(session)
    _delete_icon_files(row)
    row.icon_mark = None
    row.icon_mark_mime = None
    row.favicon_ico = None
    row.favicon_svg = None
    row.apple_touch_png = None
    row.icon_alt = None
    await session.flush()
    await session.refresh(row)
    return await _to_read(session, row)


#: Allowlisted widths for a rasterised icon rendition. The mark is uploaded at whatever size
#: the client's designer exported — Bloom's is 776x528 — and rendered at 96px CSS in the hero
#: (`--hero-identity-mark`) and 32px in the header band. 192 covers the largest of those at
#: DPR 2; 96 covers the header at DPR 2 and the hero at DPR 1.
#:
#: A CLOSED SET, like every other rendition allowlist in this codebase: an open `?w=` lets any
#: caller mint unbounded cached variants of the icon, which is the cache-flooding bound
#: (Orly / GALLERY-02). Two members, so the per-icon variant bound is 2.
#:
#: Why this exists: the raw mark was served AS-IS to every visitor. Lighthouse measured 33,074 B
#: arriving for an element painted at 96x65 — 98% of the bytes wasted — and it is `<link
#: rel=preload as=image>`, so it competed with the LCP hero for bandwidth on the critical path.
ICON_VARIANT_WIDTHS = (96, 192)


@router.get(
    "/icon/{filename}",
    summary="Serve a site icon asset (public).",
)
async def serve_icon(filename: str, w: int | None = Query(default=None)) -> StreamingResponse:
    """Stream an icon asset by its server-generated filename.

    Public, so no auth. The filename is pinned to a safe charset and the key rebuilt under
    the fixed `site/` prefix — a client can never steer it at another key; missing → 404.
    Every asset gets `nosniff`; an SVG additionally gets a locked-down CSP + sandbox so even
    a sanitiser gap can't execute in the browser (defense in depth, Orly).

    `?w=` (allowlisted) serves a cached WebP downscale instead. SVG is deliberately EXCLUDED
    from that path: it is already resolution-independent, so rasterising it would make the
    file bigger AND worse, and it is the one format here that carries the sandbox headers
    below — a rasterised copy would quietly drop the reason those headers exist.
    """
    suffix = Path(filename).suffix.lower()
    content_type = _CONTENT_TYPE_BY_EXT.get(suffix)
    if content_type is None or not _SAFE_FILENAME.match(filename):
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)

    source_key = f"{_ICON_PREFIX}/{filename}"
    if w in ICON_VARIANT_WIDTHS and suffix != ".svg":
        variant_key = f"{source_key}@{w}.webp"
        # Same cache-or-render helper the media path uses — shared so the lock, the render
        # semaphore and the never-upscale rule cannot drift into a second implementation.
        # A miss (source smaller than w, undecodable) falls through to the original.
        produced = await get_or_render_variant(
            get_storage(), source_key, variant_key, w, DEFAULT_WEBP_QUALITY
        )
        if produced:
            resp = stream_stored_file(variant_key, "image/webp")
            resp.headers["X-Content-Type-Options"] = "nosniff"
            return resp

    try:
        resp = stream_stored_file(source_key, content_type)
    except OSError as exc:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND) from exc
    resp.headers["X-Content-Type-Options"] = "nosniff"
    if suffix == ".svg":
        resp.headers["Content-Security-Policy"] = (
            "default-src 'none'; style-src 'unsafe-inline'; sandbox"
        )
    return resp
