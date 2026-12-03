"""Plain-text page blocks: the CODE SAMPLE (BACKLOG-0417) and the SMALL PRINT (BACKLOG-0414).

Its own module, as `schemas/video_block.py`, `schemas/quote_block.py` and
`schemas/content_blocks.py` are, because `schemas/blocks.py` sits past its BACKLOG-0233
ceiling and may not grow. `schemas.blocks` imports these into the block union, so the
OpenAPI schema names follow the class names.

SECURITY POSTURE: the module docstring of `schemas/blocks.py` governs, and it holds here
WITHOUT exception. A code sample carries author text that LOOKS like markup (`<script>`,
`</pre>`, `&amp;`), and that is the whole point of it: it is shown, never run. Every
character renders as escaped DOM text inside `<pre><code>` (code-sample-render.ts); there
is no highlighting JS and no raw path. It is NOT a raw-code surface the way `CodeBlock` is,
so no field is registered in `core/content_privilege._FIELD_TIERS`. The block's PRESENCE is
editor-tier all the same (0417 AC-4, a placement rule, not a markup gate): see
`core/content_privilege.CODE_SAMPLE_BLOCK_TYPE`.

The small print is a paragraph's runs (`schemas.prose.RichInline`: escaped text, the two
marks, an href through `core.href.safe_inline_href`, a cite atom) and nothing else, so it
inherits the paragraph's review whole. An author may place it.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from schemas.prose import MAX_INLINES_PER_NODE, Inline, RichInline

# ── Bounds (the AC-10 DoS posture: finite, generous for real authoring) ──────────────────
#
# A sample on a page is a function or a config file, read top to bottom: twenty thousand
# characters is several hundred lines, far past what anyone reads in a post, and still bounds
# an abusive payload. A language LABEL is a word or two ("TypeScript", "Shell session"); the
# caption is a figure caption's length, as on an image.
MAX_CODE_SAMPLE_LEN = 20_000
MAX_CODE_LANGUAGE_LEN = 40
MAX_CODE_CAPTION_LEN = 300


def _blank_to_none(value: str | None) -> str | None:
    """An optional label that is only whitespace is no label: stored as absent, so the
    renderer and an old export never see a caption that says nothing."""
    if value is None:
        return None
    return value if value.strip() else None


class CodeSampleBlock(BaseModel):
    """A code sample: `<figure><pre><code>` with every character escaped (BACKLOG-0417).

    `code` is PLAIN TEXT, kept verbatim: indentation, blank lines and trailing spaces are
    the author's and are never trimmed (a sample whose whitespace moved is a different
    sample). It is required and may not be blank. A NUL is refused at the edge: Postgres
    `jsonb` cannot store `\\u0000`, so without this check one pasted control character
    would be a 500 on save rather than a 422 naming the field.

    `language` is a visible LABEL, not a highlighter switch — there is no syntax
    highlighting (not in scope). `caption` is the figure's caption and, when present, the
    scrollable `<pre>`'s accessible name.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["code_sample"]
    code: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CODE_SAMPLE_LEN,
        description=(
            "The code, as plain text. Rendered verbatim inside <pre><code>, every character "
            "escaped; never run, never highlighted. Required, not blank, no NUL."
        ),
        examples=["const greet = (name: string) => `Hello, ${name}`;"],
    )
    language: str | None = Field(
        default=None,
        max_length=MAX_CODE_LANGUAGE_LEN,
        description="Optional visible language label (e.g. 'TypeScript'). Escaped DOM text.",
        examples=["TypeScript"],
    )
    caption: str | None = Field(
        default=None,
        max_length=MAX_CODE_CAPTION_LEN,
        description="Optional figure caption; also names the scrollable sample. Escaped DOM text.",
        examples=["The greeting helper, as shipped."],
    )

    @field_validator("code")
    @classmethod
    def _code_is_text(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("code must not be blank")
        if "\x00" in v:
            raise ValueError("code must not contain a NUL character")
        return v

    @field_validator("language", "caption")
    @classmethod
    def _optional_label(cls, v: str | None) -> str | None:
        # Postgres jsonb can't store \u0000, so a pasted NUL is a 422 here, as it is for `code`.
        if v is not None and "\x00" in v:
            raise ValueError("a code sample's label and caption must not contain a NUL character")
        return _blank_to_none(v)


# ── The small print (BACKLOG-0414) ───────────────────────────────────────────────────────────
#
# A marker names a block a TOOL owns, so it can find its own block again (RockstarPodcast BLOG-03
# writes `podcast-disclaimer`). A slug, so it is safe anywhere a tool might put it.
SMALLPRINT_MARKER_PATTERN = r"^[a-z0-9][a-z0-9-]{0,59}$"


class SmallprintBlock(BaseModel):
    """One paragraph of fine print: a disclaimer, a credit line, terms (BACKLOG-0414).

    `inlines` is a Section paragraph's run list — the same `RichInline` (text with Bold/Italic,
    a link, a cite atom) — and nothing more: no heading, no list, no nesting. It renders as
    `<p class="tlr-smallprint">`, a step smaller and muted, still AA (PQ-31), in the page's DOM
    as plain text (BP-2). It must say something: at least one run with visible text.

    `marker` is optional and never rendered: a tool that writes a block (the podcast disclaimer)
    stamps it so a later run updates that block instead of adding a second.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["smallprint"]
    inlines: list[RichInline] = Field(
        ...,
        min_length=1,
        max_length=MAX_INLINES_PER_NODE,
        description=(
            "The fine print: a paragraph's runs (text with strong/em, links, cite atoms). "
            "Escaped DOM text; at least one run must carry visible text."
        ),
    )
    marker: str | None = Field(
        default=None,
        pattern=SMALLPRINT_MARKER_PATTERN,
        description=(
            "Optional slug a tool stamps to find its own block again (e.g. 'podcast-disclaimer'). "
            "Never rendered."
        ),
        examples=["podcast-disclaimer"],
    )

    @field_validator("inlines")
    @classmethod
    def _says_something(cls, v: list[Inline | object]) -> list[Inline | object]:
        if not any(isinstance(run, Inline) and run.text.strip() for run in v):
            raise ValueError("small print must carry visible text")
        return v
