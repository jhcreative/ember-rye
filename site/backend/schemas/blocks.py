"""Blocks content model — the typed block stack as a page-scoped binding (ADR-0023).

A page is optionally an **ordered list of typed blocks** (Section / Image / Media /
Code) instead of a single `html` buffer — Code-or-Blocks exclusive per page
(`content_mode`). This module is the **API edge**: it hardens the ADR-0023 spike
(`docs/design/section-content-model-schema.py`) into the discriminated-union tree
the router validates before anything reaches `pages.blocks` (an opaque jsonb column,
the proven gallery/feed posture — ADR-0021 / Plan 1).

Two altitudes, two distinct discriminated unions (keeping them separate is what stops
the page stack and the prose tree from bleeding into one another — ADR-0023 §2):

  - INNER (the Section composition): a BOUNDED structure (ADR-0024, the C-pivot) — a
    required `headline` (h2), one ordered `content` list of INTERSPERSED body nodes
    (0..N, reorderable, closed to {h3, p, cta, ul}), an optional `image` (FigureNode). The
    headline and image are single structural anchors; the body is a closed-vocabulary
    list. Cardinality (1 h2, ≤1 image) and the forced-first headline are STRUCTURALLY
    impossible to violate — no state can express "two headlines", "h2 in the middle", or
    an h4+. Subheadings are unbounded content nodes (2026-06-25 amendment). This is the
    airtight-by-construction principle ADR-0022 applied to markup, now applied to STRUCTURE.
  - OUTER (the page stack): an ordered list of `PageBlock` — Section / Image / Media /
    Code. `type` discriminates.

SECURITY POSTURE (ADR-0023 §7 — author-text/href trust, the dimension Orly signs off):
the block tree carries author text (`inline.text`, figure/image `alt`, Section prose)
and `href`s that SURFACE ON A PUBLIC PAGE. The model is airtight *by construction*:

  - There is **no HTML in the author model** — markup is system-generated at render
    (BLOCKS-02), which HTML-escapes every interpolated value. The author cannot even
    *express* markup; there is no escape hatch. This is narrower than the gallery.
  - Every public `href` (inline link, `BlockquoteBlock.source_url`) goes through the SAME
    edge allow-list as a gallery item — `core.href.safe_href`, one source of truth
    (DRY). javascript:/data:/http:/protocol-relative are rejected at the edge. The one
    external embed (a YouTube video) is not a free-form href at all: `VideoBlock` stores a
    shape-bounded 11-char id, never a URL (ADR-0035).
  - `extra="forbid"` + exhaustive `type` discriminators + the bounded named-field
    Section mean an unknown block type, a node in the wrong slot (an h2 in the content
    list), a second headline/image, an h4+, an unknown field, or an out-of-vocabulary
    mark **422s before the DB** — never a silent accept, never a 500. The structure
    itself cannot express a malformed hierarchy (ADR-0024).

Re-review trigger (ADR-0023 §7): if a renderer ever sets markup from author data via a
raw path, or a new mark/node admits markup, this airtightness is void and the path is
re-reviewed.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from core.href import safe_href
from core.pages import SLUG_REGEX
from schemas.content_blocks import CalloutBlock, FactsBlock, TableBlock
from schemas.cta_frame import (  # re-exported: schemas.blocks stays the import path
    MAX_SIGNUP_BODY_LEN as MAX_SIGNUP_BODY_LEN,
)
from schemas.cta_frame import (
    MAX_SIGNUP_HEADING_LEN as MAX_SIGNUP_HEADING_LEN,
)
from schemas.cta_frame import (
    MAX_SIGNUP_LIST_REF_LEN as MAX_SIGNUP_LIST_REF_LEN,
)
from schemas.cta_frame import CtaContextImage as CtaContextImage
from schemas.cta_frame import SignupBlock as SignupBlock
from schemas.prose import (
    MAX_CITE_ID_LEN as MAX_CITE_ID_LEN,
)
from schemas.prose import (
    MAX_CTA_LABEL_LEN as MAX_CTA_LABEL_LEN,
)
from schemas.prose import (
    MAX_HREF_LEN as MAX_HREF_LEN,
)
from schemas.prose import (  # re-exported: schemas.blocks stays the import path
    MAX_INLINES_PER_NODE as MAX_INLINES_PER_NODE,
)
from schemas.prose import (
    MAX_LIST_ITEMS as MAX_LIST_ITEMS,
)
from schemas.prose import AnyList
from schemas.prose import (
    CallToAction as CallToAction,
)
from schemas.prose import (
    CiteInline as CiteInline,
)
from schemas.prose import (
    Headline as Headline,
)
from schemas.prose import (
    Inline as Inline,
)
from schemas.prose import (
    InlineMark as InlineMark,
)
from schemas.prose import (
    ListItem as ListItem,
)
from schemas.prose import (
    ListNode as ListNode,
)
from schemas.prose import (
    Paragraph as Paragraph,
)
from schemas.prose import (
    PlainInline as PlainInline,
)
from schemas.prose import (
    RichInline as RichInline,
)
from schemas.prose import (
    SectionContentNode as SectionContentNode,
)
from schemas.prose import (
    Subheading as Subheading,
)
from schemas.quote_block import (  # re-exported: schemas.blocks stays the import path
    MAX_ATTRIBUTION_LEN as MAX_ATTRIBUTION_LEN,
)
from schemas.quote_block import (
    MAX_QUOTE_LEN as MAX_QUOTE_LEN,
)
from schemas.quote_block import (
    MAX_QUOTE_SOURCE_LEN as MAX_QUOTE_SOURCE_LEN,
)
from schemas.quote_block import (
    BlockquoteBackground as BlockquoteBackground,
)
from schemas.quote_block import (
    BlockquoteBlock as BlockquoteBlock,
)
from schemas.section_anchor import SECTION_ANCHOR_FIELD, SectionAnchor
from schemas.section_eyebrow import SECTION_EYEBROW_FIELD, SectionEyebrow
from schemas.section_figure import (  # re-exported: schemas.blocks stays the import path
    DEFAULT_FLOAT_WIDTH as DEFAULT_FLOAT_WIDTH,
)
from schemas.section_figure import (
    FigureNode as FigureNode,
)
from schemas.section_figure import (
    FigurePlacement as FigurePlacement,
)
from schemas.section_figure import (
    FloatWidth as FloatWidth,
)
from schemas.text_blocks import CodeSampleBlock, SmallprintBlock
from schemas.video_block import (  # re-exported: schemas.blocks stays the import path
    VideoBlock as VideoBlock,
)
from schemas.video_block import VideoGalleryBlock, cap_video_galleries

# ── Bounds (AC-10) ───────────────────────────────────────────────────────────
#
# Every list in the tree is capped so no author save can fan a page's stored jsonb / rendered DOM /
# token budget out without limit (PQ-1 / PQ-3 — the same DoS posture as MAX_GALLERIES_PER_PAGE /
# MAX_ITEMS_PER_GALLERY). The numbers are generous for real prose but finite; they are tunable, but
# a cap exists by design.

# A page's outer block stack. A small-business page is a handful of blocks; 64 is far above any real
# composition while still bounding an abusive payload. Mirrors the gallery cap's intent
# (MAX_GALLERIES_PER_PAGE = 4) one altitude up — the page stack admits more entries than the gallery
# list because a Section/Image/Media/Code mix is the page's whole body, not one widget.
MAX_BLOCKS_PER_PAGE = 64

# Content nodes (h3 + p, interspersed) inside a single Section — the one 0..N list in the bounded
# composition (ADR-0024). The headline and image are single structural anchors (cardinality is
# structural, not a count-check), so the `content` list is the ONLY Section list that needs a cap. A
# long article is dozens of nodes; 500 bounds an abusive tree while never constraining real
# authoring. (Name is legacy — the cap now applies to the whole content list, not paragraphs alone;
# rename is a Pete follow-up.)
MAX_PARAGRAPHS_PER_SECTION = 500

# Shared author-text bounds. `alt` mirrors the gallery's 300-char rule (ADR-0021).
MAX_ALT_LEN = 300
MAX_MEDIA_ID_LEN = 64

# Composition-set bounds (BLOCKS-09 — Tags · TOC · FAQ · Citations). Same finite-but-generous DoS
# posture as the Section caps: a real FAQ is a handful of questions, a real reference list a few
# dozen sources; the ceilings bound an abusive jsonb payload without constraining authoring. A
# citation `cid` and answer-node list mirror the media-id and section-content ceilings one
# composition down.
MAX_QUESTIONS_PER_FAQ = 50
MAX_CITATIONS_PER_PAGE = 100
MAX_ANSWER_NODES = 100
MAX_CITATION_TITLE_LEN = 300

# ── Page level: the four PAGE blocks (the outer stack) ────────────────────────
#
# REUSE, don't rebuild (PP-8): Image/Media page-blocks do NOT re-model gallery/feed content. They
# REFERENCE an existing binding by its name (the slug already living in pages.galleries /
# pages.feeds), OR carry a single inline reference. EXACTLY ONE of the two forms is set —
# model-validated below (a binding that is both, or neither, is incoherent and 422s at the edge).


class SectionBlock(BaseModel):
    """The authored-prose block — a bounded composition (ADR-0024 + the 2026-06-25 amend.).

    Shape: a REQUIRED `headline` (h2, born-occupied, may be empty at save), an ordered
    `content` list of interspersed `h3`/`p` nodes (0..N — subheadings now use paragraph
    logic), and an OPTIONAL `image` (a floated FigureNode). The h2-forced-first and the
    closed `content` vocabulary ({h3, p} only) make the skip-proof heading hierarchy
    STRUCTURAL — the editor cannot emit a level-skip, a headless/multi-h2 section, or an
    h4+/h1. Madi AEO-signed 0..N h3 as subsections (ADR-0024 amendment).

    Validation altitude (OQ-3): a Section may be EMPTY or incomplete at save/draft —
    `headline.inlines` may be [], `content` may be []. The publish contract ("headline
    NON-EMPTY AND ≥1 non-empty paragraph") is enforced at the PUBLISH gate, not here — see
    `first_incomplete_section_index` (router status→published transition, AC-8).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["section"]
    headline: Headline = Field(
        default_factory=Headline,
        description=(
            "The required, born-occupied h2 headline — always present, may be empty at "
            "save. Exactly one, always first: structural, not validated (ADR-0024 C-1)."
        ),
    )
    content: list[SectionContentNode] = Field(
        default_factory=list,
        max_length=MAX_PARAGRAPHS_PER_SECTION,
        description=(
            "Ordered body content (0..N), closed to {h3, p, cta, ul, ol}. May be empty at save "
            "(OQ-3). The {h3, p} heading pair keeps the hierarchy skip-proof; cta, ul and ol "
            "are non-heading body nodes."
        ),
    )
    image: FigureNode | None = Field(
        default=None,
        description="The optional floated image (0 or 1) — a single named slot (ADR-0024 C-5 r4).",
    )
    eyebrow: SectionEyebrow = SECTION_EYEBROW_FIELD  # BACKLOG-0421, schemas/section_eyebrow.py
    anchor: SectionAnchor | None = SECTION_ANCHOR_FIELD
    keep_narrow: bool = Field(
        default=False,
        description=(
            "John, 2026-08-14. An image-bearing Section carries `.tlr-layout-wide` (app.scss) "
            "and is exempt from the page's own text-measure clamp, so it fills the whole "
            "opened column even when the page only opened wide for THIS section's photo. This "
            "flag opts a has-image Section back INTO the reading measure ($tlr-measure) at "
            "desktop widths, reusing the exact rule text-only Sections already get rather than "
            "introducing a new width value. No effect when `image` is unset (a text-only "
            "Section already narrows unconditionally) or when the page never opened wide."
        ),
    )


#: How a full-width inline Image block sits in its slot (BACKLOG-0201, John 2026-09-22).
#:
#: `cover` is the uniform 3:2 server-side crop BLOCKS-05 made the site-wide shape on
#: 2026-07-28, and it stays the DEFAULT so no existing site changes shape on upgrade.
#: `contain` ("whole image" in the editor) serves the uncropped rendition at the image's
#: own aspect, capped at 60vh — John's ruling: "let each image take its natural shape,
#: capped". It is a per-block choice, not a reversal: the uniformity `cover` buys is real
#: and some sites want it; a portrait that loses 61% of its height to it is also real.
ImageFit = Literal["cover", "contain"]


class ImageBlock(BaseModel):
    """A placed image gallery OR a single inline image (ADR-0023 Decision 2 + ⟐).

    REFERENCES the shipped gallery binding (`pages.galleries`) by name — it does not
    re-store gallery content. EXACTLY ONE of {`gallery_name`, `media_id`} is set
    (model-validated). `title?`/`caption?` are the optional visible lines a full-width
    Image carries that a Section float does not (ADR-0023 ⟐); `alt` is required when
    `media_id` is set (the inline-single content-alt rule).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["image"]
    gallery_name: str | None = Field(
        default=None,
        description="Slug of a binding in pages.galleries to render here (reuse, ADR-0021).",
        examples=["event-recap"],
    )
    media_id: str | None = Field(
        default=None,
        max_length=MAX_MEDIA_ID_LEN,
        description="Inline-single image: a media-library reference with no gallery config.",
    )
    alt: str | None = Field(
        default=None,
        max_length=MAX_ALT_LEN,
        description="Required (non-empty) when media_id is set; unused for a gallery ref.",
    )
    title: str | None = Field(
        default=None,
        max_length=120,
        description="Optional visible title above the image (ADR-0023 full-width Image field).",
    )
    caption: str | None = Field(
        default=None,
        max_length=500,
        description="Optional visible caption under the image (ADR-0023). Escaped DOM text.",
    )
    fit: ImageFit = Field(
        default="cover",
        description=(
            "BACKLOG-0201. How the inline single image sits in its slot: 'cover' = the "
            "uniform 3:2 server-side crop (the default, today's shape for every existing "
            "block — a stored block without this key reads as 'cover'); 'contain' = the "
            "whole image at its natural aspect, capped at 60vh (labelled 'whole image' in "
            "the editor). Unused for a gallery ref, which has its own layout."
        ),
    )

    @model_validator(mode="after")
    def _exactly_one_source(self) -> ImageBlock:
        # An Image block points at EXACTLY ONE source: a named gallery binding, or an
        # inline single media_id. Both-set is ambiguous (which renders?); neither-set
        # is an empty block. Either is incoherent — fail at the edge (PQ-5 honest).
        has_gallery = bool(self.gallery_name)
        has_media = bool(self.media_id)
        if has_gallery == has_media:
            raise ValueError(
                "image block must set exactly one of {gallery_name, media_id}"
            )
        # The inline single is a public image — its content alt is required, exactly
        # like a gallery item (ADR-0021). A gallery ref carries its own per-item alts,
        # so the block-level alt is unused there.
        if has_media and not (self.alt and self.alt.strip()):
            raise ValueError("alt is required (non-empty) when media_id is set")
        return self


class PanelPlacement(BaseModel):
    """The author-supplied words for a feed rendered inside a side panel (FEEDS-04).

    Three labels and nothing else, deliberately. `title` is the panel header — it is also
    the ONE required prop of the `side-panel` primitive, so this field is what satisfies
    that contract at render (ADR-0079 decision 5). `trigger_label` is the button the
    visitor actually clicks. `intro` is one optional line beneath the header.

    WHAT IS NOT HERE, AND WHY. The primitive accepts `wide`/`xwide`/`titleTransform`; none
    of them are exposed. A feed panel is a vertical list of records, the 440px default is
    the width that list wants, and a knob whose only use is to make it wrong is not a
    feature. If a real placement ever needs the width, it arrives as its own decision with
    the case attached — the same standard ADR-0079 sets for the primitive allow-list.

    Every value here is escaped DOM text at render, like every other author label in this
    module. Nothing in this model can express markup.
    """

    model_config = ConfigDict(extra="forbid")

    title: str = Field(
        ...,
        min_length=1,
        max_length=120,
        description="Panel header. Supplies the side-panel primitive's required `title` prop.",
        examples=["Book a call"],
    )
    trigger_label: str = Field(
        ...,
        min_length=1,
        max_length=80,
        description="The words on the button that opens the panel.",
        examples=["Book a call"],
    )
    intro: str | None = Field(
        default=None,
        max_length=280,
        description="Optional single line under the panel header.",
        examples=["15 minutes, by video. Choose whoever you'd rather talk to."],
    )


class MediaBlock(BaseModel):
    """A placed feed binding (ADR-0023 Decision 2; the inline-embed path retired, ADR-0035).

    REFERENCES the shipped feed binding (`pages.feeds`) by name — reuse, Plan 1. The old
    generic inline-embed (`embed_url`, a raw https iframe) is superseded: a single YouTube
    video is now the dedicated `VideoBlock` (11-char id + click-to-load facade), and no
    editor ever authored the arbitrary-iframe path, so it is gone rather than deprecated
    (ADR-0035). `MediaBlock` is feed-only again.

    PLACEMENT (FEEDS-04). A feed renders `inline` in the block stack, or in a `panel` — a
    trigger button plus a side-panel mount point, so a visitor can browse the records
    without leaving the page they were reading. The two placements share one source, one
    card vocabulary and one escaping path; only the container differs.

    The panel placement does NOT widen the primitive allow-list. `MOUNTABLE_PRIMITIVES`
    stays `["side-panel"]` (ADR-0079 decision 2, ALT-03 D1): the renderer emits authored-
    shaped markup that the existing mount contract already accepts, so core learns no new
    primitive — a block learns to generate a mount point. That is the whole difference
    between this being a two-day seam and being a second frozen public contract.

    It also makes panel content *more* trustworthy than what mounts carry today. An
    authored mount's children are raw page HTML, which nothing in this codebase sanitizes;
    block-generated children have no author-HTML escape hatch at all (see this module's
    SECURITY POSTURE) — every value escaped, every href through `safe_href`.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["media"]
    feed_name: str | None = Field(
        default=None,
        description="Name of a binding in pages.feeds to render here (reuse, Plan 1).",
        examples=["news"],
    )
    count: int | None = Field(
        default=None,
        ge=1,
        le=100,
        description=(
            "Per-placement recent-item window (1–100) for a feed block (FEEDS-02c). "
            "None → fall back to the feed binding's own default count."
        ),
    )
    placement: Literal["inline", "panel"] = Field(
        default="inline",
        description=(
            "Where the feed renders (FEEDS-04). `inline` = in the block stack, today's "
            "behaviour and the default, so every stored block validates unchanged. "
            "`panel` = a trigger button plus a side-panel mount point."
        ),
    )
    panel: PanelPlacement | None = Field(
        default=None,
        description="Panel labels. Required when placement='panel', forbidden otherwise.",
    )

    @model_validator(mode="after")
    def _requires_feed(self) -> MediaBlock:
        # A media block is a feed placement; without a feed_name it has no source. (The old
        # embed_url alternative is retired — ADR-0035. An unknown `embed_url` key now trips
        # extra="forbid" and 422s before this runs.)
        if not self.feed_name:
            raise ValueError("media block requires feed_name")
        return self

    @model_validator(mode="after")
    def _panel_labels_match_placement(self) -> MediaBlock:
        # Both directions are errors, and both are the same kind of error: a block whose
        # stored shape disagrees with what it claims to be. A panel with no labels has no
        # header and no button — it would render a mount nothing can open. Labels with no
        # panel are dead data that reads, to the next person editing this page, like a
        # panel that has stopped working. Refuse both at the edge rather than resolve
        # either silently (PQ-5).
        if self.placement == "panel" and self.panel is None:
            raise ValueError("media block with placement='panel' requires panel labels")
        if self.placement == "inline" and self.panel is not None:
            raise ValueError("media block with placement='inline' must not set panel")
        return self


class PanelBlock(BaseModel):
    """A placeable TRIGGER that opens an already-configured feed in a side panel (BACKLOG-0078).

    WHAT THIS IS NOT: a second panel mechanism. `MOUNTABLE_PRIMITIVES` stays `["side-panel"]`
    and this block emits the same authored-shaped mount `MediaBlock(placement="panel")` already
    emits (ADR-0079 decision 2, ALT-03 D1). Core learns no new primitive; a second block learns
    to generate the same mount point.

    WHY IT EXISTS. The panel CONFIGURATION lived only on `MediaBlock`, so a panel trigger could
    only be placed where a feed block could be placed — the mechanism was general and the right
    to use it was not. Bloom's "Book a call" button had to BE the feed block, wherever the button
    was wanted (John, 2026-08-12: "we need to make this configurable not hardcoded in here").
    This block separates the two: `MediaBlock(placement="panel")` is *a feed that renders as a
    panel*; this is *a trigger, placed anywhere, that opens one*.

    THE FEED IS REFERENCED, NEVER REDEFINED. `feed_name` names a binding in `pages.feeds` — the
    same reuse rule `MediaBlock` follows (Plan 1). John's phrasing was exact: the panel "takes a
    previously configured feed". Nothing here can define a source, so this block adds no new way
    to reach data and no new trust boundary.

    Both labels and the source are REQUIRED — there is no half-configured state. A trigger with
    no feed opens an empty panel; a panel with no labels renders a mount nothing can open. Both
    are the same defect `MediaBlock._panel_labels_match_placement` refuses, and they are refused
    here by making the fields required rather than by a validator, because this block has no
    `inline` mode in which they would be wrong.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["panel"]
    # ── The CTA CONTEXT FRAME (ADR-0085) ──────────────────────────────────────────────
    # Rendered ON THE PAGE, beside the trigger. Additional to `panel.title` / `panel.intro`,
    # which describe the DRAWER — and the nesting is the whole rule an author has to learn:
    #
    #     top level   what you see before you click   (why would I click this?)
    #     panel.*     what you see after you click    (what am I looking at?)
    #
    # Without this a CTA Stay was a bare button with no copy around it, while the signup block
    # — the same job — had a heading and a line above its own button. Same names on both now
    # (John, 2026-08-12: "they should both have configurable context around the CTA click").
    #
    # All three OPTIONAL here, unlike the signup's required title: a trigger placed under an
    # author's own Section heading needs no second heading, and forcing one would put words on
    # the page that nobody asked for.
    title: str | None = Field(
        None,
        max_length=MAX_SIGNUP_HEADING_LEN,
        description="Page-side heading beside the trigger. Escaped DOM text, never markup.",
        examples=["Talk to someone this week"],
    )
    description: str | None = Field(
        None,
        max_length=MAX_SIGNUP_BODY_LEN,
        description="Page-side line of copy under the title. Escaped DOM text.",
        examples=["Fifteen minutes, by video, no charge."],
    )
    image: CtaContextImage | None = Field(
        None,
        description="Optional small image floated left or right of the frame (ADR-0085).",
    )
    feed_name: str = Field(
        ...,
        min_length=1,
        description="Name of a binding in pages.feeds to open in the panel (reuse, Plan 1).",
        examples=["book-a-call"],
    )
    count: int | None = Field(
        default=None,
        ge=1,
        le=100,
        description=(
            "Per-placement recent-item window (1–100). None → the feed binding's own default, "
            "the same fallback a media block uses."
        ),
    )
    panel: PanelPlacement = Field(
        ...,
        description="Panel header, trigger label and optional intro. Never optional here.",
    )


class CodeBlock(BaseModel):
    """Raw HTML/JS/SCSS scoped to the block — the page's Code mode, per block (ADR-0005).

    The ONLY block whose body is author-written markup: every other block in this
    module renders as escaped DOM text (§7). It is the per-block continuation of the
    page's Code mode and carries exactly the same trust posture as the page buffers —
    which means it carries the same GATE.

    SECURITY (SEC-01): this block is role-gated by `core/content_privilege.py`, per
    field, identically to the page's html/js/scss buffers:

      - the block's PRESENCE in `blocks[]` → editor-tier (an `author` gets Blocks
        mode with NO CodeBlock);
      - `html` / `scss` → editor-tier;
      - `js` → AGENCY only (it is handed the page's CSP nonce at render).

    That is not belt-and-braces, it is the same door: gating the page's `html` buffer
    while leaving this block open would relocate the hole rather than close it. The
    `js` split matters too — an editor able to ship JS through a CodeBlock while being
    refused the `js` buffer would make the agency tier decorative.

    NOTE for anyone editing this class: the gate reads its discriminator out of
    `model_fields["type"]` and asserts its field names against this model in
    `tests/test_pages_content_privilege.py`. Renaming a field here fails that test
    rather than silently unhooking the gate. Adding a field here is adding a raw-code
    surface — register its tier in `core/content_privilege._FIELD_TIERS`.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["code"]
    html: str = Field(
        default="",
        description="Raw HTML, block-scoped (ADR-0005). Editor-tier or above (SEC-01).",
    )
    js: str = Field(
        default="",
        description=(
            "Raw JS, IIFE-wrapped at render. AGENCY ONLY (SEC-01) — nonce-blessed at render."
        ),
    )
    scss: str = Field(
        default="",
        description="Raw SCSS, scope-prefixed at render. Editor-tier or above (SEC-01).",
    )


# ── The composition blocks (BLOCKS-09 — author composition set) ───────────────
#
# Four author-selectable blocks that complete the composition set (Tags · TOC · FAQ ·
# Citations). Two carry NO author content of their own — they are *markers* that reflect
# page state at render, so they can never drift out of sync:
#   - TagsBlock reflects the page's assigned tags (page_tags); the chip count + hub links
#     are derived at render, nothing stored to keep in sync.
#   - TableOfContentsBlock is derived from the page's own Section headings at render.
# Two carry bounded author content (FAQ questions, Citation sources) held in the same
# opaque pages.blocks jsonb, revalidated at the edge on every read/write.
#
# SECURITY POSTURE (same as the rest of this module, ADR-0023 §7): there is NO HTML in the
# author model — every field renders as ESCAPED DOM text; every public href (Citation.url)
# goes through the ONE edge allow-list (core.href.safe_href, DRY); extra="forbid" + the
# `type` discriminators 422 an unknown field/type before the DB.


class TagsBlock(BaseModel):
    """A secondary-navigation row of the page's own tag chips (BLOCKS-09).

    MARKER-ONLY — it stores no tag list. It reflects the page's assigned tags (the
    page_tags join) at render: one chip per assigned tag, each showing the tag name and a
    tagged-page count (PUBLISHED pages only — the honest number a visitor can actually
    reach through the hub, PQ-5), linking to the tag hub `/tag/{slug}`. Storing its own
    slug list would let the block drift from the page's real assignment and force
    two-place removal; the marker shape is airtight (nothing to keep in sync). Editor
    removal unassigns the tag from the PAGE (drops it from `tag_slugs`), so the block and
    the header tag list remain one truth. `label` is the optional lead-in word.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["tags"]
    label: str | None = Field(
        default=None,
        max_length=60,
        description="Optional lead-in label for the chip row (e.g. 'Tagged'). Escaped DOM text.",
        examples=["Tagged"],
    )


class TableOfContentsBlock(BaseModel):
    """An in-page table of contents, DERIVED from the page's Section headings (BLOCKS-09).

    Stores NO entries: at render the page's Section `h2`/`h3` headings are collected in
    order and linked by in-page anchor. Deriving (never authoring) the entries means the
    TOC can never fall out of sync with the headings it points at. Rendered collapsed-by-
    default but fully in the server DOM (legible to search — PQ-1). `title` is the optional
    disclosure label ("On this page").
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["toc"]
    title: str | None = Field(
        default=None,
        max_length=80,
        description="Optional disclosure label (e.g. 'On this page'). Escaped DOM text.",
        examples=["On this page"],
    )


class Question(BaseModel):
    """One FAQ entry — a text-only prompt and a rich answer (BLOCKS-09 sub-primitive).

    NOT a page block (never in the PageBlock union) — it composes inside a `FaqBlock`.
    `prompt` reuses `PlainInline` (a question is a label, like a heading — no bold inside
    the question itself, airtight the same way headings are). `answer` reuses `Paragraph`,
    so an answer is real body prose (bold + link today; inline citations attach for free
    when BLOCKS-10 lands — nothing to re-model). Empty prompt/answer are legal at save.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["question"] = "question"
    prompt: list[PlainInline] = Field(
        default_factory=list,
        max_length=MAX_INLINES_PER_NODE,
        description="Ordered text-only runs of the question. Empty list is a legal empty prompt.",
    )
    answer: list[Paragraph] = Field(
        default_factory=list,
        max_length=MAX_ANSWER_NODES,
        description="The answer body — ordered paragraphs (rich Inline: marks + href).",
    )


class Citation(BaseModel):
    """One external source in a CitationsBlock (BLOCKS-09 sub-primitive).

    NOT a page block — it composes inside a `CitationsBlock`. `cid` is a stable, opaque,
    page-unique handle (client-minted, slug-shaped) that inline references will point at
    (BLOCKS-10); it is minted from day one so the fast-follow needs no migration. `url` is
    a public link and goes through the SAME edge allow-list as every other href
    (core.href.safe_href, DRY). `title`/`note` render as escaped DOM text. The displayed
    number is DERIVED from list order at render (never stored), so reordering renumbers
    with no edit.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["citation"] = "citation"
    cid: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CITE_ID_LEN,
        pattern=SLUG_REGEX,
        description=(
            "Stable, page-unique, slug-shaped id an inline reference points at (BLOCKS-10)."
        ),
        examples=["smith-2024"],
    )
    title: str = Field(
        default="",
        max_length=MAX_CITATION_TITLE_LEN,
        description=(
            "The source's visible title/citation text. Escaped DOM text. May be empty at "
            "save (a just-added row an author hasn't filled — the Section-paragraph "
            "posture); an empty-title citation is dropped at RENDER (honest empty, PQ-5)."
        ),
        examples=["Smith, J. (2024). Small-business web patterns."],
    )
    url: str | None = Field(
        default=None,
        max_length=MAX_HREF_LEN,
        description="Optional public link to the source. https:// or site-relative (core.href).",
        examples=["https://example.com/paper"],
    )
    note: str | None = Field(
        default=None,
        max_length=500,
        description="Optional annotation shown with the entry. Escaped DOM text.",
    )

    @field_validator("url")
    @classmethod
    def _url(cls, v: str | None) -> str | None:
        return safe_href(v)


class FaqBlock(BaseModel):
    """A collapsed-by-default list of question/answer entries (BLOCKS-09).

    A bounded list of `Question` sub-primitives. Rendered as a disclosure (closed by
    default) whose content is fully in the server DOM (PQ-1), and emits schema.org
    `FAQPage` structured data (Madi). `title` is the optional disclosure label.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["faq"]
    title: str | None = Field(
        default=None,
        max_length=80,
        description="Optional disclosure label (e.g. 'Frequently asked'). Escaped DOM text.",
        examples=["Frequently asked"],
    )
    questions: list[Question] = Field(
        default_factory=list,
        max_length=MAX_QUESTIONS_PER_FAQ,
        description="Ordered FAQ entries (0..N). Empty list is a legal empty block at save.",
    )


class CitationsBlock(BaseModel):
    """A collapsed-by-default, auto-numbered list of external sources (BLOCKS-09).

    A bounded list of `Citation` sub-primitives, rendered as a numbered `<ol>` inside a
    disclosure (closed by default, fully in the server DOM — PQ-1). Numbers are DERIVED
    from list order at render. `cid`s are UNIQUE within the block (validated below) so an
    inline reference (BLOCKS-10) resolves to exactly one source. Standalone in this story;
    inline `[n]` cross-references are the fast-follow. `title` is the optional label.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["citations"]
    title: str | None = Field(
        default=None,
        max_length=80,
        description="Optional disclosure label (e.g. 'Sources'). Escaped DOM text.",
        examples=["Sources"],
    )
    citations: list[Citation] = Field(
        default_factory=list,
        max_length=MAX_CITATIONS_PER_PAGE,
        description="Ordered sources (0..N). Empty list is a legal empty block at save.",
    )

    @model_validator(mode="after")
    def _unique_cids(self) -> CitationsBlock:
        # An inline reference (BLOCKS-10) resolves a cid to ONE source; duplicate cids
        # would make the target ambiguous. Fail at the edge (PQ-5 honest) rather than let
        # a later reference silently pick one.
        cids = [c.cid for c in self.citations]
        if len(cids) != len(set(cids)):
            raise ValueError("citation cids must be unique within a citations block")
        return self


# The page-block discriminated union (routes on `type`; an unknown type 422s).
PageBlock = Annotated[
    SectionBlock
    | ImageBlock
    | MediaBlock
    | PanelBlock
    | VideoBlock
    | VideoGalleryBlock
    | CodeBlock
    | CodeSampleBlock
    | TagsBlock
    | TableOfContentsBlock
    | FaqBlock
    | CitationsBlock
    | BlockquoteBlock
    | SmallprintBlock
    | SignupBlock
    | TableBlock
    | CalloutBlock | FactsBlock,  # FactsBlock: BACKLOG-0506, schemas/facts_block.py
    Field(discriminator="type"),
]
# A page's writable stack: the union, plus the caps that count ACROSS blocks (BACKLOG-0393).
PageBlockStack = Annotated[list[PageBlock], AfterValidator(cap_video_galleries)]


# ── The page exclusivity discriminator ────────────────────────────────────────
#
# A page is EITHER the single `html` buffer (Code mode) OR an ordered blocks[] (Blocks mode) — never
# both authoritative at once (ADR-0023 Decision 4). The router enforces the coherence (AC-7); this
# Literal is the shape.
ContentMode = Literal["code", "blocks"]


# ── Publish-gate contract (AC-8 / OQ-3) ───────────────────────────────────────


def _section_is_complete(section: SectionBlock) -> bool:
    """A Section satisfies the publish contract iff EITHER it carries a complete CTA
    (which stands alone), OR its headline carries text AND it has ≥1 non-empty paragraph
    or list item.

    CTA short-circuit (John, 2026-07-04): a complete CTA — label AND a safe destination —
    makes the section publishable ON ITS OWN, with NO headline and NO prose required. A
    hero/CTA section IS the button; requiring surrounding elements is the wrong gate. This
    supersedes the earlier "≥1 paragraph OR complete CTA (headline still required)" reading
    — whenever a complete CTA is present, the headline is optional.

    Prose contract (only when there is no complete CTA — ADR-0024 + Madi refinement #1,
    AC-12): both required —
      - the forced `h2` headline is NON-EMPTY — at least one inline run with non-blank
        text. Forced-PRESENT ≠ non-empty: the born-occupied headline may be an empty
        prompt at draft, but AEO needs the topic-anchor to actually carry text, so the
        gate checks text, not mere presence.
      - ≥1 paragraph OR list item carries non-blank text — an all-whitespace one renders
        empty and does not count. This is the body the section is "about".

    Gated at publish, not save (OQ-3). The named-field shape means cardinality/ordering
    are already guaranteed by the schema; this predicate only checks NON-EMPTINESS.
    """
    # A complete CTA (label AND destination) stands alone — no headline, no prose needed.
    has_complete_cta = any(
        isinstance(n, CallToAction) and bool(n.label.strip()) and bool(n.href)
        for n in section.content
    )
    if has_complete_cta:
        return True
    # Otherwise the prose contract: ≥1 non-empty paragraph or list item. The headline is OPTIONAL as
    # of 0.9.50-hotfix.1 (John, 2026-09-08; ADR-0092): a long-form page is prose interrupted by
    # page-level blocks — an image, a pull quote, a gallery — and the prose that CONTINUES after one
    # of them is a section with a body and no new heading. The renderer already treats it correctly
    # (heading-registry.ts stamps no anchor and lists no TOC entry for an empty headline); the gate
    # was the only thing refusing it, and it refused 49 of 51 real blog posts on the first migration
    # dry-run (BLOG-MIG C-1). "Says nothing" is still refused: a section with neither body nor
    # complete CTA. A SUBHEADING with text counts as body (hotfix.2, same ruling): the migration's
    # second shape is "h3 highlight title, then a pull quote" — the section holds an h3 and nothing
    # else because the quote is a page-level block. An h3 renders; it is not nothing. What stays
    # refused is a headline (or nothing) with no content node under it at all. A paragraph's inlines
    # are `Inline | CiteInline`, and CiteInline carries NO `text` (it is a bare cite_id — the `[n]`
    # marker is derived at render, BLOCKS-10). The isinstance guard is load-bearing, not decoration:
    # without it a paragraph holding a citation raises AttributeError inside the publish gate. It is
    # also the right semantics — a citation marker is not prose, so a paragraph carrying only a
    # marker does not satisfy "carries non-blank text".
    #
    # A LIST ITEM counts as body too (John, 2026-08-01; numbered `ol` too, 0340). A section
    # whose body is a list — "What's included:" followed by five bullets — is publishable
    # section; requiring a paragraph beside it would be a gate about SHAPE rather than about
    # whether the section says anything. The same non-blank-text rule applies per item.
    def _has_text(inlines: list[RichInline]) -> bool:
        return any(isinstance(inl, Inline) and inl.text.strip() for inl in inlines)

    has_body = any(
        (isinstance(n, Paragraph) and _has_text(n.inlines))
        or (isinstance(n, AnyList) and any(_has_text(item.inlines) for item in n.items))
        or (isinstance(n, Subheading) and any(inl.text.strip() for inl in n.inlines))
        for n in section.content
    )
    return has_body


def first_incomplete_section_index(blocks: list[PageBlock]) -> int | None:
    """Index of the first Section block that fails the publish contract, or None.

    The router calls this on the `status` → `published` transition (AC-8). A non-None
    result is the offending block index the 422 NAMES, so the operator (and the
    BLOCKS-03 editor's standing incompleteness message) can point at the exact block.
    Non-Section blocks are never a violation here.
    """
    for idx, block in enumerate(blocks):
        if isinstance(block, SectionBlock) and not _section_is_complete(block):
            return idx
    return None
