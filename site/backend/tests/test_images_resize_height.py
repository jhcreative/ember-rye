"""Unit tests for height-based responsive variants (GALLERY-03 logo wall).

`resize_to_height` is the axis-twin of `resize_to_width`, behind `/api/media/{id}?h=NNN`.
Same contract, same honesty rule (no faked sharpness): **downscale only** — a request
taller than the source yields None so the serve route falls back to the original. Pure
function, no DB (PQ-7 clean by construction).
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image

from core.images import resize_to_height


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


def test_downscales_to_requested_height_as_webp() -> None:
    out = resize_to_height(_jpeg(1000, 1600), 600)
    assert out is not None
    im = Image.open(BytesIO(out))
    assert im.format == "WEBP"
    assert im.height == 600
    assert im.width == 375  # aspect preserved (1000x1600 → 375x600)


def test_bounds_the_axis_a_width_variant_cannot() -> None:
    # The whole reason this function exists: a tall/narrow logo source, downscaled by
    # WIDTH to a small target, still arrives at an unbounded height — exactly the gap
    # ALLOWED_VARIANT_HEIGHTS's own comment names. Downscaling by HEIGHT instead caps
    # the axis that actually matters for a fixed-height row, whatever width falls out.
    tall_narrow = _jpeg(200, 3000)  # a plausible tall wordmark-turned-sideways source
    out = resize_to_height(tall_narrow, 120)
    assert out is not None
    im = Image.open(BytesIO(out))
    assert im.height == 120  # bounded, regardless of the source's aspect ratio
    assert im.width == 8  # aspect preserved (200x3000 → 8x120) — not requested, just honest


def test_smaller_variant_is_fewer_bytes_than_a_larger_one() -> None:
    src = _jpeg(1000, 1600)
    small = resize_to_height(src, 120)
    large = resize_to_height(src, 240)
    assert small is not None and large is not None
    assert len(small) < len(large)  # the whole point: smaller height → smaller payload


def test_resizes_at_every_allowlisted_height() -> None:
    src = _jpeg(1000, 1600)
    for height in (120, 240):
        out = resize_to_height(src, height)
        assert out is not None, f"no variant at {height}"
        im = Image.open(BytesIO(out))
        assert im.format == "WEBP"
        assert im.height == height


def test_never_upscales_returns_none_when_source_not_taller() -> None:
    # Source is 200 tall; a 240 request must NOT upscale — None → serve the original.
    assert resize_to_height(_jpeg(150, 200), 240) is None
    # Exactly equal height is also "not taller" → None.
    assert resize_to_height(_jpeg(320, 240), 240) is None


def test_undecodable_bytes_return_none_not_raise() -> None:
    # A serve route must fall back to the original, never 500.
    assert resize_to_height(b"not an image", 240) is None
