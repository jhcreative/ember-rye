"""The BLOCKQUOTE page block: a featured quote (BLOCKS-11).

Its own module, as `schemas/video_block.py` and `schemas/content_blocks.py` are, because
`schemas/blocks.py` sits past its BACKLOG-0233 ceiling and may not grow; moved verbatim in
v1.1.0 to make room for the code-sample and small-print blocks (0417, 0414). `schemas.blocks`
re-exports the block and its bounds, so every import path, the block union and the OpenAPI
schema name are unchanged.

SECURITY POSTURE: the module docstring of `schemas/blocks.py` governs.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.href import safe_href
from schemas.prose import MAX_HREF_LEN

# The background media id is bounded like every block's (`schemas.blocks.MAX_MEDIA_ID_LEN`;
# restated, not imported, because `schemas.blocks` imports this module). A test pins the two equal.
MAX_BACKGROUND_MEDIA_ID_LEN = 64

# Blockquote bounds (BLOCKS-11 — a featured quote). Same finite-but-generous DoS posture: a real
# quote is a sentence or a short testimonial, an attribution a name and a role. The ceilings bound
# an abusive jsonb payload without constraining authoring.
MAX_QUOTE_LEN = 2000
MAX_ATTRIBUTION_LEN = 160
MAX_QUOTE_SOURCE_LEN = 200


# ── The blockquote block (BLOCKS-11 — a featured quote) ───────────────────────
#
# A standalone quote PANEL (a page block, added via +Panel) — distinct from the Section prose tree.
# It carries NO inline vocabulary in v1: `quote` is PLAIN TEXT (a pull-quote needs no bold/link),
# which keeps the render path a single escaped interpolation. Same airtight posture as the rest of
# the module — every field renders as ESCAPED DOM text; `source_url` goes through the ONE edge
# allow-list (core.href.safe_href, DRY); extra="forbid" 422s an unknown field before the DB.
#
# Block-level ONLY: `blockquote` is a PageBlock, NOT a SectionContentNode — a blockquote inside a
# Section's `content` list still 422s (the {h3, p, cta} vocabulary is unchanged). `quote` is
# REQUIRED at the edge (min_length=1); a quote with no text is not a quote. The editor keeps a
# just-added, unfilled blockquote in client state but PRUNES it from the save payload (PQ-21), so
# autosave never 422s on work-in-progress — only a complete blockquote reaches the wire.

# The optional background treatment (John, 2026-07-15). `plain` = no fill (the quote sits on
# the page in the heading colour — the brand primary when it's dark, i.e. "almost black").
# `primary` = a brand-primary fill with WCAG-safe on-brand text (the theme validates that pair
# at scaffold, exactly as a CTA button does). `image` = a background image under a brand-primary
# scrim (hero-like) with on-brand text. Colour discipline holds: a light/accent-only primary is
# constrained by the scaffold theme, so `primary`/`image` never carry text below AA.
BlockquoteBackground = Literal["plain", "primary", "image"]


class BlockquoteBlock(BaseModel):
    """A featured quote — required `quote` + optional attribution/source/link (BLOCKS-11).

    Renders the semantic HTML5 quote pattern (system-generated at render, escaped):
    `<figure class="tlr-quote"><blockquote cite="…">…</blockquote><figcaption>— Name,
    <cite>Source</cite></figcaption></figure>`. The `<figcaption>` is emitted ONLY when at
    least one of attribution/source/source_url is set (an anonymous pull-quote is just the
    blockquote). `<cite>` marks the SOURCE/work — not the person — per the HTML5 spec; the
    `cite` attribute carries `source_url` when present.

    v1 carries no inline formatting — `quote` is plain escaped text. `source_url` is an
    optional public link through the SAME edge allow-list as every other href
    (core.href.safe_href — https:// or site-relative; javascript:/data:/http:/protocol-
    relative rejected before the DB).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["blockquote"]
    quote: str = Field(
        ...,
        min_length=1,
        max_length=MAX_QUOTE_LEN,
        description="The quote text. Escaped DOM text — never markup. Required (a quote has text).",
        examples=[
            "Most software fails because nobody loved it enough to make it want to exist.",
        ],
    )
    attribution: str | None = Field(
        default=None,
        max_length=MAX_ATTRIBUTION_LEN,
        description=(
            "Optional attribution — the name/who said it. Escaped DOM text; shown only when set."
        ),
        examples=["John Hiemstra"],
    )
    source: str | None = Field(
        default=None,
        max_length=MAX_QUOTE_SOURCE_LEN,
        description="Optional source — a role/publication rendered in <cite>. Escaped DOM text.",
        examples=["Founder, JHC"],
    )
    source_url: str | None = Field(
        default=None,
        max_length=MAX_HREF_LEN,
        description=(
            "Optional public link for the source. https:// or site-relative ('/…'|'#…') only — "
            "the SAME edge allow-list as an inline link (core.href, reuse)."
        ),
        examples=["https://johnhiemstra.com"],
    )
    background: BlockquoteBackground = Field(
        default="plain",
        description=(
            "Optional background treatment: 'plain' (no fill), 'primary' (brand-primary fill "
            "with WCAG-safe on-brand text), or 'image' (a background image under a brand-primary "
            "scrim). Defaults to 'plain'."
        ),
        examples=["plain"],
    )
    background_media_id: str | None = Field(
        default=None,
        max_length=MAX_BACKGROUND_MEDIA_ID_LEN,
        description=(
            "Media-library reference for the 'image' background (required iff background=='image'; "
            "referenced, not copied — the gallery/figure posture). Ignored for other backgrounds."
        ),
    )

    @field_validator("source_url")
    @classmethod
    def _source_url(cls, v: str | None) -> str | None:
        return safe_href(v)

    @model_validator(mode="after")
    def _background_image_needs_media(self) -> BlockquoteBlock:
        # An 'image' background MUST reference a media row (like an inline ImageBlock needs its
        # source). The editor picks the image before committing the 'image' choice, so this is
        # the honest edge backstop; a non-image background ignores any media id at render.
        if self.background == "image" and not (
            self.background_media_id and self.background_media_id.strip()
        ):
            raise ValueError("blockquote image background requires background_media_id")
        return self
