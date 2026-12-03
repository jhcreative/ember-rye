"""BACKLOG-0340 (b) — the content table at the API edge.

Pure-Pydantic validation (no DB; PQ-7). The shapes the RSB hub table needs validate; every
out-of-vocabulary shape 422s; every cap is pinned at the cap and at cap + 1 (John, 2026-10-04:
"just test the f*** out of it").
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import MAX_INLINES_PER_NODE, PageBlock, SectionContentNode
from schemas.content_blocks import (
    MAX_TABLE_CAPTION_LEN,
    MAX_TABLE_COLUMNS,
    MAX_TABLE_HEADER_LEN,
    MAX_TABLE_ROWS,
    TableBlock,
)

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_node: TypeAdapter[SectionContentNode] = TypeAdapter(SectionContentNode)


def _row(*texts: str) -> dict[str, object]:
    return {"cells": [{"inlines": [{"text": t}] if t else []} for t in texts]}


def _table(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "type": "table",
        "caption": "Menopause options at a glance",
        "columns": ["Option", "What it helps", "Evidence"],
        "row_headers": True,
        "rows": [_row("Hormone therapy", "Hot flashes", "Strong"), _row("CBT", "Sleep", "")],
    }
    base.update(over)
    return base


def _ok(body: dict[str, object]) -> TableBlock:
    block = _block.validate_python(body)
    assert isinstance(block, TableBlock)
    return block


def test_table_is_a_page_block_and_round_trips() -> None:
    block = _ok(_table())
    assert block.row_headers is True and len(block.rows) == 2
    assert block.rows[1].cells[2].inlines == []  # a blank cell is legal and kept
    assert TableBlock.model_validate(block.model_dump()) == block


def test_row_headers_default_off() -> None:
    body = _table()
    del body["row_headers"]
    assert _ok(body).row_headers is False


def test_table_cell_carries_marks_links_and_a_cite() -> None:
    row = {
        "cells": [
            {"inlines": [{"text": "HRT", "marks": ["strong", "em"]}]},
            {"inlines": [{"text": "flashes", "href": "/guide"}]},
            {"inlines": [{"text": "Strong"}, {"type": "cite", "cite_id": "ref-1"}]},
        ]
    }
    cell = _ok(_table(rows=[row])).rows[0].cells[2]
    assert cell.inlines[1].type == "cite"


@pytest.mark.parametrize(
    "over",
    [
        {"caption": ""},
        {"caption": "   "},  # whitespace-only is blank
        {"caption": "\n\t"},
        {"columns": []},
        {"columns": ["Option", "", "Evidence"]},
        {"columns": ["Option", "  ", "Evidence"]},
        {"rows": [_row("only two", "cells")]},  # ragged → 422
        {"rows": [_row("a", "b", "c", "d")]},
        {"rows": [{"cells": []}]},
        {"rows": [{"cells": [{"type": "p", "inlines": []}] * 3}]},  # a cell is not a paragraph
        {"rows": [{"cells": [{"inlines": [{"text": "x", "marks": ["u"]}]}] * 3}]},
        {"rows": [{"cells": [{"inlines": [{"text": ""}]}] * 3}]},  # empty run (min_length 1)
        {"rows": [{"cells": [{"inlines": [{"type": "cite", "cite_id": "Not A Slug"}]}] * 3}]},
        {"rows": [{"cells": [{"inlines": [], "html": "<b>x</b>"}] * 3}]},  # no markup field
        {"zebra": True},
        {"row_headers": "yes please"},
        {"type": "tables"},
    ],
)
def test_table_out_of_vocabulary_shapes_422(over: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_table(**over))


@pytest.mark.parametrize(
    "href",
    ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>x</script>",
     "http://insecure.example", "//evil.example", "vbscript:x"],
)
def test_table_cell_unsafe_href_refused(href: str) -> None:
    link = {"inlines": [{"text": "x", "href": href}]}
    rows = [{"cells": [link, {"inlines": []}, {"inlines": []}]}]
    with pytest.raises(ValidationError):
        _block.validate_python(_table(rows=rows))


def test_markup_in_text_is_stored_as_text_never_parsed() -> None:
    # The edge stores author text verbatim; the renderer escapes it (render tests pin that).
    evil = '<script>alert(1)</script>"><img src=x onerror=alert(1)>'
    block = _ok(_table(caption=evil, columns=[evil, "b", "c"], rows=[_row(evil, "b", "c")]))
    assert block.caption == evil and block.columns[0] == evil


def test_table_caption_is_not_optional() -> None:
    body = _table()
    del body["caption"]
    with pytest.raises(ValidationError):
        _block.validate_python(body)


def test_columns_at_the_cap_and_cap_plus_one() -> None:
    wide = [f"c{i}" for i in range(MAX_TABLE_COLUMNS)]
    assert len(_ok(_table(columns=wide, rows=[_row(*wide)])).columns) == MAX_TABLE_COLUMNS
    with pytest.raises(ValidationError):
        _block.validate_python(_table(columns=[*wide, "x"], rows=[]))
    with pytest.raises(ValidationError):  # a row one cell too wide hits the row's own cap
        _block.validate_python(_table(columns=wide, rows=[_row(*wide, "x")]))


def test_rows_at_the_cap_and_cap_plus_one() -> None:
    cols = ["a", "b", "c"]
    assert len(_ok(_table(rows=[_row(*cols)] * MAX_TABLE_ROWS)).rows) == MAX_TABLE_ROWS
    with pytest.raises(ValidationError):
        _block.validate_python(_table(rows=[_row(*cols)] * (MAX_TABLE_ROWS + 1)))


def test_cell_runs_at_the_cap_and_cap_plus_one() -> None:
    def cell(n: int) -> dict[str, object]:
        return {"inlines": [{"text": "x"}] * n}

    ok = [{"cells": [cell(MAX_INLINES_PER_NODE), cell(0), cell(0)]}]
    assert len(_ok(_table(rows=ok)).rows[0].cells[0].inlines) == MAX_INLINES_PER_NODE
    with pytest.raises(ValidationError):
        too_many = [{"cells": [cell(MAX_INLINES_PER_NODE + 1), cell(0), cell(0)]}]
        _block.validate_python(_table(rows=too_many))


def test_caption_and_header_length_at_the_cap_and_cap_plus_one() -> None:
    _ok(_table(caption="c" * MAX_TABLE_CAPTION_LEN))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(caption="c" * (MAX_TABLE_CAPTION_LEN + 1)))
    _ok(_table(columns=["h" * MAX_TABLE_HEADER_LEN, "b", "c"]))
    with pytest.raises(ValidationError):
        _block.validate_python(_table(columns=["h" * (MAX_TABLE_HEADER_LEN + 1), "b", "c"]))


def test_a_table_is_not_a_section_content_node() -> None:
    with pytest.raises(ValidationError):
        _node.validate_python(_table())
