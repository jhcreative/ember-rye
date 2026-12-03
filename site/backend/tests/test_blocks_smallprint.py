"""BACKLOG-0414 — the small-print block: schema, union, who may place it, the stored round trip.

The render (`<p class="tlr-smallprint">`, the paragraph's escaped emitter) is the frontend's and
is pinned in `smallprint-render.test.ts`; the AA ratio is recorded in `_smallprint.scss`.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.content_privilege import content_demands
from schemas.blocks import MAX_INLINES_PER_NODE, PageBlock
from schemas.text_blocks import SmallprintBlock
from tests.conftest import make_role_client

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)

_DISCLAIMER = "This show is not intended to diagnose, treat, or cure any disease."


def _t(text: str, **over: Any) -> dict[str, Any]:
    return {"type": "text", "text": text, **over}


def _small(**over: Any) -> dict[str, Any]:
    return {"type": "smallprint", "inlines": [_t(_DISCLAIMER)], **over}


def test_routes_through_the_union_with_a_paragraphs_runs() -> None:
    b = _block.validate_python(
        _small(
            inlines=[
                _t("Not advice. ", marks=["em"]),
                _t("Terms", href="/terms"),
                {"type": "cite", "cite_id": "ref-1"},
            ],
            marker="podcast-disclaimer",
        )
    )
    assert isinstance(b, SmallprintBlock)
    assert b.marker == "podcast-disclaimer"
    assert len(b.inlines) == 3


@pytest.mark.parametrize(
    "inlines",
    [[], [{"type": "cite", "cite_id": "ref-1"}], [_t("   ")]],
)
def test_it_must_say_something(inlines: list[dict[str, Any]]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_small(inlines=inlines))


def test_no_heading_no_nesting_no_unsafe_link() -> None:
    # The run vocabulary is the paragraph's: no node types, no unknown marks, the href edge.
    for bad in (
        [{"type": "h3", "inlines": [_t("x")]}],
        [_t("x", marks=["label"])],
        [_t("x", href="javascript:alert(1)")],
        [_t("x", href="http://insecure.example")],
    ):
        with pytest.raises(ValidationError):
            _block.validate_python(_small(inlines=bad))
    with pytest.raises(ValidationError):
        _block.validate_python(_small(content=[{"type": "p", "inlines": [_t("x")]}]))


def test_the_bounds_hold() -> None:
    _block.validate_python(_small(inlines=[_t("x")] * MAX_INLINES_PER_NODE))
    with pytest.raises(ValidationError):
        _block.validate_python(_small(inlines=[_t("x")] * (MAX_INLINES_PER_NODE + 1)))


@pytest.mark.parametrize("marker", ["Podcast", "-x", "a b", "x" * 61, "<b>", ""])
def test_a_marker_is_a_slug(marker: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_small(marker=marker))


def test_an_author_may_place_it() -> None:
    # No raw path, so no demand: the small print is an author block like a paragraph.
    assert content_demands({"blocks": [_small()]}) == []


@pytest.mark.asyncio
async def test_an_author_saves_one_and_reads_it_back(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    client = await make_role_client(db_session, "author", "sp-author@example.test")
    blocks = [
        {"type": "blockquote", "quote": "I felt better in a week."},
        _small(marker="claim-note"),
    ]
    async with client:
        created = await client.post("/api/pages", json={"slug": "sp-author", "title": "T"})
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/sp-author",
            json={
                "title": "T",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "blocks": blocks,
            },
        )
        assert resp.status_code == 200, resp.text
    stored = resp.json()["blocks"][1]
    assert stored["type"] == "smallprint"
    assert stored["marker"] == "claim-note"
    assert [run["text"] for run in stored["inlines"]] == [_DISCLAIMER]
