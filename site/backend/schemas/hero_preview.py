"""The image hero's preview on the page read (BACKLOG-0594).

Kept out of `schemas/pages.py` (past its BACKLOG-0233 ceiling); `PageRead` inherits the field
through `PageReadExtras`, like the other split-out fields.

The strings are written into the page's CSS (`url("…")` and a colour), so the patterns are the
control, not decoration: a data URI of the base64 alphabet only and a six-digit hex colour. A
sidecar that does not match is dropped on the way out (`core/hero_preview.page_preview`), never
escaped into the page.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

PREVIEW_URI_PATTERN = r"^data:image/webp;base64,[A-Za-z0-9+/]+={0,2}$"
TONE_PATTERN = r"^#[0-9a-f]{6}$"


class HeroPreviewCrop(BaseModel):
    uri: str = Field(
        pattern=PREVIEW_URI_PATTERN,
        max_length=2048,
        description="The crop 32 px wide, blurred, as a WebP data URI.",
    )
    tone: str = Field(pattern=TONE_PATTERN, description="The crop's mean colour, `#rrggbb`.")


class HeroPreview(BaseModel):
    desktop: HeroPreviewCrop = Field(description="The whole photo, for the desktop hero.")
    phone: HeroPreviewCrop = Field(description="The 4:5 crop at the hero's focal point.")


class HeroPreviewField(BaseModel):
    hero_preview: HeroPreview | None = Field(
        default=None,
        description=(
            "The image hero's first frame (BACKLOG-0594): a tiny blurred preview and tone per "
            "crop, present once the hero's renditions are rendered. Null for a page without a "
            "photo hero, or before its warm has run; the page then renders as it always has."
        ),
    )
