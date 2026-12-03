"""BACKLOG-0340 — content composition: the numbered list, the content table, the callout.

Pure-Pydantic validation (no DB, no client; PQ-7 clean by construction). Each section is the
red-first evidence for one piece of the ticket's "Done looks like" #5: the schema 422s on the
out-of-vocabulary shapes, and the shapes the RSB hub post needs validate.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import (
    MAX_LIST_ITEMS,
    Inline,
    PageBlock,
    SectionBlock,
    SectionContentNode,
    first_incomplete_section_index,
)
from schemas.prose import OrderedListNode

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_node: TypeAdapter[SectionContentNode] = TypeAdapter(SectionContentNode)

_ITEM = {"inlines": [{"text": "Bring your results to a clinician."}]}


# --- (a) `ol` — the numbered list, ListNode's twin ------------------------------------------


def test_ol_is_a_section_content_node() -> None:
    node = _node.validate_python({"type": "ol", "items": [_ITEM]})
    assert node.type == "ol"
    assert node.items[0].type == "li"


def test_ol_item_carries_the_rich_run_vocabulary_including_a_cite() -> None:
    node = _node.validate_python(
        {
            "type": "ol",
            "items": [
                {
                    "inlines": [
                        {"text": "Ask what's ", "marks": []},
                        {"text": "actionable", "marks": ["em"], "href": "/guide"},
                        {"type": "cite", "cite_id": "ref-14"},
                    ]
                }
            ],
        }
    )
    assert isinstance(node, OrderedListNode)
    first = node.items[0].inlines[1]
    assert isinstance(first, Inline) and first.marks == ["em"] and first.href == "/guide"


def test_ol_rejects_a_non_item_child() -> None:
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "ol", "items": [{"type": "p", "inlines": []}]})


def test_ol_has_no_start_or_style_field() -> None:
    # One shape: a list that counts from 1. A `start` or `style` is out of vocabulary.
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "ol", "items": [_ITEM], "start": 3})


def test_ol_unsafe_href_rejected() -> None:
    with pytest.raises(ValidationError):
        _node.validate_python(
            {"type": "ol", "items": [{"inlines": [{"text": "x", "href": "javascript:1"}]}]}
        )


def test_ol_item_count_is_bounded_like_ul() -> None:
    ok = {"type": "ol", "items": [_ITEM] * MAX_LIST_ITEMS}
    node = _node.validate_python(ok)
    assert isinstance(node, OrderedListNode) and len(node.items) == MAX_LIST_ITEMS
    with pytest.raises(ValidationError):
        _node.validate_python({"type": "ol", "items": [_ITEM] * (MAX_LIST_ITEMS + 1)})


def test_publish_gate_counts_a_numbered_list_as_body() -> None:
    section = SectionBlock.model_validate(
        {"type": "section", "content": [{"type": "ol", "items": [_ITEM]}]}
    )
    assert first_incomplete_section_index([section]) is None


def test_publish_gate_rejects_a_blank_numbered_list() -> None:
    section = SectionBlock.model_validate(
        {"type": "section", "content": [{"type": "ol", "items": [{"inlines": [{"text": " "}]}]}]}
    )
    assert first_incomplete_section_index([section]) == 0
