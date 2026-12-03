"""BACKLOG-0421 — a per-Section eyebrow: plain text, ≤ 80, stripped, blank → none, absent if unset.

The rollback half (an old box refuses a stored eyebrow, a Section without one stores old bytes)
lives in test_blocks_downversion.py; export → import in test_portability_content_blocks.py.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import PageBlock, SectionBlock
from schemas.section_eyebrow import MAX_SECTION_EYEBROW_LEN

_ADAPTER: TypeAdapter[Any] = TypeAdapter(PageBlock)


def _dump(block: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = _ADAPTER.dump_python(_ADAPTER.validate_python(block), mode="json")
    return out


def test_a_section_without_an_eyebrow_stores_no_key() -> None:
    # T-1: absent, never null, so a v1.1.0 box (extra="forbid") still reads the Section.
    assert "eyebrow" not in _dump({"type": "section"})


@pytest.mark.parametrize("blank", [None, "", "   ", "\t\n"])
def test_a_blank_eyebrow_is_no_eyebrow(blank: str | None) -> None:
    assert "eyebrow" not in _dump({"type": "section", "eyebrow": blank})


def test_an_eyebrow_is_stripped_and_round_trips() -> None:
    dumped = _dump({"type": "section", "eyebrow": "  Case study · 2024  "})
    assert dumped["eyebrow"] == "Case study · 2024"
    again = SectionBlock.model_validate(dumped)
    assert again.eyebrow == "Case study · 2024"


def test_an_eyebrow_is_plain_text_stored_verbatim() -> None:
    # No markup path: the value is text, escaped at render; the model does not interpret it.
    assert _dump({"type": "section", "eyebrow": "<b>x</b>"})["eyebrow"] == "<b>x</b>"


def test_the_longest_eyebrow_is_accepted_and_one_more_is_refused() -> None:
    longest = "a" * MAX_SECTION_EYEBROW_LEN
    assert _dump({"type": "section", "eyebrow": longest})["eyebrow"] == longest
    # Measured after the strip, so surrounding space never counts against the 80.
    assert _dump({"type": "section", "eyebrow": f"  {longest}  "})["eyebrow"] == longest
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python({"type": "section", "eyebrow": longest + "a"})


@pytest.mark.parametrize("bad", [1, ["a"], {"text": "a"}, True])
def test_an_eyebrow_is_a_string(bad: object) -> None:
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python({"type": "section", "eyebrow": bad})
