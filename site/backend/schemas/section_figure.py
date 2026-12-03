"""The Section's floated FIGURE (ADR-0023 Decision 1 + ⟐), and its caption (BACKLOG-0372).

Its own module, as `schemas/video_block.py` is, because `schemas/blocks.py` sits past its
BACKLOG-0233 ceiling and may not grow; 0372 added the caption here. `schemas.blocks` re-exports
the figure and its types, so every import path and the OpenAPI schema names are unchanged.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# Restated, not imported, because `schemas.blocks` imports this module; a test pins them equal to
# `MAX_MEDIA_ID_LEN` / `MAX_ALT_LEN` there. The caption bound is the image block's (ADR-0023).
MAX_FIGURE_MEDIA_ID_LEN = 64
MAX_FIGURE_ALT_LEN = 300
MAX_FIGURE_CAPTION_LEN = 500

# Allowed float render widths (px), ADR-0023 §9 responsive-composition set. A
# bounded enum, not a free integer — an arbitrary width is a layout/DoS smell and a
# render-cache fan-out. 300/400/600 are the three float widths from the rendition set
# (300·400·600·900·full); a Section figure floats, so the two wider float widths applied
# plus 300 (John, 2026-08-14) for a smaller in-paragraph image than 400 previously allowed.
FloatWidth = Literal[300, 400, 600]
DEFAULT_FLOAT_WIDTH: FloatWidth = 400


# Float-ONLY per the 2026-06-22 reconciliation (ADR-0023 ⟐): a Section figure is
# always an in-paragraph float; full-width is the `ImageBlock`, never a Section
# figure. `full` is deliberately ABSENT from the vocabulary.
FigurePlacement = Literal["float-left", "float-right"]


class FigureNode(BaseModel):
    """An image floated inside the Section flow (ADR-0023 Decision 1 + ⟐).

    `media_id` REFERENCES the media library (ADR-0009/0016) exactly like a
    GalleryItem — bytes are never copied into the tree. `alt` is REQUIRED (Jony §4:
    "no alt, no insert"). `placement` is float-left|float-right only (the Pointer
    L/R toggle, ADR-0019). `float_width` is the rendered float width in px — a
    bounded enum (300|400|600), defaulting to 400.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["figure"]
    media_id: str = Field(
        ...,
        min_length=1,
        max_length=MAX_FIGURE_MEDIA_ID_LEN,
        description="UUID of the media-library row this figure displays (referenced, not copied).",
        examples=["7b6f1c2e-0a1b-4c3d-8e5f-9a0b1c2d3e4f"],
    )
    alt: str = Field(
        ...,
        min_length=1,
        max_length=MAX_FIGURE_ALT_LEN,
        description="Required content alt (AT/SEO). The gallery-item rule (ADR-0021).",
        examples=["A florist arranging dahlias at the Sarasota studio bench"],
    )
    placement: FigurePlacement = Field(
        ...,
        description="float-left|float-right — the in-paragraph float side (Pointer L/R toggle).",
        examples=["float-right"],
    )
    float_width: FloatWidth = Field(
        default=DEFAULT_FLOAT_WIDTH,
        description=(
            "Rendered float width in px (ADR-0023 §9 rendition set). 300, 400 (default), or 600; "
            "a bounded enum, not a free integer — the same DoS/render-cache posture as the "
            "gallery variant widths."
        ),
        examples=[400],
    )
    caption: str | None = Field(
        default=None,
        # T-1 (v1.0.6 DOD-3): absent, never null, so an uncaptioned figure stores what 1.0.3 read.
        exclude_if=lambda v: v is None,
        max_length=MAX_FIGURE_CAPTION_LEN,
        description=(
            "BACKLOG-0372 — optional caption under the float, at the float's width, in the image "
            "block's caption voice. Escaped DOM text; blank → none."
        ),
        examples=["Federico Zandomeneghi, Conversation at the Table, 1890."],
    )
