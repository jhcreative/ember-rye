"""D-08 — `crop_to_aspect`, the focal-point 4:5 mobile crop.

Contract (mirrors the `resize_to_width` discipline in test_images_resize.py):
  - crops to the target aspect around the focal point (default centre),
  - downscales to at most the target width, NEVER upscales,
  - returns None only on a decode failure (the serve route falls back to original).
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image

from core.images import crop_to_aspect


def _jpeg(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 90, 90)).save(buf, format="JPEG")
    return buf.getvalue()


def _dims(webp: bytes) -> tuple[int, int]:
    im = Image.open(BytesIO(webp))
    return im.width, im.height


def test_wide_source_crops_to_4x5_and_downscales() -> None:
    # 1600x1000 (landscape) → 4:5 window is 800x1000, downscaled to width 400 → 400x500.
    out = crop_to_aspect(_jpeg(1600, 1000), 400, 4, 5)
    assert out is not None
    w, h = _dims(out)
    assert (w, h) == (400, 500)  # exactly 4:5
    assert Image.open(BytesIO(out)).format == "WEBP"


def test_tall_source_crops_width_full() -> None:
    # 1000x1600 (portrait, narrower than 4:5=0.8) → keep full width, crop height:
    # crop is 1000x1250, downscaled to 400 → 400x500.
    out = crop_to_aspect(_jpeg(1000, 1600), 400, 4, 5)
    assert out is not None
    assert _dims(out) == (400, 500)


def test_never_upscales_serves_crop_at_native_width() -> None:
    # Source 300x400: the 4:5 window is 300x375; a 400px request must NOT upscale —
    # the crop is served at its own 300px width (honest pixels).
    out = crop_to_aspect(_jpeg(300, 400), 400, 4, 5)
    assert out is not None
    w, h = _dims(out)
    assert (w, h) == (300, 375)  # native crop width, still 4:5


def test_focal_shifts_the_window_and_clamps() -> None:
    # A left-edge focal (fx=0) on a wide source pins the window to the left; it can
    # never run off the image (clamped). We assert the crop differs from centre by
    # sampling: build an image with a distinct left stripe and check it survives.
    img = Image.new("RGB", (1600, 1000), (10, 10, 10))
    for x in range(200):  # a bright band down the left 200px
        for y in range(1000):
            img.putpixel((x, y), (240, 240, 240))
    buf = BytesIO()
    img.save(buf, format="JPEG")
    src = buf.getvalue()

    left = crop_to_aspect(src, 400, 4, 5, focal_x=0.0, focal_y=0.5)
    centre = crop_to_aspect(src, 400, 4, 5, focal_x=0.5, focal_y=0.5)
    assert left is not None and centre is not None
    # The left-focal crop keeps more of the bright band → a brighter sum than centre.
    left_sum = sum(Image.open(BytesIO(left)).convert("L").tobytes())
    centre_sum = sum(Image.open(BytesIO(centre)).convert("L").tobytes())
    assert left_sum > centre_sum


def test_decode_failure_returns_none() -> None:
    assert crop_to_aspect(b"not an image", 400, 4, 5) is None
