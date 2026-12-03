"""BLOCKS-08 AC-5 — headings carry NO marks and NO href, airtight by construction.

A heading (h2 `Headline`, h3 `Subheading`) is a navigational label, not a place for
bold runs or citation links. The schema makes this STRUCTURAL: heading nodes use the
text-only `PlainInline` run (no `marks` field, no `href` field, `extra="forbid"`), so
a heading run that arrives with a mark or an href 422s at the edge as an unknown field
— by ANY path (bubble, keyboard, paste, hand-edited payload). A paragraph (`p`) keeps
the rich `Inline` (marks + href). These tests are the edge evidence for AC-5.

This is the airtight-by-construction principle (ADR-0022 / ADR-0024) applied to the
inline vocabulary: a heading cannot REPRESENT formatting, so it is not a runtime check
that could be forgotten — there is no state that expresses "bold heading" or "linked
heading".
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import (
    Headline,
    Inline,
    Paragraph,
    PlainInline,
    SectionBlock,
    Subheading,
)

_section: TypeAdapter[SectionBlock] = TypeAdapter(SectionBlock)


# --- PlainInline is text-only (the heading run kind) -----------------------------


def test_plain_inline_accepts_text() -> None:
    assert PlainInline.model_validate({"text": "Our studio"}).text == "Our studio"


def test_plain_inline_rejects_marks_field_AC5() -> None:
    with pytest.raises(ValidationError):
        PlainInline.model_validate({"text": "x", "marks": ["strong"]})


def test_plain_inline_rejects_href_field_AC5() -> None:
    with pytest.raises(ValidationError):
        PlainInline.model_validate({"text": "x", "href": "https://example.com"})


def test_plain_inline_text_min_length_1() -> None:
    with pytest.raises(ValidationError):
        PlainInline.model_validate({"text": ""})


# --- Headline (h2) and Subheading (h3) reject marks/href by every path ----------


@pytest.mark.parametrize("node_cls,type_", [(Headline, "h2"), (Subheading, "h3")])
def test_heading_rejects_strong_mark_AC5(
    node_cls: type[Headline] | type[Subheading], type_: str
) -> None:
    with pytest.raises(ValidationError):
        node_cls.model_validate({"type": type_, "inlines": [{"text": "x", "marks": ["strong"]}]})


@pytest.mark.parametrize("node_cls,type_", [(Headline, "h2"), (Subheading, "h3")])
def test_heading_rejects_href_AC5(
    node_cls: type[Headline] | type[Subheading], type_: str
) -> None:
    with pytest.raises(ValidationError):
        node_cls.model_validate({"type": type_, "inlines": [{"text": "x", "href": "/services"}]})


@pytest.mark.parametrize("node_cls,type_", [(Headline, "h2"), (Subheading, "h3")])
def test_heading_accepts_plain_text(
    node_cls: type[Headline] | type[Subheading], type_: str
) -> None:
    n = node_cls.model_validate({"type": type_, "inlines": [{"text": "Heading text"}]})
    assert n.inlines[0].text == "Heading text"
    assert isinstance(n.inlines[0], PlainInline)


# --- Paragraph (p) KEEPS the rich vocabulary (marks + href) ----------------------


def test_paragraph_accepts_mark_and_href() -> None:
    p = Paragraph.model_validate(
        {"type": "p", "inlines": [{"text": "cite", "marks": ["strong"], "href": "https://src/x"}]}
    )
    inl = p.inlines[0]
    assert isinstance(inl, Inline)  # narrows off CiteInline, which carries neither
    assert inl.marks == ["strong"]
    assert inl.href == "https://src/x"


def test_paragraph_unsafe_href_still_refused_AC3() -> None:
    with pytest.raises(ValidationError):
        Paragraph.model_validate({"type": "p", "inlines": [{"text": "x", "href": "javascript:1"}]})


# --- A whole Section composing through the discriminated content list ------------


def test_section_heading_with_mark_rejected_through_content_list_AC5() -> None:
    # A hand-edited payload that bolts a mark onto an h3 inside `content` 422s at the
    # edge — the disguise of routing through the Subheading|Paragraph union does not help.
    with pytest.raises(ValidationError):
        _section.validate_python(
            {
                "type": "section",
                "headline": {"type": "h2", "inlines": [{"text": "Title"}]},
                "content": [{"type": "h3", "inlines": [{"text": "sub", "marks": ["strong"]}]}],
            }
        )


def test_section_headline_with_href_rejected_AC5() -> None:
    with pytest.raises(ValidationError):
        _section.validate_python(
            {
                "type": "section",
                "headline": {"type": "h2", "inlines": [{"text": "Title", "href": "https://x/y"}]},
                "content": [],
            }
        )


def test_section_paragraph_link_in_content_accepted() -> None:
    block = _section.validate_python(
        {
            "type": "section",
            "headline": {"type": "h2", "inlines": [{"text": "Title"}]},
            "content": [
                {"type": "h3", "inlines": [{"text": "Sources"}]},
                {"type": "p", "inlines": [{"text": "see", "href": "https://src.example/a"}]},
            ],
        }
    )
    para = block.content[1]
    assert isinstance(para, Paragraph)
    inl = para.inlines[0]
    assert isinstance(inl, Inline)
    assert inl.href == "https://src.example/a"
