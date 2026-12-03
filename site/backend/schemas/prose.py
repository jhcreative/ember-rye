"""The prose vocabulary of the block model — inline runs and Section content nodes.

Split out of `schemas/blocks.py` on its seam (BACKLOG-0340, 2026-10-04): the inline level
(text runs, citation atoms) and the Section text-node level (h2/h3/p, CTA, the two lists). The
page blocks in `schemas/blocks.py` and the content-composition blocks in
`schemas/content_blocks.py` (table, callout) both compose these, so they live below both and
neither imports the other. `schemas.blocks` re-exports every name here, so an import from it
keeps working. The SECURITY POSTURE in `schemas/blocks.py`'s docstring governs this module too.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Discriminator, Field, Tag, field_validator

from core.href import safe_href, safe_inline_href
from core.pages import SLUG_REGEX

# ── Bounds for prose (moved from schemas/blocks.py with the nodes they cap; AC-10) ──

# Inline runs inside a single text node. A line split into many bold/link runs is
# still a handful; 200 is generous headroom over any real line.
MAX_INLINES_PER_NODE = 200

# Items (`<li>`) inside a single Section list. A real bulleted list is a handful of
# points; 200 bounds an abusive tree while never constraining authoring — the same
# finite-but-generous posture as every other list in this module.
MAX_LIST_ITEMS = 200

MAX_HREF_LEN = 2048

# A CTA button's visible label — a short call to action ("Book a consultation"), not
# prose. 80 is generous for a button while bounding an abusive payload (the finite-cap
# posture of every author-text field here).
MAX_CTA_LABEL_LEN = 80

MAX_CITE_ID_LEN = 64

# ── Inline level: two run kinds, by altitude (ADR-0022 airtight-by-construction) ─
#
# An inline is the smallest unit — a contiguous run of text. There are TWO run
# kinds, and which one a node uses is the ENTIRE enforcement of "where inline
# formatting is allowed" (BLOCKS-08, AC-5):
#
#   - `PlainInline` — TEXT ONLY. The vocabulary of a HEADING run (h2/h3). It has no
#     `marks` field and no `href` field, and `extra="forbid"`, so a heading run
#     literally CANNOT express bold or a link by ANY path (bubble, keyboard, paste,
#     or a hand-edited payload): a `{text, marks:[…]}` or `{text, href:…}` sent at a
#     heading slot 422s as an unknown field BEFORE the DB. Airtight by construction —
#     not a runtime check that could be forgotten (the C-pivot principle, ADR-0024).
#   - `Inline` — TEXT + marks + href. The vocabulary of a PARAGRAPH run (p) only.
#
# Default-deny applied to markup: a run is text-only UNLESS its node is a paragraph,
# which is the ONE node that opts into the rich vocabulary (see `Paragraph` below).
#
# The mark vocabulary is EXACTLY {`strong`, `em`} — Bold and Italic. Link is NOT a mark;
# it is the `href` field, because a link wraps a run as <a> and can co-occur with either
# mark. `marks` is a list (not a bool) precisely so the vocabulary could grow without a
# shape change — which is what `em` did (John, 2026-08-01): a run may carry both marks,
# and the set stays closed, so an out-of-vocabulary mark still 422s at the edge (ADR-0022).
#
# `em` is semantic EMPHASIS, rendered <em>, not a styled span — the same posture as
# <strong>. It is admitted on a PARAGRAPH run only (the rich `Inline`); a heading run is
# `PlainInline` and has no `marks` field at all, so italic is as structurally impossible
# in an h2/h3 as bold is.
InlineMark = Literal["strong", "em"]


class PlainInline(BaseModel):
    """A HEADING run (h2/h3) — text only, no marks, no href (BLOCKS-08 AC-5).

    A heading is a navigational label, not a place for bold runs or citation links.
    This type carries `text` and NOTHING else; with `extra="forbid"`, a heading run
    that arrives with a `marks` or `href` key 422s at the edge as an unknown field —
    the constraint is structural (the type cannot represent a mark/href), so no path
    (bubble, keyboard, paste, hand-edited JSON) can slip one through.
    """

    model_config = ConfigDict(extra="forbid")

    text: str = Field(
        ...,
        min_length=1,
        description="The heading run's text. Rendered as ESCAPED DOM text — never markup.",
        examples=["Our Sarasota studio"],
    )


class TextRun(BaseModel):
    # The body every TEXT run shares: a paragraph's (`Inline`) and a table cell's
    # (`content_blocks.CellInline`, BACKLOG-0376). Each subclass declares its own `marks`,
    # because each context owns a CLOSED vocabulary (ADR-0022) and a list field cannot be
    # narrowed or widened by an override. A comment, not a docstring: this base is never a
    # schema of its own, and a docstring here would read as one.
    model_config = ConfigDict(extra="forbid")

    # `type` discriminates a text run from a CiteInline atom (BLOCKS-10). DEFAULTED to
    # "text" so every historical paragraph run — stored as {text, marks?, href?} with no
    # `type` — still validates unchanged (no data migration).
    type: Literal["text"] = "text"
    text: str = Field(
        ...,
        min_length=1,
        description="The run's text. Rendered as ESCAPED DOM text — never markup.",
        examples=["small-business web design"],
    )
    href: str | None = Field(
        default=None,
        max_length=MAX_HREF_LEN,
        description=(
            "Link target wrapping this run as <a>. https:// or site-relative ('/…'|'#…'), "
            "the SAME edge rule as a gallery item's href (core.href), plus ONE plain "
            "mailto: address (BACKLOG-0427, core.href.safe_inline_href: no ?headers, no "
            "second recipient, no %-escapes) — a prose run is the one place a mail link goes."
        ),
        examples=["/services/web", "mailto:hello@example.com"],
    )

    @field_validator("href")
    @classmethod
    def _href(cls, v: str | None) -> str | None:
        # BACKLOG-0427: the inline rule, not safe_href — a sentence may link an email address;
        # a CTA, redirect or source (safe_href, below and elsewhere) still may not.
        return safe_inline_href(v)

    # `check_fields=False`: `marks` is declared by each subclass, not here.
    @field_validator("marks", check_fields=False)
    @classmethod
    def _dedupe_marks(cls, v: list[str]) -> list[str]:
        # The Literal already bounds the set, so an out-of-vocabulary mark 422s
        # before reaching here. Silently de-dupe so ["strong","strong"] is harmless
        # (a doubled toggle), preserving order.
        return list(dict.fromkeys(v))


class Inline(TextRun):
    marks: list[InlineMark] = Field(
        default_factory=list,
        description="Inline marks on this run. The vocabulary is exactly {'strong','em'}.",
        examples=[["strong"], ["em"], ["strong", "em"]],
    )


class CiteInline(BaseModel):
    """An inline CITATION REFERENCE atom inside a paragraph (BLOCKS-10) — the superscript
    `[n]` marker that links down to a source in the Citations block.

    Airtight by construction: it carries a `cite_id` and NOTHING else — no `text`, no
    `marks`, no `href`. The displayed number is DERIVED at render from the citation's order
    in the Citations block (never stored here), so reordering the sources renumbers every
    marker with no edit, and a reference cannot carry authored content or a second link. It
    lives ONLY in a paragraph's rich-inline list (headings stay text-only PlainInline, so a
    heading structurally cannot cite). A `cite_id` pointing at no citation is a render-time
    dangling reference (the marker is dropped), not a schema error.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["cite"]
    cite_id: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CITE_ID_LEN,
        pattern=SLUG_REGEX,
        description="The `cid` of the Citation this marker references (BLOCKS-09/-10).",
        examples=["smith-2024"],
    )


# A paragraph's inline run: a text run OR a citation-reference atom (BLOCKS-10). A CALLABLE
# discriminator routes on `type`, defaulting an ABSENT tag to "text" — that is what lets every
# historical run (stored as {text, marks?, href?}, no `type`) validate with NO migration; a
# plain `Field(discriminator=...)` would reject the tag-less legacy run. Headings never use
# this union (they stay PlainInline, so a heading structurally cannot cite).
def _rich_inline_tag(v: Any) -> str:
    tag = v.get("type", "text") if isinstance(v, dict) else getattr(v, "type", "text")
    # A non-str `type` is malformed input, not a legacy run; fall back to the same
    # default the tag-less legacy shape gets rather than handing pydantic a non-str
    # discriminator (which surfaces as an opaque union-resolution error).
    return tag if isinstance(tag, str) else "text"


RichInline = Annotated[
    Annotated[Inline, Tag("text")] | Annotated[CiteInline, Tag("cite")],
    Discriminator(_rich_inline_tag),
]


# ── Section text-node level: three type-locked prose classes ──────────────────
#
# Under the C-pivot (ADR-0024 + the 2026-06-25 amendment) the `headline` (h2) lives in
# its OWN named slot, while `h3`/`p` are a heterogeneous `type`-discriminated `content`
# list (`SectionContentNode = Subheading | Paragraph`). Each prose kind is still its own
# type-locked class (not one `TextNode` carrying `Literal["h2","h3","p"]`): the headline
# slot's type is `Headline` (`type=Literal["h2"]`), so putting an `h3` in it 422s at the
# edge, and the `content` list is closed to {h3, p} so an h2/h4+ in the body is
# unrepresentable. The role is carried by BOTH the field/slot AND the locked `type` (a
# self-describing wire shape the frontend renders uniformly — Jony C-5; John 2026-06-23).


class _HeadingNode(BaseModel):
    """Base for the two HEADING nodes (h2/h3): ordered TEXT-ONLY runs, nothing else.

    The run kind is `PlainInline` (no `marks` field, no `href` field) — so a heading
    CANNOT represent inline formatting by any path. This text-only base IS the AC-5
    enforcement for headings (the rich `Paragraph` is the sole exception, below). A
    dedicated heading run type, not a runtime check, keeps the constraint airtight-by-
    construction (ADR-0022) and clean in the generated TS (Headline/Subheading inlines
    are `PlainInline[]`, Paragraph inlines are `Inline[]` — no generic-name leakage).

    An EMPTY `inlines` list is legal at save/draft — the headline opens born-occupied
    but empty (the "Headline" prompt state, ADR-0024 C-1); an empty subheading dissolves
    in the editor (C-5 rule 5) but is not itself a schema error. The publish gate, not the
    schema, enforces non-emptiness (AC-12).
    """

    model_config = ConfigDict(extra="forbid")

    inlines: list[PlainInline] = Field(
        default_factory=list,
        max_length=MAX_INLINES_PER_NODE,
        description="Ordered text-only runs of a heading node. Empty list is a legal empty node.",
    )


class Headline(_HeadingNode):
    """The Section's REQUIRED `h2` headline — exactly one, always first, never removable.

    Born-occupied (ADR-0024 C-1): a Section is created WITH a headline (possibly empty).
    `type` is locked to `h2`, so this slot can never hold an h3/p. Emptying it does NOT
    dissolve the node (unlike the optional slots) — it returns to the prompt state and
    feeds the publish gate (C-5 rule 5, AC-12).
    """

    type: Literal["h2"] = "h2"


class Subheading(_HeadingNode):
    """A Section `h3` subheading — a CONTENT NODE (ADR-0024 amendment 2026-06-25).

    No longer a single fixed slot: h3 is now 0..N, interspersed with paragraphs in the
    ordered `content` list (subheadings use paragraph logic — insert at position, move,
    remove). The skip-proof hierarchy is preserved structurally: `content` admits ONLY
    `h3` and `p` (no h4+, no h1, no second h2), under the forced section `h2`. Madi's AEO
    re-validation signed 0..N h3 as subsections (skip-proof intact).
    """

    type: Literal["h3"] = "h3"


class Paragraph(BaseModel):
    """A Section body `p` — a content node, interspersed with subheadings (ADR-0024 amend.).

    The ONLY node whose runs carry the rich `Inline` (marks + href). This is the whole of
    "inline formatting is allowed only in <p>" (BLOCKS-08 AC-5) — headings use the text-only
    `_HeadingNode`/`PlainInline`, so a Bold/Link run is representable on a paragraph and on
    nothing else. It does NOT inherit `_HeadingNode` precisely because its run kind differs:
    a separate class keeps each node's run vocabulary a fixed type (no field-type override,
    so mypy-clean and unambiguous in the generated TS). The off-site `target`/`rel` decision
    is a RENDER concern (Nathan, section-render), not a schema field: the href shape alone
    drives it, so the wire stays `{text, marks?, href?}`.

    Empty-node semantics match `_HeadingNode`: an empty `inlines` list is legal at save/draft
    (an empty paragraph dissolves in the editor, C-5 rule 5); the publish gate enforces
    non-emptiness (AC-12), not the schema.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["p"] = "p"

    inlines: list[RichInline] = Field(
        default_factory=list,
        max_length=MAX_INLINES_PER_NODE,
        description=(
            "Ordered inline runs composing this paragraph — text runs (marks + href) and/or "
            "citation-reference atoms (BLOCKS-10). A heading never uses this union."
        ),
    )


class CallToAction(BaseModel):
    """A Section CTA — a single centred, brand-primary submit-style button (a content node).

    A content node interspersed with subheadings/paragraphs in the ordered `content` list
    (ADR-0024). It carries a `label` (the button's visible text — ESCAPED DOM text, never
    markup, like every author-text field here) and an optional `href` destination that
    goes through the SAME edge allow-list as an inline link (`core.href.safe_href` —
    https:// or site-relative only; javascript:/data:/protocol-relative rejected before
    the DB). Rendered as a centred button in the brand primary colour with WCAG-safe text.

    Empty `label`/`href` are legal at save (a just-added CTA the author hasn't filled — the
    Section-paragraph posture); a CTA missing EITHER is dropped at render (honest empty,
    PQ-5) and does not satisfy the publish gate.

    SECURITY POSTURE (ADR-0023 §7 — the re-review trigger): this is a NEW node that admits
    an `href`. It reuses `safe_href` (ONE source of truth, DRY) and the `label` renders as
    escaped DOM text, so the airtight posture holds — no markup path, and no unvalidated
    href can reach a public page. Signed dimension: Orly.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["cta"]
    label: str = Field(
        default="",
        max_length=MAX_CTA_LABEL_LEN,
        description=(
            "The button's visible text. Escaped DOM text — never markup. May be empty at save."
        ),
        examples=["Book a consultation"],
    )
    href: str | None = Field(
        default=None,
        max_length=MAX_HREF_LEN,
        description=(
            "The button's destination. https:// or site-relative ('/…'|'#…') only — the "
            "SAME edge allow-list as an inline link (core.href, reuse)."
        ),
        examples=["/contact"],
    )

    @field_validator("href")
    @classmethod
    def _href(cls, v: str | None) -> str | None:
        return safe_href(v)


class ListItem(BaseModel):
    """One `<li>` of a Section list — a paragraph's twin, at list altitude (John, 2026-08-01).

    Its runs are the SAME rich `RichInline` union a `Paragraph` carries (text runs with
    marks + href, and citation atoms), because a bullet is body prose: an author who can
    bold, italicise, link and cite in a paragraph expects to do it in a list item too, and
    a second, poorer run vocabulary here would be a rule with no reason behind it.

    `type` is locked to `li` and lives ONLY inside a `ListNode.items` — the item is not a
    Section content node, so a bare `li` in the body list 422s at the edge. Empty-item
    semantics match a paragraph's: an empty item is legal at save/draft (it dissolves in
    the editor on blur) and simply renders nothing.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["li"] = "li"

    inlines: list[RichInline] = Field(
        default_factory=list,
        max_length=MAX_INLINES_PER_NODE,
        description=(
            "Ordered inline runs composing this list item — text runs (marks + href) "
            "and/or citation-reference atoms. The same vocabulary as a paragraph."
        ),
    )


class ListNode(BaseModel):
    """A Section BULLETED LIST — a `<ul>` of `<li>` (John, 2026-08-01).

    A content node interspersed with subheadings/paragraphs/CTAs in the ordered `content`
    list. `type` is locked to `ul`. The numbered list is its own node, `OrderedListNode`
    (`ol`, BACKLOG-0340), not a boolean on this one: a numbered list carries a claim a
    bulleted one does not (sequence, or rank), and keeping it a separate `type` keeps the
    union exhaustive and the renderer's tag a fixed literal per node type.

    The list owns its items STRUCTURALLY: an `<li>` cannot exist outside a `<ul>` (it is not
    in the `SectionContentNode` union), and a `<ul>` cannot contain anything but `<li>` — so
    the emitted markup is valid list markup by construction, not by a render-time check.

    Empty `items` is legal at save (a just-added list the author hasn't filled — the
    Section-paragraph posture); an all-empty list renders NOTHING (honest empty, PQ-5) and
    does not satisfy the publish gate.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["ul"]
    items: list[ListItem] = Field(
        default_factory=list,
        max_length=MAX_LIST_ITEMS,
        description="Ordered `<li>` items. May be empty at save; an empty list renders nothing.",
    )


class OrderedListNode(BaseModel):
    """A Section NUMBERED LIST — an `<ol>` of `<li>` (BACKLOG-0340, 2026-10-04).

    The twin of `ListNode`, as that class's docstring anticipated: the SAME `ListItem` (so a
    numbered step is bold/italic/linked/cited exactly like a bullet), the SAME
    `MAX_LIST_ITEMS` cap, the same structural ownership of its items. Only the literal
    `type` differs, and with it the claim: the order of the items is part of what they say
    ("How to use your test results": three steps, in order). There is no `start` and no
    style field — a list that counts from 1 is the only shape authors have asked for.

    Empty `items` is legal at save; an all-empty list renders NOTHING (PQ-5) and does not
    satisfy the publish gate — the `ul` posture, one for one.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["ol"]
    items: list[ListItem] = Field(
        default_factory=list,
        max_length=MAX_LIST_ITEMS,
        description="Ordered `<li>` items, numbered from 1 at render. May be empty at save.",
    )


# Either list — the shape a callout's body and the publish gate ask about (BACKLOG-0340).
AnyList = ListNode | OrderedListNode

# The Section content node: an ordered, interspersed list of `h3`/`p`/`cta`/`ul`/`ol`
# (ADR-0024 amendment; `ol` BACKLOG-0340). A closed discriminated union on `type` — the editor
# cannot emit anything outside {h3, p, cta, ul, ol} (no h4+, no h1, no figure here, no bare
# `li`). The {h3, p} pair keeps the heading hierarchy skip-proof; `cta`, `ul` and `ol` are
# non-heading body nodes (a button and two lists), so none affects the hierarchy invariant.
SectionContentNode = Annotated[
    Subheading | Paragraph | CallToAction | ListNode | OrderedListNode,
    Field(discriminator="type"),
]
