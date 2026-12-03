"""Site icon-set generation (ICON-01) — supersedes the raster-logo pipeline.

A site has a header **mark** (SVG or PNG, served as-is — handled by the router) and a
generated **favicon set**. The favicon set is the part this module builds, and it is
ALWAYS produced as raster, because an SVG favicon is not universal (older Safari,
Windows tiles, some crawlers still want a real `.ico`):

  - `favicon.ico`     : multi-resolution ICO (16/32/48) — the universal floor.
  - `apple-touch.png` : 180×180, opaque — iOS bookmark / home-screen.

(The crisp SVG favicon, when the source IS an SVG, is kept verbatim by the router as a
separate `rel="icon"` — it is not generated here. PWA manifest icons (192/512) are
deferred to the PWA slice, Cesar — so they are deliberately absent.)

Two source paths converge on one raster MASTER, then Pillow assembles the outputs:

  - SVG  → `resvg_py.svg_to_bytes(...)` rasterizes the (already-sanitized) markup to PNG.
           resvg ships a self-contained binary, no cairo/GTK system libs (ADR pending).
  - PNG  → `core.images` decode guards (decompression-bomb cap, format allowlist) +
           the same pad-to-square / no-upscale rules the logo pipeline used.

SECURITY: by the time an SVG string reaches this module it has passed the sanitizer
(`core/svg_safe.py`) — no `<script>`, event handlers, or external references. Raster
bytes are still untrusted here and go through `core.images._open`, which refuses a
decompression bomb (tiny file, gigapixel declared dims) as a clean error, never a 500.
"""

from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO

import resvg_py
from PIL import Image

from core.images import LogoError, _open, _open_header, _pad_to_square

# --- Tunables (the locked ICON-01 decisions, in one place) ------------------

#: Minimum accepted size on the shorter side of a RASTER mark (John: 300×300). Below
#: this we refuse rather than upscale and fake sharpness — the same honesty rule as the
#: logo pipeline, just a lower floor (an icon, not a 512px logo export). SVG has no
#: minimum: it is resolution-independent.
ICON_MIN_SOURCE_PX = 300

#: The widest aspect a RASTER mark may have, either way round (BACKLOG-0531). The favicon pads
#: the mark to a square, and a mark past 8:1 is a line at 16 px; 8:1 still takes a wordmark.
ICON_MAX_ASPECT = 8

#: The largest square the pad may allocate (BACKLOG-0531). The mark is scaled into it BEFORE it
#: is padded, so the canvas is at most this, whatever the source: it used to be the source's
#: longest side, in RGBA (a 166666x300 PNG asked for ~111 GB). 4x the master, so the master's
#: own downscale is still LANCZOS-clean.
ICON_PAD_MAX_PX = 1024

#: The raster master we render/derive everything else from. ≥ the largest output
#: (apple-touch 180) with headroom, so every downscale to an output size is LANCZOS-clean.
ICON_MASTER_PX = 256

#: The resolutions embedded in the multi-resolution .ico. 16 (tab), 32 (taskbar/
#: bookmark), 48 (Windows). Pillow downsamples the master into each.
ICO_SIZES = (16, 32, 48)

#: apple-touch-icon size (the de-facto 180×180). Rendered OPAQUE on white — iOS composites
#: a transparent icon over black, which mangles a dark mark, so we flatten the background.
APPLE_TOUCH_PX = 180

#: apple-touch background. White is the safe default for a transparent mark on iOS.
_APPLE_TOUCH_BG = (255, 255, 255)


class IconError(Exception):
    """An icon source the pipeline refuses, with a stable error code.

    Mirrors `LogoError`: the router maps `.code` → a 422; the user-facing copy lives
    in the error registry, not here (PQ-5). Codes: ICON_TOO_SMALL (raster under the
    floor), ICON_BAD_ASPECT (raster past ICON_MAX_ASPECT), ICON_SVG_UNRENDERABLE (resvg could
    not rasterize the markup), ICON_UNREADABLE (raster bytes the decoder refused — bomb /
    unknown format).
    """

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class FaviconSet:
    """The generated raster favicon outputs (raw bytes). The caller stores them via
    `core/storage.py` and persists their keys on `site_settings`."""

    ico: bytes  # multi-resolution ICO (16/32/48)
    apple_touch: bytes  # 180×180 opaque PNG


def rasterize_svg(svg_markup: str, px: int) -> bytes:
    """Rasterize SANITIZED SVG markup to a square PNG `px`×`px`, or raise IconError.

    Thin wrapper over resvg. The markup is trusted (sanitized upstream); a render
    failure is still surfaced as a clean ICON_SVG_UNRENDERABLE 422, never a 500.
    """
    try:
        png = resvg_py.svg_to_bytes(svg_string=svg_markup, width=px, height=px)
    except Exception as exc:  # resvg raises bare exceptions on malformed input
        raise IconError("ICON_SVG_UNRENDERABLE") from exc
    data = bytes(png)
    if not data:
        raise IconError("ICON_SVG_UNRENDERABLE")
    return data


def _master_from_svg(svg_markup: str) -> Image.Image:
    """Render the SVG to the raster master (RGBA), preserving transparency."""
    png = rasterize_svg(svg_markup, ICON_MASTER_PX)
    return Image.open(BytesIO(png)).convert("RGBA")


def _master_from_raster(data: bytes) -> Image.Image:
    """Decode untrusted raster bytes → padded square master (RGBA), or raise IconError.

    Reuses the logo pipeline's decode guards (`_open`: bomb cap + format allowlist —
    SVG is NOT an accepted raster here, it takes the SVG path) and pad-to-square (never
    crop a client's mark). Enforces the 300px floor — no upscaling. The floor and the
    aspect are read from the HEADER, before a pixel is decoded; the mark is then scaled
    into ICON_PAD_MAX_PX before the pad, so the square canvas is bounded (BACKLOG-0531).
    """
    try:
        header = _open_header(data)
        if min(header.width, header.height) < ICON_MIN_SOURCE_PX:
            raise IconError("ICON_TOO_SMALL")
        if max(header.width, header.height) > ICON_MAX_ASPECT * min(header.width, header.height):
            raise IconError("ICON_BAD_ASPECT")
        img = _open(data)
    except LogoError as exc:  # unreadable / bomb / non-raster format
        raise IconError("ICON_UNREADABLE") from exc
    img.thumbnail((ICON_PAD_MAX_PX, ICON_PAD_MAX_PX), Image.Resampling.LANCZOS)  # only shrinks
    return _pad_to_square(img)


def build_ico(master: Image.Image) -> bytes:
    """Multi-resolution .ico (16/32/48) from the master. Pillow embeds each size."""
    buf = BytesIO()
    # Pillow downsamples the source into every requested size; the master (256) is well
    # above 48, so each entry is a clean downscale. RGBA entries are PNG-compressed.
    master.convert("RGBA").save(buf, format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    return buf.getvalue()


def build_apple_touch(master: Image.Image) -> bytes:
    """180×180 OPAQUE PNG — the mark flattened onto white (iOS-safe, no black halo)."""
    mark = master.convert("RGBA").resize((APPLE_TOUCH_PX, APPLE_TOUCH_PX), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (APPLE_TOUCH_PX, APPLE_TOUCH_PX), _APPLE_TOUCH_BG)
    canvas.paste(mark, (0, 0), mark)  # use the mark's own alpha as the paste mask
    buf = BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


def generate_favicons(*, svg_markup: str | None = None, raster: bytes | None = None) -> FaviconSet:
    """Build the raster favicon set from EXACTLY ONE source (sanitized SVG or raster bytes).

    Always yields a multi-res .ico + apple-touch PNG — that universality is the whole
    point of generating raster regardless of the source format.
    """
    if (svg_markup is None) == (raster is None):
        raise ValueError("generate_favicons: pass exactly one of svg_markup / raster")
    master = (
        _master_from_svg(svg_markup)
        if svg_markup is not None
        else _master_from_raster(raster or b"")
    )
    return FaviconSet(ico=build_ico(master), apple_touch=build_apple_touch(master))
