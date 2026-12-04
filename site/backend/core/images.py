"""Brand-logo image processing (SITE-LOGO-01).

One uploaded logo → exactly-sized outputs the generated site needs:

  - header mark : WebP at 32px (×1) and 64px (×2 DPR), served via <img srcset>
  - favicon     : PNG at 32px

WHY server-side sizing (BP-3 / Osmani): we ship the browser images at their
native render size so it never downscales a too-big asset on every paint —
that keeps the CPU free for the header's CSS animation. We do NOT ship one
large file and let CSS shrink it.

Two brand-safety / honesty rules are load-bearing here:

  1. PAD, NEVER CROP. A non-square logo is padded onto a transparent square
     canvas (contain). Cropping would mangle a client's mark — we refuse to.
  2. NO UPSCALING. We reject a source too small to make a crisp favicon
     (shorter side < MIN_SOURCE_PX) rather than enlarge it and fake sharpness.
     Because every output target (≤64px) is far below MIN_SOURCE_PX, the resize
     is always a downscale — upscaling is structurally impossible here.

SECURITY (untrusted bytes → an image decoder): the upload is attacker-
controlled. Pillow's decompression-bomb guard (a tiny compressed file that
expands to gigapixels in RAM) is left ENABLED and surfaced as a clean 422,
not a 500 — see `_open`. We also bound accepted formats to the raster types we
actually process; anything else (including SVG, which can carry script) is
rejected before it reaches the rest of the pipeline.
"""

from __future__ import annotations

import re
import struct
from contextlib import suppress
from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError

from core.hero_ladder import HERO_DESKTOP_WIDTHS
from core.image_metadata import STRIPPERS, StripRefused

# --- Tunables (the locked SITE-LOGO-01 decisions, in one place) -------------

#: Source formats we accept. SVG is deliberately absent (script-carrying XSS
#: vector — same posture as the media upload allowlist, ADR-0016/0009).
ACCEPTED_FORMATS = frozenset({"PNG", "JPEG", "WEBP", "GIF"})

#: Hard ceiling on pixels we will DECODE from ANY source (GALLERY-02 / Orly Low).
#: Pillow's own decompression-bomb guard only RAISES at 2× MAX_IMAGE_PIXELS, so a
#: 90–178M px bomb decodes (≈ pixels×4 bytes of RAM) on the default. We pin an
#: explicit cap and reject by DECLARED dimensions in `_open` BEFORE `.load()`
#: allocates anything. 50M px is generous for real web photography (≈8660² / a
#: 50MP camera) while refusing gigapixel bombs. Mirroring it onto the Pillow global
#: makes Pillow's native guard a second backstop (it fires at 2× this).
MAX_DECODE_PIXELS = 50_000_000
Image.MAX_IMAGE_PIXELS = MAX_DECODE_PIXELS


class LogoError(Exception):
    """A logo source the pipeline refuses, with a stable error code.

    The router maps `.code` → an `AppError(code, status=422)`; the message
    registry in `core/errors.py` carries the user-facing text. Carrying only a
    code (not a message) here keeps the user-facing copy in one place (PQ-5).
    """

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


def _open_header(data: bytes) -> Image.Image:
    """Read untrusted bytes' HEADER into an image handle, or raise `LogoError`.

    `Image.open` parses only the header, so `.size` and `.format` are known without
    allocating a single pixel. Everything that can be decided from the header is
    decided here: the decompression-bomb bound (GALLERY-02 / Orly) and the format
    allowlist. The pixels are NOT loaded — `_open` does that; `probe_dimensions`
    deliberately does not.

    Extracted from `_open` (MEDIA-DIM, 2026-09-04) so the bomb bound and the format
    allowlist have exactly ONE definition. A second copy in a dimension probe is a
    second place for a security guard to drift, which is the same reasoning
    `sniff_image`'s own docstring gives for living in this file.
    """
    try:
        img = Image.open(BytesIO(data))
        # Reject by DECLARED dimensions before decoding: `Image.open` reads only the
        # header, so `.size` is known without allocating pixels. A bomb (tiny file,
        # gigapixel dims) is refused HERE, before `.load()` would balloon memory
        # (GALLERY-02 / Orly). LogoError is not in the except set below, so it
        # propagates as the honest 422 rather than being reclassified.
        if img.width * img.height > MAX_DECODE_PIXELS:
            raise LogoError("LOGO_UNREADABLE")
    except Image.DecompressionBombError as exc:
        raise LogoError("LOGO_UNREADABLE") from exc
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise LogoError("LOGO_UNREADABLE") from exc
    if img.format not in ACCEPTED_FORMATS:
        raise LogoError("LOGO_UNREADABLE")
    return img


def _open(data: bytes) -> Image.Image:
    """Decode untrusted bytes into an image, or raise `LogoError`.

    A parse failure, an unsupported/script-bearing format, or a decompression
    bomb all collapse to a clean `LOGO_UNREADABLE` 422 — never a 500. We call
    `load()` so a bomb is detected here (at decode) rather than later mid-resize.
    """
    img = _open_header(data)
    try:
        img.load()
    except Image.DecompressionBombError as exc:
        # A small file that expands to gigapixels — refuse it as unreadable
        # input, don't let it balloon memory. (Guard is Pillow's default; we
        # turn its error into our honest 422 instead of a crash.)
        raise LogoError("LOGO_UNREADABLE") from exc
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise LogoError("LOGO_UNREADABLE") from exc
    # Upright before any resize or crop (BACKLOG-0514, Orly's condition 2). The stored original
    # keeps Orientation as a tag and a browser draws it upright, so a rendition cut from the
    # stored pixels came out sideways: a 400x300 tagged 6 rendered 200x150. A tag Pillow cannot
    # read leaves the pixels as stored, which is what a browser does with it too.
    with suppress(OSError, ValueError, SyntaxError, struct.error):
        ImageOps.exif_transpose(img, in_place=True)
    return img


#: Orientation values whose transform swaps the axes (transpose, 90 CW, transverse, 90 CCW).
_SWAPS_AXES = frozenset({5, 6, 7, 8})


def _orientation(img: Image.Image) -> int:
    """The EXIF Orientation from the header alone; 1 when there is none or it cannot be read.

    Reads `info["exif"]` (parsed at open for JPEG and WebP) rather than `getexif()`, which on a
    PNG whose eXIf follows the IDAT would load the pixels: this stays header-only."""
    raw = img.info.get("exif")
    if not isinstance(raw, bytes):
        return 1
    try:
        exif = Image.Exif()
        exif.load(raw)
        value = exif.get(0x0112, 1)
    except (OSError, ValueError, SyntaxError, struct.error):
        return 1
    return value if isinstance(value, int) else 1


def probe_dimensions(data: bytes) -> tuple[int, int] | None:
    """The stored image's drawn `(width, height)`, Orientation applied, or `None` if unreadable.

    HEADER ONLY — no `load()`, no pixels. Probing all 122 originals on a real
    instance costs ~20 ms in total, so this is free on the upload path next to the
    encode and the storage write already there.

    Returns `None` rather than raising for anything `_open_header` refuses. Callers
    are recording provenance, not validating an upload: a file whose dimensions
    cannot be read is a row that keeps NULL dimensions and renders without the
    attributes, which is the honest degradation (PQ-5). The upload path's OWN
    validation still runs through `sniff_image`/`_open` and is unchanged — this
    never becomes the thing that decides whether an upload is accepted.
    """
    try:
        img = _open_header(data)
    except LogoError:
        return None
    width, height = img.width, img.height
    # The size a browser DRAWS (BACKLOG-0514): Orientation 5-8 swaps the axes, and a sideways
    # width/height reserves a landscape box for a portrait photo.
    if _orientation(img) in _SWAPS_AXES:
        width, height = height, width
    # A zero or negative axis is not a dimension we can reserve a box from, and
    # storing it would put a `width="0"` in real markup. Treat as unknown.
    if width <= 0 or height <= 0:
        return None
    return width, height


def _pad_to_square(img: Image.Image) -> Image.Image:
    """Contain the mark on a transparent square canvas — never crop.

    The canvas side is the LONGER source edge, so the whole mark survives; the
    image is centered and the surrounding area is fully transparent (RGBA). An
    already-square source passes through unchanged in dimensions.
    """
    rgba = img.convert("RGBA")
    side = max(rgba.width, rgba.height)
    if rgba.width == side and rgba.height == side:
        return rgba
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    offset = ((side - rgba.width) // 2, (side - rgba.height) // 2)
    canvas.paste(rgba, offset)
    return canvas


# Responsive content-image variants (GALLERY-01 / AC-5; BLOCKS-06 / §9). A FIXED
# allowlist of widths — not an open `?w=` — so one image yields at most this many
# cached renditions: that bound is the DoS / cache-flooding control (Orly), and it
# keeps compute event-driven (we only ever render these few sizes, lazily, on first
# request — feedback: compute restraint). Tunable, but always a closed set.
#
# The set is layout-aligned (interaction model §9, ADR-0023 build note): an image is
# served at a size it is ACTUALLY DRAWN, never a size in between. Use mapping:
#   300  = legacy phones + gallery thumbnails
#   400  = phone content (the centred 400 measure) + tablet/desktop float (small)
#   600  = desktop float (large — the author's 400|600 choice on the selected float)
#   900  = full-width content (text-forward 900 AND the image-rich 1080 cap — 900 ≈
#          1080 is an acceptable upscale, so there is deliberately NO 1080 rendition)
#   full = the original (un-resized serve path) — lightbox + the ×2 retina source the
#          browser picks for a 1080 slot on a 2× screen
# Supersedes the prior {240,480,720,960,1440} (BLOCKS-06). The cache-flood bound is
# now |4 widths| × N_media (down from 5); the GALLERY-02 posture (bounded set,
# off-event-loop render, per-key render-lock, decode cap) is unchanged in kind.
#: 1600 is here for the HERO, which is the only full-bleed element on the site and the
#: only consumer above 900. Leaving it out did NOT save bandwidth — it cost it: an
#: un-allowlisted width falls through to serving the ORIGINAL upload, so the hero shipped
#: 1,779,430 bytes where a q82 variant of the same image is 144,364 (12× smaller). Measured
#: on curationapp.com, 2026-07-29; Lighthouse scored the page 62 with a 12.7s LCP.
#: The silent-fallthrough shape is the same one that makes `?ar=4x5` at an unlisted width
#: return an uncropped 200 — an unsupported parameter should be loud, not merely large.
#: 440 and 880 are the EVENT CARD, whose slot is fixed rather than fluid (John,
#: 2026-08-13: "feed card will always be same pixel size in page so images can always be
#: exact pixel size required there"). The rail column is 440px, so 440 is the 1× rendition
#: and 880 the 2× one — the two exact sizes that box can ever need, and nothing in between
#: to choose from. This is the opposite case to the responsive ladder above: there, widths
#: are candidates a browser picks between; here the CSS has already decided.
#:
#: They must be listed HERE or the whole point is lost, and lost silently: `?w=440` outside
#: this tuple does not 400, it serves the ORIGINAL — the same fallthrough that cost 1.78 MB
#: on curationapp's hero. A fixed slot asking for an unlisted exact width is the worst of
#: both, an original shipped behind a URL that reads like a rendition.
#: BACKLOG-0594 adds the image hero's desktop ladder (1280, 1920, 2560; core/hero_ladder.py).
ALLOWED_VARIANT_WIDTHS = (300, 400, 440, 600, 880, 900, 1600, *HERO_DESKTOP_WIDTHS)

#: Height-based variants, for content whose slot is fixed on the CROSS axis instead of
#: the main one (the logo-wall carousel, GALLERY-03 — logo marks span every aspect ratio
#: a client might upload, wide wordmarks to near-square icons alike, so a WIDTH-based
#: variant cannot bound the OTHER dimension: request the logo-wall's own row height by
#: WIDTH and a tall/narrow source still arrives at whatever height its own aspect ratio
#: produces, unbounded — exactly the same silent-fallthrough shape ALLOWED_VARIANT_WIDTHS'
#: own comment already lost 1.78 MB to on the hero, just on the other axis.
#:
#: 50 / 100 / 150 are 1× / 2× / 3× of the logo wall's ACTUAL row height, which is
#: `height: 50px` in `frontend-react/app/app.scss` (`.tlr-gallery-logo-image`).
#:
#: THESE NUMBERS ARE DERIVED FROM A CSS DECLARATION, and that is the coupling to keep.
#: The previous pair was (120, 240) and this comment used to claim 120 was "the logo
#: wall's own row height (1×)". It was not, and had not been since the CSS settled at
#: 50px — a 1× device downloaded a 120px-tall image for a 50px box, 2.4× on the long
#: axis and ~5.8× in area. That is the SAME drift the width allowlist's own comment
#: records costing 1.78 MB on curationapp's hero: a constant that outlived the layout
#: it described. Measured over the real 22-logo wall on johnhiemstra.com, the old ladder
#: shipped 250,536 B (AVIF, DPR 1) and 421,623 B (DPR 2); this one ships 98,747 B and
#: 185,923 B — −60.6% and −55.9%, and −38.7% at the DPR 2.625 Lighthouse emulates.
#: Bytes go DOWN on every device and up on none.
#:
#: If John and Jony change the row height, THESE RUNGS MOVE WITH IT. `media-url.ts`
#: already states the two-files-must-move-together rule for its mirror of this tuple;
#: the third leg is the CSS line above, and forgetting it is exactly how 120 drifted.
#:
#: REPLACED, not extended. The allowlist is a DoS/cache-flood bound (GALLERY-02, Orly),
#: so keeping five rungs where three are used widens the surface for nothing. Cached
#: `@h120`/`@h240` variant files on existing instances become unreferenced — harmless,
#: they are content-addressed and simply never requested again.
#:
#: A closed set, same DoS/cache-flood bound as the width allowlist (Orly) — do not widen
#: this to an open `?h=`.
ALLOWED_VARIANT_HEIGHTS = (50, 100, 150)

#: WebP quality for CONTENT imagery — gallery, body images, product shots. The number a
#: reader may look at closely, and the one that is not worth shaving.
DEFAULT_WEBP_QUALITY = 82

#: WebP quality for the HERO, which is a different viewing condition rather than a cheaper
#: taste (John, 2026-08-11). A hero renders full-bleed UNDER a 60% scrim
#: (`--tlr-hero-overlay`), and the docked band renders the same file blurred behind glass —
#: so the detail q82 is buying is being deliberately covered up by the composition.
#:
#: Measured on Bloom's hero, the LCP image on every hero page:
#:     w=1600         q82  349,524 B     w=900&ar=4x5   q82  297,478 B
#: Lighthouse flagged 138.6 KiB of savings on the mobile rendition alone and scored the page
#: 78. It is the LCP element, so these bytes are on the critical path by definition.
#:
#: 70 rather than lower: WebP falls off a cliff below ~65 on the wide flat gradients a
#: scrimmed photograph is mostly made of, and banding survives a scrim where fine detail
#: does not.
HERO_WEBP_QUALITY = 70

#: AVIF quality ladder. AVIF is NOT WebP's scale — 60 here is perceptually near WebP 80, which
#: is why the numbers look lower and are not a quality cut. Measured on Bloom's hero
#: (864x1080, the source-limited 4:5 crop of a 1920x1080 JPEG):
#:
#:     WebP q70   238,320 B   encode 184 ms
#:     AVIF q60   171,327 B   encode  76 ms      -28% on the wire, and CHEAPER to produce
#:
#: The encode being faster is not a typo: our WebP path uses `method=6`, Pillow's slowest and
#: smallest setting, which costs more CPU than AVIF's default effort. So the on-demand render
#: path gets cheaper by adopting this, not more expensive — the availability question this
#: would otherwise raise (a slow encode inside a request) does not arise.
DEFAULT_AVIF_QUALITY = 65
HERO_AVIF_QUALITY = 60

#: The encoders a variant may be produced in, by the token used in cache keys and URLs.
#: A closed set: the serve path chooses between them from the client's Accept header, and
#: anything outside it is not reachable.
VARIANT_FORMATS = {"webp": "WEBP", "avif": "AVIF"}


#: The longest side either encoder takes: WebP refuses past 16,383 px ("Image size exceeds WebP
#: limit"), and AVIF is held to the same so the two formats of one key match. A derived axis (the
#: height of a `?w=` variant, the width of a `?h=` one) can pass it on an extreme-aspect source
#: (900x55000 at w=300 is 300x18333), so every variant is fitted below it (BACKLOG-0532).
ENCODER_MAX_SIDE = 16_383


def _fit_encoder(width: int, height: int) -> tuple[int, int]:
    """Scale (width, height) down, aspect kept, until neither side passes ENCODER_MAX_SIDE. Only
    ever shrinks, so the never-upscale rule holds; a side never reaches 0."""
    longest = max(width, height)
    if longest <= ENCODER_MAX_SIDE:
        return width, height
    scale = ENCODER_MAX_SIDE / longest
    return max(1, round(width * scale)), max(1, round(height * scale))


def _encode(img: Image.Image, buf: BytesIO, fmt: str, quality: int) -> None:
    """Write `img` into `buf` as WEBP or AVIF. One place, so the two rendition paths (plain
    downscale and focal crop) cannot drift on encoder settings.

    `method=6` is WebP-only — Pillow's slowest, smallest setting. It is affordable because a
    variant is rendered ONCE and cached forever; AVIF has no equivalent knob here and its
    default effort already beats that WebP setting on both size AND time.
    """
    if fmt == "AVIF":
        img.save(buf, format="AVIF", quality=quality)
    else:
        img.save(buf, format="WEBP", quality=quality, method=6)


def resize_to_width(
    data: bytes,
    width: int,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bytes | None:
    """Downscale `data` to `width` px wide (aspect preserved), encoded WebP.

    Returns None when the source is already <= `width` — we **never upscale** (an
    upscaled image is faked sharpness, the same honesty rule as the logo pipeline);
    the caller serves the original instead. Returns None on any decode failure too,
    so a serve route falls back to the original rather than 500-ing.
    """
    try:
        img = _open(data)
    except LogoError:
        return None
    if img.width <= width:
        return None
    width, height = _fit_encoder(width, round(img.height * width / img.width))
    if img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGB")
    variant = img.resize((width, height), Image.Resampling.LANCZOS)
    buf = BytesIO()
    # method=6 always (slowest encode, smallest file — this runs once per variant and is
    # cached forever). `quality` defaults to DEFAULT_WEBP_QUALITY; the hero passes
    # HERO_WEBP_QUALITY because it is viewed under a scrim, not because bytes are worth more
    # there. Lossy, unlike the logo's lossless mark (BP-3).
    _encode(variant, buf, fmt, quality)
    return buf.getvalue()


def resize_to_height(
    data: bytes,
    height: int,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bytes | None:
    """Downscale `data` to `height` px tall (aspect preserved), encoded WebP.

    The height-axis twin of `resize_to_width` — same never-upscale rule (returns None
    when the source is already <= `height`; the caller serves the original), same
    decode-failure fallback, same encoder. Exists because a fixed-HEIGHT row (the
    logo-wall carousel) cannot be served correctly by a width-based variant: logo marks
    span every aspect ratio, so bounding width does nothing to bound height, and a
    narrow/tall source would arrive unbounded on the axis that actually matters here.
    """
    try:
        img = _open(data)
    except LogoError:
        return None
    if img.height <= height:
        return None
    width, height = _fit_encoder(round(img.width * height / img.height), height)
    if img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGB")
    variant = img.resize((width, height), Image.Resampling.LANCZOS)
    buf = BytesIO()
    _encode(variant, buf, fmt, quality)
    return buf.getvalue()


def sniff_image(data: bytes) -> tuple[str, str] | None:
    """Return (content_type, ext) from the file's MAGIC BYTES, or None if the bytes
    are not a recognized raster image. The client's declared type is never trusted.

    This function IS the accepted-type policy for anything that gets STORED: what it
    does not match is refused. It lives here, beside the decode pipeline, because it
    gained a second caller in ALBUM-07 (`core/bootstrap.py`'s reference-instance seed)
    and a security allowlist with two copies is one that will diverge silently — both
    copies keep passing their own tests while disagreeing about what is admissible.

    Distinct from `ACCEPTED_FORMATS` above, deliberately: that gates what Pillow will
    DECODE for processing; this gates what we will STORE, from bytes alone, without
    handing an unknown file to a decoder first. SVG is absent from both (ADR-0009) —
    it is an executable document, not a raster image.
    """
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ("image/png", "png")
    if data[:3] == b"\xff\xd8\xff":
        return ("image/jpeg", "jpg")
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ("image/gif", "gif")
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ("image/webp", "webp")
    return None


def admit_image(data: bytes) -> tuple[bytes, str, str] | None:
    """`(stored_bytes, content_type, ext)` for bytes about to be STORED as an original, or None.

    The one door every stored original passes: upload, the byte restore and the seed
    (BACKLOG-0514, Orly's condition 3), and the site's raster header mark (BACKLOG-0525; an
    uploaded `.ico` takes `core.icon_metadata`, whose PNG frames use this same allowlist; the
    full list of doors is in 0525's ruling). It is `sniff_image` plus the metadata strip, beside it
    for the reason `sniff_image` gives: an allowlist with two copies diverges.

    SECURITY: what this defends against. The original is public (the gallery zoom, the cover
    zoom and the Person image link it), and a phone photo carries the GPS position where it was
    taken, the camera's serial numbers, and thumbnails, gain maps or a motion clip that may show
    more than the published picture. `core.image_metadata` keeps Orly's allowlist (the image,
    Orientation, the colour profile, the house credit) and drops everything else.

    None means refuse with the sniff's 415: either not an accepted raster, or a container the
    stripper cannot walk. Never the input untouched because the strip failed (condition 5).

    The importer does NOT come through here (condition 4): its sha256 check against the export
    is an integrity control. An imported library is cleaned by
    `scripts/strip_media_metadata.py`, dry run first.
    """
    sniffed = sniff_image(data)
    if sniffed is None:
        return None
    try:
        stored = STRIPPERS[sniffed[1]](data, [])
    except StripRefused:
        return None
    return stored, sniffed[0], sniffed[1]


#: Portrait mobile crop target (D-08). ONE allowlisted aspect keeps the crop-variant
#: cache bounded (see routers.media). 4:5 = 0.8 (width/height), the mobile rendition.
MOBILE_CROP_ASPECT = (4, 5)


def crop_key(source_key: str, w: int, ar: str, qfx: float, qfy: float, qtag: str, ext: str) -> str:
    """The cache key of one crop rendition. The `ar` token is in it, so two aspects never collide
    in cache. One function, because the serve route and the blog's cover warm (BACKLOG-0486) must
    name the same file: a warm that wrote a key the route never reads would report success and
    leave every cover cold."""
    return f"{source_key}@{w}-{ar}-{qfx:.1f}-{qfy:.1f}{qtag}.{ext}"


_FOCAL_CROP = re.compile(r"@\d+-\d+x\d+-(\d\.\d)-(\d\.\d)(?:-q\d+)?\.[a-z]+$")


def is_focal_crop_key(key: str) -> bool:
    """Is `key` a crop at a focal point other than the centre? The centre's crops come from a
    closed set; the others are what BACKLOG-0534's per-media budget holds. Reads `crop_key`'s
    own format, so the two change together."""
    m = _FOCAL_CROP.search(key)
    return m is not None and (m[1], m[2]) != ("0.5", "0.5")


def crop_to_aspect(
    data: bytes,
    target_width: int,
    aspect_w: int,
    aspect_h: int,
    focal_x: float = 0.5,
    focal_y: float = 0.5,
    quality: int = DEFAULT_WEBP_QUALITY,
    fmt: str = "WEBP",
) -> bytes | None:
    """Crop to `aspect_w:aspect_h` around the focal point, downscale to at most
    `target_width` (never upscale), encode WebP. D-08 mobile rendition.

    The focal point (0..1 of the source, default centre) marks what must stay in
    frame: the crop window is the LARGEST sub-rectangle of the source with the target
    aspect, centred on the focal point and clamped to stay inside the image. So a
    hero honours the author's focal choice; every other image auto-centres (0.5,0.5).
    Never upscales — a crop narrower than `target_width` is served at its own width
    (honest pixels, the same rule as `resize_to_width`). Returns None only on a decode
    failure, so the serve route falls back to the original rather than 500-ing.
    """
    try:
        img = _open(data)
    except LogoError:
        return None
    if img.mode not in ("RGB", "RGBA", "L"):
        img = img.convert("RGB")
    src_w, src_h = img.width, img.height
    target_ratio = aspect_w / aspect_h  # width/height; 4:5 = 0.8 (portrait)
    if src_w / src_h > target_ratio:
        # Source is WIDER than the target aspect → keep full height, crop the width.
        crop_h = src_h
        crop_w = round(src_h * target_ratio)
    else:
        # Source is TALLER/narrower → keep full width, crop the height.
        crop_w = src_w
        crop_h = round(src_w / target_ratio)
    # Centre the window on the (clamped) focal point, then clamp the window itself so
    # it never runs off the edge — the focal point drifts from centre only as far as
    # the image allows.
    fx = min(1.0, max(0.0, focal_x))
    fy = min(1.0, max(0.0, focal_y))
    left = min(max(0, round(fx * src_w - crop_w / 2)), src_w - crop_w)
    top = min(max(0, round(fy * src_h - crop_h / 2)), src_h - crop_h)
    window = img.crop((left, top, left + crop_w, top + crop_h))
    out_w = min(crop_w, target_width)  # downscale only — never fake sharpness
    size = _fit_encoder(out_w, round(crop_h * out_w / crop_w))
    if size != window.size:
        window = window.resize(size, Image.Resampling.LANCZOS)
    buf = BytesIO()
    _encode(window, buf, fmt, quality)
    return buf.getvalue()
