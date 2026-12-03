"""Content-composition page blocks: the content TABLE and the CALLOUT (BACKLOG-0340).

Both exist because a long-form, evidence-graded post needs them and, until now, could only
hand-write them as Code blocks (the RSB menopause hub, 2026-10-04: one comparison table, two
boxed checklists). A Code block sits outside everything the content model gives prose: it
can't carry a cite atom, so a table's evidence couldn't number; it is editor-tier, so an author
couldn't touch it; and each one re-implemented the 0268 phone stack by hand.

So both blocks are built from the prose vocabulary in `schemas/prose.py`, not beside it:

  - A table CELL carries a paragraph's rich runs (`RichInline`: marks, links, cite atoms).
  - A callout's body is `p | ul | ol` — the Section's own `Paragraph`, `ListNode` and
    `OrderedListNode`, so it renders through the same emitter and edits in the same surface.

SECURITY POSTURE: the module docstring of `schemas/blocks.py` governs. Nothing here admits
markup: every label is escaped DOM text at render, every href is a `RichInline` and so passes
`core.href.safe_inline_href`, and `extra="forbid"` + a closed `type` 422 anything else at the edge.
Neither block is a raw-code surface, so neither is registered with `core/content_privilege`
(an author may place both, as with every other prose block).
"""

from __future__ import annotations

from typing import Annotated, Literal, get_args

from pydantic import (
    BaseModel,
    ConfigDict,
    Discriminator,
    Field,
    Tag,
    field_validator,
    model_validator,
)

from schemas.facts_block import FactsBlock as FactsBlock  # re-exported for schemas.blocks (0506)
from schemas.prose import (
    MAX_INLINES_PER_NODE,
    CiteInline,
    ListNode,
    OrderedListNode,
    Paragraph,
    TextRun,
    _rich_inline_tag,
)

# ── Bounds (the AC-10 DoS posture: finite, generous for real prose) ──────────────────────
#
# Eight columns at the 720px reading measure is already ~90px a column; past that a table has
# stopped being something you read and become a dataset, which is the Workbench Table's job
# (BACKLOG-0328), not a post's. A hundred rows is several screens of comparison — far beyond the
# hub post's thirteen — while still bounding an abusive payload.
MAX_TABLE_COLUMNS = 8
MAX_TABLE_ROWS = 100
MAX_TABLE_CAPTION_LEN = 300
# A column header is a label printed above every value on a phone; a sentence there would
# repeat a sentence down the whole stack.
MAX_TABLE_HEADER_LEN = 80
# A callout title is a line ("How to use your test results"), and its body a short box.
MAX_CALLOUT_TITLE_LEN = 120
MAX_CALLOUT_NODES = 50
# BACKLOG-0374 — a cell's note (it opens a side panel). The trigger label is a word or two
# ("Details", "Watch for"); the title is a callout title's length, and it must hold on one or two
# lines of a phone panel's header. The body is a short panel (the hub's longest is eight nodes),
# well under a callout's. A table carries at most one note per row of a 20-row reference table:
# each note is a <dialog> on the page, and a table that wants more has stopped being a table.
MAX_CELL_NOTE_LABEL_LEN = 40
MAX_CELL_NOTE_TITLE_LEN = MAX_CALLOUT_TITLE_LEN
MAX_CELL_NOTE_NODES = 20
MAX_TABLE_NOTES = 20


def not_blank(value: str, what: str) -> str:
    """Refuse a whitespace-only required label. `min_length=1` alone admits "   ", which
    renders as an empty caption, an unnamed column or an unnamed aside — the same defect as no
    label at all."""
    if not value.strip():
        raise ValueError(f"{what} must not be blank")
    return value


# A callout's body: paragraphs and the two lists — nothing that would put a heading, a button
# or a nested box inside an aside.
CalloutContentNode = Annotated[
    Paragraph | ListNode | OrderedListNode,
    Field(discriminator="type"),
]


# BACKLOG-0376 — how tightly a table is set. `default` is the 0340 table, unchanged; `compact`
# sets cells, headers and the phone stack's labels a step smaller, for a dense reference table
# (5+ columns, 15+ rows: the RSB hub's comparison). A closed vocabulary, not a size: the author
# chooses a density and the house scale decides what it means (PQ-4).
TableDensity = Literal["default", "compact"]
TABLE_DENSITIES: tuple[str, ...] = get_args(TableDensity)


# T-1 (v1.0.6 DOD-3): a field this release added to a block 1.0.5 already had is NOT written
# while it holds its default. 1.0.5's table models are `extra="forbid"`, so a stored
# `"note": null` or `"density": "default"` made every re-saved table unreadable on a 1.0.5
# rollback box. With these, a table that doesn't use a 1.0.6 feature stores 1.0.5's exact bytes
# (tests/test_blocks_downversion_105.py); one that does is the release notes' one-way door.
def _is_none(value: object) -> bool:
    return value is None


def _is_default_density(value: object) -> bool:
    return value == "default"


# BACKLOG-0376 — a CELL run's mark vocabulary: a paragraph's two, plus `label`. A label is a
# terse category term set on its own line in the house caption-label voice ("INGEST" under
# "Hormone therapy"); its words stay text in the cell, so a screen reader and an answer engine
# read "Ingest". It is a cell mark ONLY: `Paragraph`, list items and a callout body keep the
# closed `InlineMark` set, so a label anywhere else still 422s (ADR-0022, airtight by type).
CellMark = Literal["strong", "em", "label"]


class CellInline(TextRun):
    """A table cell's TEXT run: a paragraph run whose marks may also include `label`.

    Every other rule is the paragraph run's, inherited: escaped text (min 1), the `safe_inline_href`
    edge, de-duplicated marks, `extra="forbid"`. A historical cell run (`{text, marks?,
    href?}`, no `type`) validates unchanged.
    """

    marks: list[CellMark] = Field(
        default_factory=list,
        description="Inline marks on this run: 'strong', 'em' and, in a cell only, 'label'.",
        examples=[["strong"], ["label"], ["strong", "em"]],
    )


# A cell's run: a cell text run OR a citation atom, routed exactly like a paragraph's
# (`_rich_inline_tag`: an absent `type` is a legacy text run).
CellRichInline = Annotated[
    Annotated[CellInline, Tag("text")] | Annotated[CiteInline, Tag("cite")],
    Discriminator(_rich_inline_tag),
]


class CellNote(BaseModel):
    """A table cell's NOTE (BACKLOG-0374): long words that leave the cell for a side panel.

    A short trigger `label` (the cell's button, "Details"), the panel's `title` (its dialog's
    accessible name) and a body of `p | ul | ol`, the callout's own nodes, so a step in a note is
    cited, bolded and linked exactly as a paragraph is. No markup, no id, no script: the renderer
    builds the `<button data-tlr-opens>`, the side-panel mount and its id from this escaped data
    (the 0340 posture), so a table needs no Code block and no agency-tier JS to do it.

    An empty body is legal at save (the editor is born with one empty paragraph) and renders no
    trigger at all; a note with words and no label or title is refused, because the button would
    have no name and the dialog no title.
    """

    model_config = ConfigDict(extra="forbid")

    label: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CELL_NOTE_LABEL_LEN,
        description="The trigger's visible label in the cell. Escaped DOM text.",
        examples=["Details"],
    )
    title: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CELL_NOTE_TITLE_LEN,
        description="The side panel's title and its dialog's accessible name. Escaped DOM text.",
        examples=["Fezolinetant, elinzanetant"],
    )
    content: list[CalloutContentNode] = Field(
        default_factory=list,
        max_length=MAX_CELL_NOTE_NODES,
        description="The panel's body: paragraphs, bulleted and numbered lists, in order.",
    )

    @field_validator("label")
    @classmethod
    def _label_not_blank(cls, v: str) -> str:
        return not_blank(v, "note label")

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, v: str) -> str:
        return not_blank(v, "note title")


class TableCell(BaseModel):
    """One cell of a content table — a paragraph's runs, at cell altitude.

    The SAME `RichInline` union a `Paragraph` carries, which is the whole point of the block:
    a cell can be bold, italic, linked and — what a Code-block table never could — CITED, and
    the `[n]` is derived at render like every other marker. An empty cell is legal (a real
    comparison table has blanks) and renders an empty `<td>`, never a dropped one, because a
    dropped cell would shift every value after it under the wrong header.
    """

    model_config = ConfigDict(extra="forbid")

    inlines: list[CellRichInline] = Field(
        default_factory=list,
        max_length=MAX_INLINES_PER_NODE,
        description=(
            "The cell's runs — text (marks incl. the cell-only 'label', + href) and/or "
            "citation atoms. May be empty."
        ),
    )
    note: CellNote | None = Field(
        default=None,
        exclude_if=_is_none,  # T-1: absent, never null, so 1.0.5 reads the cell
        description=(
            "BACKLOG-0374 — words that open in a side panel from a button in this cell. "
            "Absent on every cell without one (never null)."
        ),
    )


class TableRow(BaseModel):
    """One body row: exactly one cell per column (the table validates the count)."""

    model_config = ConfigDict(extra="forbid")

    cells: list[TableCell] = Field(
        default_factory=list,
        max_length=MAX_TABLE_COLUMNS,
        description="The row's cells, left to right, one per column.",
    )


class TableBlock(BaseModel):
    """A content table (BACKLOG-0340): a caption, column headers, rows of rich cells.

    Semantics are fixed by the renderer, not chosen by the author: a `<caption>`, one
    `<th scope="col">` per column, and — when `row_headers` is set — the first cell of each
    row as `<th scope="row">`. That is what lets a screen reader announce "Hormone therapy,
    Evidence: strong" at any cell, and what the 0268 phone stack prints above each value.

    REQUIRED, and why. The caption names the table for assistive tech and for an answer
    engine quoting it (Madi); a table with no caption is an unlabelled grid. Every column label
    is required because on a phone it is the only thing telling the reader what a value is.
    Both must carry non-blank text at the edge, so an incomplete table never persists (PQ-21). A
    never-saved one stays in the editor, flagged, out of the save; a SAVED one made incomplete
    holds the whole save instead, because a PUT without it would delete it.

    RECTANGULAR by construction: every row has exactly `len(columns)` cells, or 422. A ragged
    row would put values under the wrong header — on a phone, under the wrong LABEL.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["table"]
    caption: str = Field(
        ...,
        min_length=1,
        max_length=MAX_TABLE_CAPTION_LEN,
        description="The table's caption — required. Escaped DOM text.",
        examples=["Menopause options at a glance"],
    )
    columns: list[Annotated[str, Field(min_length=1, max_length=MAX_TABLE_HEADER_LEN)]] = Field(
        ...,
        min_length=1,
        max_length=MAX_TABLE_COLUMNS,
        description="Column header labels, left to right (th scope=col). Each required.",
        examples=[["Option", "What it helps", "Evidence"]],
    )
    row_headers: bool = Field(
        default=False,
        description="When true, each row's first cell is its header (th scope=row).",
    )
    density: TableDensity = Field(
        default="default",
        exclude_if=_is_default_density,  # T-1: a default table stores 1.0.5's bytes
        description=(
            "How tightly the table is set (BACKLOG-0376): 'default', or 'compact' (cells, "
            "headers and phone-stack labels a step smaller) for a dense reference table. "
            "Absent means 'default'."
        ),
    )
    rows: list[TableRow] = Field(
        default_factory=list,
        max_length=MAX_TABLE_ROWS,
        description="Body rows, top to bottom. Each has exactly one cell per column.",
    )

    @field_validator("caption")
    @classmethod
    def _caption_not_blank(cls, v: str) -> str:
        return not_blank(v, "caption")

    @field_validator("columns")
    @classmethod
    def _labels_not_blank(cls, v: list[str]) -> list[str]:
        return [not_blank(label, "column label") for label in v]

    @model_validator(mode="after")
    def _rectangular(self) -> TableBlock:
        width = len(self.columns)
        for i, row in enumerate(self.rows):
            if len(row.cells) != width:
                raise ValueError(
                    f"table row {i} has {len(row.cells)} cells; the table has {width} columns"
                )
        return self

    @model_validator(mode="after")
    def _notes_capped(self) -> TableBlock:
        notes = sum(1 for row in self.rows for cell in row.cells if cell.note is not None)
        if notes > MAX_TABLE_NOTES:
            raise ValueError(
                f"a table holds {MAX_TABLE_NOTES} cell notes at most; this has {notes}"
            )
        return self


class CalloutBlock(BaseModel):
    """A titled aside (BACKLOG-0340): a plain-text title over a body of `p`, `ul` and `ol`.

    A page block, not a Section content node (Nathan + Jony, 2026-10-04): it is a landmark
    BESIDE the prose — an `<aside>` named by its title — and it is laid at the reading measure
    by the renderer whatever the page column is, so the author can't widen it by accident.

    The body reuses the Section's own nodes, so a step in a numbered callout is cited, bolded
    and linked exactly as a paragraph is, and renders through the same emitter. One house
    style; the title says what the box is, so nothing is conveyed by colour (PQ-31).

    `title` is required (it is the aside's accessible name); an untitled callout is held back
    like an incomplete table (PQ-21, never-saved vs saved). An empty body is legal at save and
    renders nothing — a box with a title and no content says nothing worth a landmark.
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["callout"]
    title: str = Field(
        ...,
        min_length=1,
        max_length=MAX_CALLOUT_TITLE_LEN,
        description="The callout's title and its aside's accessible name. Escaped DOM text.",
        examples=["How to use your test results"],
    )
    content: list[CalloutContentNode] = Field(
        default_factory=list,
        max_length=MAX_CALLOUT_NODES,
        description="The body — paragraphs, bulleted and numbered lists, in order.",
    )

    @field_validator("title")
    @classmethod
    def _title_not_blank(cls, v: str) -> str:
        return not_blank(v, "callout title")
