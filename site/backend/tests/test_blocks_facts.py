"""BACKLOG-0506: the facts block. Schema, union, who may place it, the stored round trip.

The render (a `<dl>`, every label and value escaped, links through the shared allow-list) is the
frontend's and is pinned in `facts-render.test.ts`.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.content_privilege import content_demands
from schemas.blocks import PageBlock
from schemas.facts_block import (
    MAX_FACT_LABEL_LEN,
    MAX_FACT_ROWS,
    MAX_FACT_VALUES,
    FactsBlock,
)
from tests.conftest import make_role_client

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


def _row(label: str = "Metals", *values: dict[str, Any]) -> dict[str, Any]:
    return {"label": label, "values": list(values) or [{"text": "18k yellow gold"}]}


def _facts(*rows: dict[str, Any]) -> dict[str, Any]:
    return {"type": "facts", "rows": list(rows)}


def test_routes_through_the_union() -> None:
    b = _block.validate_python(
        _facts(
            _row("Metals", {"text": "Gold", "href": "/tags/gold"}, {"text": "Silver"}),
            _row("Stones", {"text": "Diamond", "href": "https://example.com/d"}),
        )
    )
    assert isinstance(b, FactsBlock)
    assert [r.label for r in b.rows] == ["Metals", "Stones"]
    assert b.rows[0].values[0].href == "/tags/gold"


def test_an_empty_block_saves() -> None:
    # Born empty from the picker; it renders nothing until a row is filled.
    assert isinstance(_block.validate_python(_facts()), FactsBlock)


def test_an_unlinked_value_stores_no_null() -> None:
    b = _block.validate_python(_facts(_row("Size", {"text": "7"}, {"text": "Wide", "href": ""})))
    assert _block.dump_python(b, mode="json") == {
        "type": "facts",
        "rows": [{"label": "Size", "values": [{"text": "7"}, {"text": "Wide"}]}],
    }


@pytest.mark.parametrize(
    "row",
    [
        {"label": "", "values": [{"text": "x"}]},
        {"label": "   ", "values": [{"text": "x"}]},
        {"label": "Metals", "values": []},
        {"label": "Metals", "values": [{"text": " "}]},
        {"label": "x" * (MAX_FACT_LABEL_LEN + 1), "values": [{"text": "x"}]},
        {"label": "Metals", "values": [{"text": "x"}], "note": "extra"},
        {"label": "Metals", "values": [{"text": "x", "marks": ["strong"]}]},
    ],
)
def test_a_row_is_a_label_and_values(row: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_facts(row))


@pytest.mark.parametrize(
    "href",
    [
        "javascript:alert(1)",
        "http://insecure.example",
        "//evil.example",
        "/\\evil",
        "mailto:a@b.co",
    ],
)
def test_a_value_link_takes_the_shared_href_rule(href: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_facts(_row("Tags", {"text": "x", "href": href})))


def test_the_bounds_hold() -> None:
    _block.validate_python(_facts(*[_row()] * MAX_FACT_ROWS))
    with pytest.raises(ValidationError):
        _block.validate_python(_facts(*[_row()] * (MAX_FACT_ROWS + 1)))
    many = [{"text": "v"}] * (MAX_FACT_VALUES + 1)
    with pytest.raises(ValidationError):
        _block.validate_python(_facts(_row("Tags", *many)))


def test_an_author_may_place_it() -> None:
    assert content_demands({"blocks": [_facts(_row())]}) == []


@pytest.mark.asyncio
async def test_an_author_saves_one_and_reads_it_back(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    client = await make_role_client(db_session, "author", "facts-author@example.test")
    block = _facts(
        _row("Metals", {"text": "Gold", "href": "/tags/gold"}, {"text": "Silver"}),
        _row("Stones", {"text": "Sapphire"}),
    )
    async with client:
        created = await client.post("/api/pages", json={"slug": "facts-author", "title": "T"})
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/facts-author",
            json={
                "title": "T",
                "html": "",
                "js": "",
                "scss": "",
                "content_mode": "blocks",
                "blocks": [block],
            },
        )
        assert resp.status_code == 200, resp.text
        read = await client.get("/api/pages/facts-author?preview=1")
    assert read.json()["blocks"] == [
        {
            "type": "facts",
            "rows": [
                {
                    "label": "Metals",
                    "values": [{"text": "Gold", "href": "/tags/gold"}, {"text": "Silver"}],
                },
                {"label": "Stones", "values": [{"text": "Sapphire"}]},
            ],
        }
    ]
