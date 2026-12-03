"""Unit tests for responsive content-image variants (GALLERY-01 / AC-5).

`resize_to_width` is the engine behind `/api/media/{id}?w=NNN`. The contract that
matters — and the honesty rule (no faked sharpness, same as the logo pipeline) —
is **downscale only**: a request wider than the source yields None so the serve
route falls back to the original. Pure function, no DB (PQ-7 clean by construction).
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image

from core.images import resize_to_width


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


def test_downscales_to_requested_width_as_webp() -> None:
    out = resize_to_width(_jpeg(1600, 1000), 600)
    assert out is not None
    im = Image.open(BytesIO(out))
    assert im.format == "WEBP"
    assert im.width == 600
    assert im.height == 375  # aspect preserved (1600x1000 → 600x375)


def test_smaller_variant_is_fewer_bytes_than_a_larger_one() -> None:
    src = _jpeg(1600, 1000)
    small = resize_to_width(src, 300)
    large = resize_to_width(src, 900)
    assert small is not None and large is not None
    assert len(small) < len(large)  # the whole point: smaller width → smaller payload


def test_resizes_at_every_allowlisted_width() -> None:
    # BLOCKS-06 / §9: each layout-aligned width (300/400/600/900) downscales a
    # large source to exactly that width — the renditions the gallery srcset asks for.
    src = _jpeg(1600, 1000)
    for width in (300, 400, 600, 900):
        out = resize_to_width(src, width)
        assert out is not None, f"no variant at {width}"
        im = Image.open(BytesIO(out))
        assert im.format == "WEBP"
        assert im.width == width


def test_never_upscales_returns_none_when_source_not_wider() -> None:
    # Source is 300w; a 400w request must NOT upscale — None → serve the original.
    assert resize_to_width(_jpeg(300, 200), 400) is None
    # Exactly equal width is also "not wider" → None.
    assert resize_to_width(_jpeg(400, 320), 400) is None


def test_undecodable_bytes_return_none_not_raise() -> None:
    # A serve route must fall back to the original, never 500.
    assert resize_to_width(b"not an image", 400) is None
