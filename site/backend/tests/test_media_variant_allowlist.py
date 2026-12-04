"""BLOCKS-06 — responsive-renditions allowlist on the `?w=` serve path.

The renditions were realigned to the layout (interaction model §9): the closed
allowlist is **300/400/600/900/1600** (+ the `full` original), superseding the old
{240,480,720,960,1440}. 1600 joined on 2026-07-29 for the hero — the only full-bleed
element, and the only consumer above 900. Omitting it did not save anything: an
un-allowlisted width falls through to the ORIGINAL, so the hero shipped 1.78 MB where
its q82 variant is 144 KB. These tests pin the *bound* — the property Orly re-confirms
(AC-5): exactly the four allowlisted widths can ever trigger a render; any other
`?w=` falls through to the original WITHOUT rendering, so one image still yields at
most |allowlist| cached variants. This is the same bounded posture as GALLERY-02,
new values — not a new mechanism.

Tested at the `serve_media` seam with a fake storage + a render spy (the same
pattern as test_media_variant_hardening.py), so we prove the route's allowlist gate
directly without standing up a disk backend or a DB.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from typing import cast

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.images import ALLOWED_VARIANT_WIDTHS, resize_to_width

# --- AC-1: the new set is exactly {300, 400, 600, 900} ---------------------------


def test_allowlist_is_exactly_the_layout_aligned_set() -> None:
    """AC-1 — the constant IS 300/400/440/600/880/900/1600; the old set no longer governs.

    Pinned as an exact set on purpose: widening it is a real decision (each width
    multiplies the per-image cached-variant bound), so it should never happen as a
    side effect of someone chasing a Lighthouse score. 1600 was added deliberately,
    with the hero's measured 12x saving as the reason.

    440 and 880 were added deliberately too (John, 2026-08-13), and this test failing
    is how that decision got made rather than taken: the event card's rail column is a
    FIXED 440px, so its artwork has exactly two sizes it can ever need — 440 at 1x and
    880 at 2x — and it needs them listed here or `?w=440` silently serves the ORIGINAL.

    THE COST, NAMED because the docstring above demands it: the per-image cached-variant
    bound goes from 5 widths to 7. That is the price of the two exact sizes, and it is
    paid against a slot that previously took a 400 upscaled to 438 at 1x and to 876 at
    2x — the soft artwork that prompted the change.
    """
    # + BACKLOG-0594's hero desktop ladder (1280, 1920, 2560): 10 widths.
    assert set(ALLOWED_VARIANT_WIDTHS) == {300, 400, 440, 600, 880, 900, 1600, 1280, 1920, 2560}
    # The superseded widths must NOT be in the governing set (no silent carry-over).
    assert not ({240, 480, 720, 960, 1440} & set(ALLOWED_VARIANT_WIDTHS))
    # The fixed-slot pair must stay in lockstep with the frontend constant that requests
    # it (`FIXED_SLOT_WIDTHS` in app/lib/media-url.ts). Listed on one side only is the
    # silent-original failure, which is the whole reason both are pinned.
    assert {440, 880} <= set(ALLOWED_VARIANT_WIDTHS)
    # Same lockstep, second surface (BACKLOG-0201): a "whole image" body block asks for the
    # UNCROPPED rendition at 400/900 (`responsiveSrc`, no `ar`) rather than the 3:2 crop. It
    # therefore depends on these two being listed HERE, not only in CROP_VARIANT_WIDTHS —
    # drop either and `?w=` serves the full original at 200 OK, which on a 1941x2587 portrait
    # is a multi-megabyte over-fetch that LOOKS correct in a browser and in every snapshot.
    # The equality assert above would catch the edit; this line is what tells you what you
    # broke.
    assert {400, 900} <= set(ALLOWED_VARIANT_WIDTHS)
    # Same lockstep, third surface (BACKLOG-0367): a video cover asks for 600/900/1600
    # (`VIDEO_COVER_WIDTHS` in app/lib/media-url.ts). 1600 is the 720px frame at 2x; without
    # it a retina laptop gets the ORIGINAL, the over-fetch, or a 900 the cover was made to replace.
    assert {600, 900, 1600} <= set(ALLOWED_VARIANT_WIDTHS)
    # A 9:16 gallery frame's ladder (`VIDEO_SHORT_COVER_WIDTHS`, BACKLOG-0393): 300 is its 1x.
    assert {300, 600, 900} <= set(ALLOWED_VARIANT_WIDTHS)


# --- route-level fixtures: a fake storage with a real decodable source -----------


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


class _FakeStorage:
    """In-memory storage: open/save are all serve_media + the variant helper need."""

    def __init__(self, source_key: str, source_bytes: bytes) -> None:
        self._blobs: dict[str, bytes] = {source_key: source_bytes}

    def open(self, key: str) -> BytesIO:
        if key not in self._blobs:
            raise FileNotFoundError(key)
        return BytesIO(self._blobs[key])

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self._blobs[key] = fh.read()


class _FakeMedia:
    """Just the two attributes serve_media reads off the row."""

    def __init__(self, storage_key: str, content_type: str) -> None:
        self.storage_key = storage_key
        self.content_type = content_type


class _FakeSession:
    def __init__(self, record: _FakeMedia | None) -> None:
        self._record = record

    async def get(self, _model: object, _id: object) -> _FakeMedia | None:
        return self._record

    async def commit(self) -> None:  # BACKLOG-0305: serve_media ends its read here
        return None


async def _serve(
    monkeypatch, *, source: bytes, w: int | None, spy: dict[str, int], accept: str = ""
):
    """Drive serve_media against a fake storage/session, counting renders.

    Returns the StreamingResponse; `spy["n"]` is how many times a render fired.
    A wide, decodable source (so every allowlisted width genuinely downscales).
    """
    media_router._variant_locks.clear()  # clean key state (PQ-7)
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, source)
    record = _FakeMedia(source_key, "image/jpeg")

    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    import core.serving as serving

    monkeypatch.setattr(serving, "get_storage", lambda: storage)

    real_resize = resize_to_width

    # `quality` arrived with the hero encode setting (HERO_WEBP_QUALITY). Accepted and
    # forwarded rather than dropped, so this spy stays a pass-through of the real signature
    # and cannot hide a caller that passes the wrong quality.
    def _spy_resize(
        data: bytes, width: int, quality: int = 82, fmt: str = "WEBP"
    ) -> bytes | None:
        spy["n"] += 1
        return real_resize(data, width, quality, fmt)

    monkeypatch.setattr(media_router, "resize_to_width", _spy_resize)

    return await media_router.serve_media(
        filename=f"{mid}.jpg",
        w=w,
        accept=accept,
        session=cast(AsyncSession, _FakeSession(record)),
    )


# --- AC-2: only the four allowlisted widths render; others fall through ----------


@pytest.mark.asyncio
@pytest.mark.parametrize("width", [300, 400, 600, 900])
async def test_allowlisted_width_triggers_one_render(monkeypatch, width: int) -> None:
    """AC-2/AC-4 — each of 300/400/600/900 renders the variant (source is wider)."""
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1600, 1000), w=width, spy=spy)
    assert spy["n"] == 1  # rendered exactly once
    assert resp.media_type == "image/webp"  # served the variant, not the original


@pytest.mark.asyncio
@pytest.mark.parametrize("width", [1440, 1000, 480, 240, 301, 1, 0, -1])
async def test_non_allowlisted_width_never_renders_serves_original(
    monkeypatch, width: int
) -> None:
    """AC-2 (the bound) — any width outside the closed allowlist NEVER triggers a
    render and serves the original. Boundary cases each asserted: the superseded
    widths (1440/480/240), an off-by-one (301), the open-`?w=` probe (1000), and the
    degenerate values (1/0/-1). This is the cache-flood bound Orly re-confirms (AC-5):
    a scrapeable media_id × an arbitrary ?w= can mint at most |allowlist| renditions."""
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1600, 1000), w=width, spy=spy)
    assert spy["n"] == 0  # the guard short-circuits BEFORE any render
    assert resp.media_type == "image/jpeg"  # the original content type


@pytest.mark.asyncio
async def test_no_width_serves_original(monkeypatch) -> None:
    """No `?w=` at all → the bare original (the lightbox / `full` path)."""
    spy = {"n": 0}
    resp = await _serve(monkeypatch, source=_jpeg(1600, 1000), w=None, spy=spy)
    assert spy["n"] == 0
    assert resp.media_type == "image/jpeg"


# --- AC-3: downscale-only — an allowlisted width wider than the source -----------


@pytest.mark.asyncio
async def test_allowlisted_width_wider_than_source_serves_original(monkeypatch) -> None:
    """AC-3 — an allowlisted width LARGER than the source produces no variant
    (resize_to_width returns None) → serve the original, never upscale. The render is
    attempted (the width IS allowlisted) but yields nothing."""
    spy = {"n": 0}
    # Source 500w; request 900w (allowlisted, but wider than the source).
    resp = await _serve(monkeypatch, source=_jpeg(500, 320), w=900, spy=spy)
    assert spy["n"] == 1  # the allowlisted width DID enter the render path...
    assert resp.media_type == "image/jpeg"  # ...but produced no variant → original


# --- AVIF content negotiation (2026-08-11) ----------------------------------
# The format is chosen from the Accept header rather than the URL, so ONE url has two
# representations. Both halves are asserted here because either alone is a silent defect:
# negotiating without `Vary` lets a shared cache serve AVIF to a browser that cannot decode
# it, and keying the cache without the format lets whichever request arrives first decide
# what every later one gets.


@pytest.mark.asyncio
async def test_avif_is_served_when_accepted_and_webp_otherwise(monkeypatch) -> None:
    spy: dict[str, int] = {"n": 0}
    source = _jpeg(1200, 800)

    avif = await _serve(
        monkeypatch, source=source, w=600, spy=spy, accept="image/avif,image/webp,*/*"
    )
    assert avif.media_type == "image/avif", "an AVIF-capable client was not given AVIF"
    assert avif.headers.get("Vary") == "Accept", (
        "a negotiated response without Vary lets a cache hand AVIF to a browser that "
        "cannot decode it — the failure is invisible to everyone except that visitor"
    )

    webp = await _serve(
        monkeypatch, source=source, w=600, spy=spy, accept="image/webp,*/*"
    )
    assert webp.media_type == "image/webp", "a client that never offered AVIF was given it"
    assert webp.headers.get("Vary") == "Accept"


@pytest.mark.asyncio
async def test_avif_and_webp_variants_do_not_share_a_cache_key(monkeypatch) -> None:
    spy: dict[str, int] = {"n": 0}
    source = _jpeg(1200, 800)

    await _serve(monkeypatch, source=source, w=600, spy=spy, accept="image/avif")
    first = spy["n"]
    await _serve(monkeypatch, source=source, w=600, spy=spy, accept="image/webp")
    assert spy["n"] == first + 1, (
        "the second format reused the first's cached file — one key for two encodings "
        "means the format a visitor gets depends on who arrived first"
    )
