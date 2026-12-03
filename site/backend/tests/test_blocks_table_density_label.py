"""BACKLOG-0376 — a compact content table, and a label mark for a cell, at the API edge.

Pure-Pydantic validation (no DB; PQ-7). Backward compatible by construction: a table saved
before 0376 (no `density`, cells with only `strong`/`em`) validates unchanged and reads as
`default`. The `label` mark is a CELL mark only: a Section paragraph, a list item and a callout
body still 422 it, because their run vocabulary is unchanged.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import PageBlock
from schemas.content_blocks import TABLE_DENSITIES, CellInline, TableBlock

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _cell(*runs: dict[str, object]) -> dict[str, object]:
    return {"inlines": list(runs)}


def _table(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "type": "table",
        "caption": "Options at a glance",
        "columns": ["Option", "Evidence"],
        "row_headers": True,
        "rows": [{"cells": [_cell({"text": "Hormone therapy"}), _cell({"text": "Strong"})]}],
    }
    base.update(over)
    return base


def _ok(body: dict[str, object]) -> TableBlock:
    block = _block.validate_python(body)
    assert isinstance(block, TableBlock)
    return block


def test_a_pre_0376_table_validates_unchanged_and_reads_default() -> None:
    body = _table()
    assert "density" not in body
    block = _ok(body)
    assert block.density == "default"
    assert TableBlock.model_validate(block.model_dump()) == block


def test_density_vocabulary_is_closed() -> None:
    assert TABLE_DENSITIES == ("default", "compact")
    assert _ok(_table(density="compact")).density == "compact"
    for bad in ("dense", "", "COMPACT", 1, None):
        with pytest.raises(ValidationError):
            _block.validate_python(_table(density=bad))


def test_a_cell_run_carries_the_label_mark_with_the_others() -> None:
    row = {
        "cells": [
            _cell({"text": "Hormone therapy"}, {"text": "Ingest", "marks": ["label"]}),
            _cell({"text": "Strong", "marks": ["strong", "label", "label"]}),
        ]
    }
    block = _ok(_table(rows=[row]))
    ingest, strong = block.rows[0].cells[0].inlines[1], block.rows[0].cells[1].inlines[0]
    assert isinstance(ingest, CellInline) and isinstance(strong, CellInline)  # off CiteInline
    assert ingest.marks == ["label"]
    assert strong.marks == ["strong", "label"]
    assert TableBlock.model_validate(block.model_dump()) == block


def test_a_cell_still_refuses_an_unknown_mark() -> None:
    row = {"cells": [_cell({"text": "x", "marks": ["u"]}), _cell()]}
    with pytest.raises(ValidationError):
        _block.validate_python(_table(rows=[row]))


def test_a_cell_label_run_keeps_the_safe_href_rule() -> None:
    row = {
        "cells": [_cell({"text": "x", "marks": ["label"], "href": "javascript:alert(1)"}), _cell()]
    }
    with pytest.raises(ValidationError):
        _block.validate_python(_table(rows=[row]))


@pytest.mark.parametrize(
    "block",
    [
        {
            "type": "section",
            "content": [{"type": "p", "inlines": [{"text": "x", "marks": ["label"]}]}],
        },
        {
            "type": "section",
            "content": [
                {"type": "ul", "items": [{"inlines": [{"text": "x", "marks": ["label"]}]}]}
            ],
        },
        {
            "type": "callout",
            "title": "T",
            "content": [{"type": "p", "inlines": [{"text": "x", "marks": ["label"]}]}],
        },
    ],
)
def test_label_is_a_cell_mark_only(block: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(block)
