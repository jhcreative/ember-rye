"""BACKLOG-0374 — a table cell's note (it opens a side panel), at the API edge.

Pure-Pydantic validation (no DB; PQ-7). A note is a short trigger label, a panel title and a
body of p / ul / ol (the callout body, 0340), cites allowed. No markup field anywhere: the
renderer builds the button and the mount from escaped data. Backward compatible: a cell saved
before 0374 has no `note` and validates unchanged. Every cap is pinned at the cap and cap + 1.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import PageBlock
from schemas.content_blocks import (
    MAX_CELL_NOTE_LABEL_LEN,
    MAX_CELL_NOTE_NODES,
    MAX_CELL_NOTE_TITLE_LEN,
    MAX_TABLE_NOTES,
    TableBlock,
)

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _note(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "label": "Details",
        "title": "Fezolinetant, elinzanetant",
        "content": [
            {"type": "p", "inlines": [{"text": "Two non-hormonal prescriptions."}]},
            {
                "type": "ul",
                "items": [
                    {
                        "inlines": [
                            {"text": "Liver tests first."},
                            {"type": "cite", "cite_id": "r-5"},
                        ]
                    }
                ],
            },
            {"type": "ol", "items": [{"inlines": [{"text": "Ask which fits you."}]}]},
        ],
    }
    base.update(over)
    return base


def _table(*notes: dict[str, object] | None, **over: object) -> dict[str, object]:
    rows = [
        {
            "cells": [
                {"inlines": [{"text": f"Option {i}"}]},
                {"inlines": [{"text": "Liver tests"}], **({"note": n} if n is not None else {})},
            ]
        }
        for i, n in enumerate(notes or (None,))
    ]
    base: dict[str, object] = {
        "type": "table",
        "caption": "Options",
        "columns": ["Option", "Watch for"],
        "row_headers": True,
        "rows": rows,
    }
    base.update(over)
    return base


def _ok(body: dict[str, object]) -> TableBlock:
    block = _block.validate_python(body)
    assert isinstance(block, TableBlock)
    return block


def test_a_pre_0374_cell_validates_unchanged_with_no_note() -> None:
    block = _ok(_table(None))
    assert block.rows[0].cells[1].note is None
    assert TableBlock.model_validate(block.model_dump()) == block


def test_a_cell_carries_a_note_that_round_trips() -> None:
    block = _ok(_table(_note()))
    note = block.rows[0].cells[1].note
    assert note is not None and note.label == "Details" and note.title.startswith("Fezo")
    assert [n.type for n in note.content] == ["p", "ul", "ol"]
    assert TableBlock.model_validate(block.model_dump()) == block


def test_an_empty_body_is_legal_at_the_edge() -> None:
    # Like a callout: legal at save, and the renderer draws nothing for a note with no words.
    assert _ok(_table(_note(content=[]))).rows[0].cells[1].note is not None


@pytest.mark.parametrize(
    "over",
    [
        {"label": ""},
        {"label": "   "},
        {"title": ""},
        {"title": "\n\t"},
        {"html": "<b>x</b>"},  # no markup field
        {"js": "alert(1)"},
        {"opens": "tk-panel-x"},  # the id is the renderer's, never the author's
        {"content": [{"type": "h3", "inlines": [{"text": "A heading"}]}]},  # callout body only
        {"content": [{"type": "cta", "label": "Buy", "href": "/shop"}]},
        {"content": [{"type": "p", "inlines": [{"text": "x", "marks": ["label"]}]}]},
        {"content": [{"type": "p", "inlines": [{"text": "x", "href": "javascript:alert(1)"}]}]},
        {"label": 7},
    ],
)
def test_note_out_of_vocabulary_shapes_422(over: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_table(_note(**over)))


def test_note_is_required_to_have_a_label_and_a_title() -> None:
    for key in ("label", "title"):
        note = _note()
        del note[key]
        with pytest.raises(ValidationError):
            _block.validate_python(_table(note))


def test_label_and_title_at_the_cap_and_cap_plus_one() -> None:
    _ok(_table(_note(label="l" * MAX_CELL_NOTE_LABEL_LEN, title="t" * MAX_CELL_NOTE_TITLE_LEN)))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(_note(label="l" * (MAX_CELL_NOTE_LABEL_LEN + 1))))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(_note(title="t" * (MAX_CELL_NOTE_TITLE_LEN + 1))))


def test_body_nodes_at_the_cap_and_cap_plus_one() -> None:
    p = {"type": "p", "inlines": [{"text": "x"}]}
    _ok(_table(_note(content=[p] * MAX_CELL_NOTE_NODES)))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(_note(content=[p] * (MAX_CELL_NOTE_NODES + 1))))


def test_notes_per_table_at_the_cap_and_cap_plus_one() -> None:
    assert MAX_TABLE_NOTES <= 100  # the row cap; one note per row is the dense case
    _ok(_table(*([_note()] * MAX_TABLE_NOTES)))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(*([_note()] * (MAX_TABLE_NOTES + 1))))
