"""BACKLOG-0340 (c) — the callout at the API edge.

Pure-Pydantic (no DB; PQ-7). A titled aside over `p | ul | ol`: the hub post's two boxes
validate; headings, buttons, nesting, colour/tone fields and blank titles 422; caps pinned at
the cap and cap + 1.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import MAX_LIST_ITEMS, PageBlock, SectionContentNode
from schemas.content_blocks import MAX_CALLOUT_NODES, MAX_CALLOUT_TITLE_LEN, CalloutBlock

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_node: TypeAdapter[SectionContentNode] = TypeAdapter(SectionContentNode)
_ITEM = {"inlines": [{"text": "Bring your results to a clinician."}]}


def _callout(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "type": "callout",
        "title": "How to use your test results",
        "content": [
            {"type": "p", "inlines": [{"text": "Three steps:"}]},
            {"type": "ol", "items": [_ITEM, {"inlines": [{"type": "cite", "cite_id": "ref-2"}]}]},
            {"type": "ul", "items": [_ITEM]},
        ],
    }
    base.update(over)
    return base


def _ok(body: dict[str, object]) -> CalloutBlock:
    block = _block.validate_python(body)
    assert isinstance(block, CalloutBlock)
    return block


def test_callout_is_a_page_block_with_p_ul_ol_body() -> None:
    block = _ok(_callout())
    assert [n.type for n in block.content] == ["p", "ol", "ul"]
    assert CalloutBlock.model_validate(block.model_dump()) == block


def test_callout_empty_body_is_legal_at_save() -> None:
    assert _ok(_callout(content=[])).content == []


@pytest.mark.parametrize(
    "over",
    [
        {"title": ""},
        {"title": "   "},
        {"title": "\n"},
        {"content": [{"type": "h3", "inlines": [{"text": "x"}]}]},  # no heading in an aside
        {"content": [{"type": "cta", "label": "Go", "href": "/x"}]},  # no button
        {"content": [{"type": "callout", "title": "nested", "content": []}]},  # no nesting
        {"content": [{"type": "table", "caption": "t", "columns": ["a"], "rows": []}]},
        {"content": [{"type": "li", "inlines": []}]},  # a bare item
        {"content": [{"type": "figure", "media_id": "m", "alt": "a", "placement": "float-left"}]},
        {"content": [{"type": "p", "inlines": [{"text": "x", "href": "javascript:alert(1)"}]}]},
        {"content": [{"type": "ol", "items": [{"inlines": [{"text": "x", "href": "//evil"}]}]}]},
        {"tone": "warning"},  # one house style: no colour/tone field
        {"html": "<aside>x</aside>"},
    ],
)
def test_callout_out_of_vocabulary_shapes_422(over: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_callout(**over))


def test_callout_title_is_required() -> None:
    body = _callout()
    del body["title"]
    with pytest.raises(ValidationError):
        _block.validate_python(body)


def test_markup_in_a_title_is_stored_as_text() -> None:
    evil = "<script>alert(1)</script>"
    assert _ok(_callout(title=evil)).title == evil  # escaped at render (render tests pin it)


def test_title_length_at_the_cap_and_cap_plus_one() -> None:
    _ok(_callout(title="t" * MAX_CALLOUT_TITLE_LEN))
    with pytest.raises(ValidationError):
        _block.validate_python(_callout(title="t" * (MAX_CALLOUT_TITLE_LEN + 1)))


def test_body_nodes_at_the_cap_and_cap_plus_one() -> None:
    p = {"type": "p", "inlines": [{"text": "x"}]}
    assert len(_ok(_callout(content=[p] * MAX_CALLOUT_NODES)).content) == MAX_CALLOUT_NODES
    with pytest.raises(ValidationError):
        _block.validate_python(_callout(content=[p] * (MAX_CALLOUT_NODES + 1)))


def test_list_items_in_a_callout_at_the_cap_and_cap_plus_one() -> None:
    ok = [{"type": "ol", "items": [_ITEM] * MAX_LIST_ITEMS}]
    _ok(_callout(content=ok))
    with pytest.raises(ValidationError):
        too_many = [{"type": "ul", "items": [_ITEM] * (MAX_LIST_ITEMS + 1)}]
        _block.validate_python(_callout(content=too_many))


def test_a_callout_is_not_a_section_content_node() -> None:
    with pytest.raises(ValidationError):
        _node.validate_python(_callout())
