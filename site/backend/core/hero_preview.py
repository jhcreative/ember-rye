"""The image hero's first frame (BACKLOG-0594): a tiny blurred preview and its tone, per crop.

WHAT. For a hero photo at a focal point: the whole photo 32 px wide and the 4:5 phone crop 32 px
wide, each blurred a little and encoded as a WebP data URI (a few hundred bytes), and each one's
mean colour as `#rrggbb`. The page inlines them as the hero's first background layer, over the
tone, so the first painted frame carries the photo's colours and shape instead of flat ink.

WHERE IT LIVES. Beside the original, as a rendition: `{source_key}@hero-preview-{fx}-{fy}.json`.
So it is deleted with the media (`delete_with_renditions`), a restored original (a fresh key
stem) gets a fresh one, and no migration is needed. It is never served by path: the page read
inlines it, and the serve route only ever names image renditions.

WHEN. Written by the hero warm (core/hero_warm.py) AFTER every rendition of that hero exists, so
"this page has a preview" also means "its renditions are on disk": the page switches to the new
width ladder only once no visitor of it can wait for an encode.

The data URI is validated on the way out (schemas/hero_preview.py) because it is written into a
CSS `url("...")`: base64 alphabet only, so it cannot close the string or the declaration.
"""

from __future__ import annotations

import base64
import json
import logging
import uuid
from io import BytesIO
from typing import Any

from PIL import Image, ImageFilter
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.hero_ladder import HERO_PHONE_ASPECT, HERO_PHOTO_LAYOUTS
from core.images import LogoError, _encode, _open, crop_to_aspect, resize_to_width
from core.storage import get_storage
from models import Media
from schemas.hero_preview import HeroPreview

logger = logging.getLogger(__name__)

PREVIEW_WIDTH = 32
# The 32 px preview is blurred BEFORE it is encoded: the browser then stretches a soft image, not
# a grid of hard samples, and the encoder spends almost nothing on it (Jony: the photo's colour
# and light, never its detail).
PREVIEW_BLUR = 1.2
PREVIEW_QUALITY = 50
# Wider than the preview so the crop and the downscale run through the route's own code (one crop
# geometry, never two), then shrunk here.
_WORK_WIDTH = 96


FOCAL_QUANTUM = 0.1  # focal snapped to the nearest 10% before keying + cropping


def quantize_focal(v: float | None) -> float:
    """Snap a 0..1 focal coord to the fixed grid: the crop-variant cache bound. The serve route's
    `_quantize_focal` is this function (moved here so a page read never imports a router)."""
    if v is None:
        return 0.5
    return round(min(1.0, max(0.0, v)) / FOCAL_QUANTUM) * FOCAL_QUANTUM


def preview_key(source_key: str, qfx: float, qfy: float) -> str:
    """The sidecar's storage key; the focal point is the route's quantised one (the crop's)."""
    return f"{source_key}@hero-preview-{qfx:.1f}-{qfy:.1f}.json"


def _part(img: Image.Image) -> dict[str, str]:
    rgb = img.convert("RGB")
    small = rgb.resize(
        (PREVIEW_WIDTH, max(1, round(rgb.height * PREVIEW_WIDTH / rgb.width))),
        Image.Resampling.LANCZOS,
    ).filter(ImageFilter.GaussianBlur(PREVIEW_BLUR))
    buf = BytesIO()
    small.save(buf, format="WEBP", quality=PREVIEW_QUALITY, method=6)
    pixel = small.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))
    if not isinstance(pixel, tuple):  # an RGB image yields a tuple per pixel; else a bug
        raise ValueError("hero preview: the mean tone is not an RGB pixel")
    r, g, b = (int(c) for c in pixel[:3])
    return {
        "uri": "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode("ascii"),
        "tone": f"#{r:02x}{g:02x}{b:02x}",
    }


def compute_preview(data: bytes, qfx: float, qfy: float) -> dict[str, Any] | None:
    """The sidecar's content for one original at one focal point; None when it cannot be decoded
    (the page then renders as it always has)."""
    aspect_w, aspect_h = (int(n) for n in HERO_PHONE_ASPECT.split("x"))
    whole = resize_to_width(data, _WORK_WIDTH, 95, "WEBP")
    crop = crop_to_aspect(data, _WORK_WIDTH, aspect_w, aspect_h, qfx, qfy, 95, "WEBP")
    try:
        desktop = Image.open(BytesIO(whole)) if whole is not None else _open(data)
        if crop is None:
            return None
        phone = Image.open(BytesIO(crop))
        return {"desktop": _part(desktop), "phone": _part(phone)}
    except (LogoError, OSError, ValueError) as exc:
        logger.warning("hero preview not computed (%s)", exc)
        return None


def hero_rendition(data: bytes, width: int, quality: int, fmt: str) -> bytes | None:
    """A desktop hero rung: `resize_to_width`, or, when the source is no wider than the rung, the
    source re-encoded at its own width. Never upscaled (the house rule), but never the ORIGINAL
    either: a 1920 px JPEG asked for at 1920 or 2560 would otherwise ship as the camera's JPEG,
    at roughly twice the bytes of the AVIF every other rung gets (measured on johnhiemstra.com's
    /tailor hero, 195 KB JPEG against 146 KB AVIF at 1600)."""
    # A source narrower than the ladder (RSB's 612 px) encodes the same bytes at 1280, 1920 and
    # 2560, stored under three keys: cheap, so kept (Cesar, v1.1.11 review nit 6).
    out = resize_to_width(data, width, quality, fmt)
    if out is not None:
        return out
    try:
        img = _open(data)
    except LogoError:
        return None
    if img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGB")
    buf = BytesIO()
    _encode(img, buf, fmt, quality)
    return buf.getvalue()


def read_preview(storage: Any, source_key: str, qfx: float, qfy: float) -> dict[str, Any] | None:
    """The stored sidecar, or None (absent, unreadable, not JSON). Never raises: a page read must
    not fail for want of a preview."""
    try:
        with storage.open(preview_key(source_key, qfx, qfy)) as fh:
            value = json.loads(fh.read())
        return value if isinstance(value, dict) else None
    except Exception:  # absent is the common case, and every failure means "none"
        return None


def write_preview(
    storage: Any, source_key: str, qfx: float, qfy: float, value: dict[str, Any]
) -> None:
    body = json.dumps(value, separators=(",", ":")).encode("ascii")
    storage.save(preview_key(source_key, qfx, qfy), BytesIO(body), "application/json")


async def page_preview(session: AsyncSession, page: Any) -> HeroPreview | None:
    """The preview a page read carries: its photo hero's sidecar, validated, or None. One
    primary-key read for the media's storage key; never raises (a page read must not fail for a
    preview)."""
    if page.hero_layout not in HERO_PHOTO_LAYOUTS or not page.hero_media_id:
        return None
    try:
        media_id = uuid.UUID(str(page.hero_media_id))
    except ValueError:
        return None
    source_key = (
        await session.execute(select(Media.storage_key).where(Media.id == media_id))
    ).scalar_one_or_none()
    if source_key is None:
        return None
    qfx, qfy = quantize_focal(page.hero_focal_x), quantize_focal(page.hero_focal_y)
    raw = read_preview(get_storage(), source_key, qfx, qfy)
    try:
        return HeroPreview.model_validate(raw) if raw is not None else None
    except ValidationError:
        logger.warning("hero preview of %r did not validate; dropped", source_key)
        return None
