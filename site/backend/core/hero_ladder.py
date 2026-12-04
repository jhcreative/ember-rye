"""The image hero's width ladder (BACKLOG-0594): the renditions a hero page may ask for.

No imports, on purpose: `core/images.py` (the plain-width allowlist), `routers/media.py` (the
4:5 crop widths) and `core/hero_warm.py` (what is rendered ahead of the first visitor) all read
these, and the frontend's `lib/hero-photo.ts` names the same numbers in its media rungs. A rung
the server does not list falls through to the ORIGINAL (the 1.78 MB lesson in images.py), so a
width belongs here first and in the page second.

Desktop: the whole photo at its own aspect. 1280 for a laptop at 1x, 1920 for a large screen
or a laptop at 1.5x and up, 2560 for a large retina screen. Phone: the art-directed 4:5 crop;
900 stays the common phone's rung (an iPhone or Pixel at 2x to 3x) so every rendition already
on a live box stays the one a phone is served.
"""

from __future__ import annotations

HERO_DESKTOP_WIDTHS: tuple[int, ...] = (1280, 1920, 2560)
HERO_PHONE_WIDTHS: tuple[int, ...] = (640, 900, 1280)
HERO_PHONE_ASPECT = "4x5"
# The two layouts that draw the photo full bleed through HeroShell. The Text Banner keeps its own
# single rendition (done-when 8).
HERO_PHOTO_LAYOUTS: frozenset[str] = frozenset({"image_hero", "text_hero"})
