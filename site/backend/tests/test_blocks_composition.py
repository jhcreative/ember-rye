"""Schema-level tests for the composition blocks (BLOCKS-09 — Tags · TOC · FAQ · Citations).

Pure-Pydantic validation — no DB, no client (PQ-7 clean-state by construction). Executable
evidence for: the four new blocks routing through the `PageBlock` discriminated union
(extra="forbid" + `type`), the list caps, the Citation `cid` shape + in-block uniqueness,
`Citation.url` through the SAME public-href edge rule (core.href), and the FAQ prompt being
text-only (`PlainInline`) while the answer is rich (`Paragraph`). Inline `[n]` cross-refs are
the BLOCKS-10 fast-follow and are NOT modelled here.
"""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.blocks import (
    MAX_CITATIONS_PER_PAGE,
    MAX_QUESTIONS_PER_FAQ,
    Citation,
    CitationsBlock,
    FaqBlock,
    Inline,
    PageBlock,
    Question,
    TableOfContentsBlock,
    TagsBlock,
)

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


# --- Union routing + extra="forbid" (AC-1) -----------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "tags"},
        {"type": "tags", "label": "Tagged"},
        {"type": "toc"},
        {"type": "toc", "title": "On this page"},
        {"type": "faq"},
        {"type": "citations"},
    ],
)
def test_new_blocks_route_through_union(payload: dict[str, object]) -> None:
    assert _block.validate_python(payload).type == payload["type"]


@pytest.mark.parametrize("t", ["tags", "toc", "faq", "citations"])
def test_new_blocks_reject_unknown_field(t: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": t, "bogus": 1})


def test_unknown_block_type_still_rejected() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "video"})  # deferred — not in the union yet


# --- Tags / TOC: marker-only shapes -------------------------------------------------


def test_tags_label_bounded() -> None:
    with pytest.raises(ValidationError):
        TagsBlock.model_validate({"type": "tags", "label": "x" * 61})


def test_toc_title_bounded() -> None:
    with pytest.raises(ValidationError):
        TableOfContentsBlock.model_validate({"type": "toc", "title": "x" * 81})


# --- FAQ: prompt is text-only, answer is rich, cap enforced -------------------------


def test_faq_question_prompt_and_answer() -> None:
    q = Question.model_validate(
        {
            "prompt": [{"text": "How long?"}],
            "answer": [{"type": "p", "inlines": [{"text": "A week."}]}],
        }
    )
    assert q.prompt[0].text == "How long?"
    inl = q.answer[0].inlines[0]
    assert isinstance(inl, Inline)
    assert inl.text == "A week."


def test_faq_prompt_is_text_only_no_marks() -> None:
    # The prompt is a PlainInline label — a mark on it 422s as an unknown field (airtight,
    # like a heading). Bold belongs in the answer, not the question.
    with pytest.raises(ValidationError):
        Question.model_validate({"prompt": [{"text": "Q", "marks": ["strong"]}]})


def test_faq_answer_paragraph_carries_marks_and_href() -> None:
    q = Question.model_validate(
        {"answer": [{"type": "p", "inlines": [{"text": "see", "marks": ["strong"], "href": "/x"}]}]}
    )
    inl = q.answer[0].inlines[0]
    assert isinstance(inl, Inline)
    assert inl.marks == ["strong"]


def test_faq_questions_cap() -> None:
    over = {
        "type": "faq",
        "questions": [{"prompt": [{"text": "q"}]} for _ in range(MAX_QUESTIONS_PER_FAQ + 1)],
    }
    with pytest.raises(ValidationError):
        FaqBlock.model_validate(over)


# --- Citations: cid shape + uniqueness, url edge rule, caps -------------------------


def test_citation_minimal_valid() -> None:
    c = Citation.model_validate({"cid": "smith-2024", "title": "Smith 2024"})
    assert c.cid == "smith-2024" and c.url is None


@pytest.mark.parametrize("bad_cid", ["", "Has Space", "UPPER", "-lead", "under_score"])
def test_citation_cid_shape_enforced(bad_cid: str) -> None:
    with pytest.raises(ValidationError):
        Citation.model_validate({"cid": bad_cid, "title": "t"})


def test_citation_title_may_be_empty_at_save() -> None:
    # Draft-friendly (Section-paragraph posture): a just-added row may be blank at save;
    # an empty-title citation is dropped at render, not rejected at the edge.
    assert Citation.model_validate({"cid": "a", "title": ""}).title == ""
    assert Citation.model_validate({"cid": "a"}).title == ""


@pytest.mark.parametrize(
    "bad", ["javascript:alert(1)", "data:text/html,x", "http://example.com", "//evil.example"]
)
def test_citation_unsafe_url_rejected(bad: str) -> None:
    with pytest.raises(ValidationError):
        Citation.model_validate({"cid": "a", "title": "t", "url": bad})


@pytest.mark.parametrize("ok", ["https://example.com/p", "/refs", "#note"])
def test_citation_safe_url_accepted(ok: str) -> None:
    assert Citation.model_validate({"cid": "a", "title": "t", "url": ok}).url == ok


def test_citations_block_duplicate_cid_rejected() -> None:
    with pytest.raises(ValidationError):
        CitationsBlock.model_validate(
            {
                "type": "citations",
                "citations": [{"cid": "x", "title": "A"}, {"cid": "x", "title": "B"}],
            }
        )


def test_citations_block_distinct_cids_ok() -> None:
    b = CitationsBlock.model_validate(
        {"type": "citations", "citations": [{"cid": "a", "title": "A"}, {"cid": "b", "title": "B"}]}
    )
    assert [c.cid for c in b.citations] == ["a", "b"]


def test_citations_cap() -> None:
    over = {
        "type": "citations",
        "citations": [{"cid": f"c{i}", "title": "t"} for i in range(MAX_CITATIONS_PER_PAGE + 1)],
    }
    with pytest.raises(ValidationError):
        CitationsBlock.model_validate(over)
