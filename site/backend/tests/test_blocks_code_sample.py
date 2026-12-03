"""BACKLOG-0417 — the code-sample block: schema, union, privilege, and the stored round trip.

The render (every character escaped inside <pre><code>) is the frontend's and is pinned in
`code-sample-render.test.ts`; here the edge: what is accepted, what is refused with a 422
rather than a 500, who may place one, and that the code comes back byte for byte.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.content_privilege import CODE_SAMPLE_BLOCK_TYPE, content_demands, unmet_demand
from schemas.blocks import PageBlock
from schemas.text_blocks import (
    MAX_CODE_CAPTION_LEN,
    MAX_CODE_LANGUAGE_LEN,
    MAX_CODE_SAMPLE_LEN,
    CodeSampleBlock,
)
from tests.conftest import make_role_client

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)

# Whitespace that matters (indentation, a tab, a blank line, a trailing space) and every
# character an HTML renderer must escape. Stored and returned verbatim.
_CODE = (
    "function greet(name) {\n"
    "\tif (!name) return '<nobody>';\n"
    "\n"
    '  return `Hello, ${name} & "friends"</pre></code><script>alert(1)</script>`; \n'
    "}\n"
)


def _sample(**over: Any) -> dict[str, Any]:
    return {"type": "code_sample", "code": _CODE, **over}


# ── the schema ─────────────────────────────────────────────────────────────────────────────


def test_a_code_sample_routes_through_the_page_block_union() -> None:
    b = _block.validate_python(_sample(language="JavaScript", caption="The helper"))
    assert isinstance(b, CodeSampleBlock)
    assert b.code == _CODE  # verbatim: no trim, no newline normalisation
    assert (b.language, b.caption) == ("JavaScript", "The helper")


def test_the_discriminator_the_gate_reads_is_the_schemas_own() -> None:
    assert CODE_SAMPLE_BLOCK_TYPE == "code_sample"


@pytest.mark.parametrize("code", ["", "   ", "\n\t\n"])
def test_blank_code_is_refused(code: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_sample(code=code))


def test_a_nul_is_a_422_not_a_500() -> None:
    # Postgres jsonb cannot store \u0000; the edge names it instead of the database failing.
    with pytest.raises(ValidationError, match="NUL"):
        _block.validate_python(_sample(code="a\x00b"))


def test_the_bounds_hold() -> None:
    _block.validate_python(_sample(code="x" * MAX_CODE_SAMPLE_LEN))
    with pytest.raises(ValidationError):
        _block.validate_python(_sample(code="x" * (MAX_CODE_SAMPLE_LEN + 1)))
    with pytest.raises(ValidationError):
        _block.validate_python(_sample(language="x" * (MAX_CODE_LANGUAGE_LEN + 1)))
    with pytest.raises(ValidationError):
        _block.validate_python(_sample(caption="x" * (MAX_CODE_CAPTION_LEN + 1)))


def test_a_blank_label_is_no_label() -> None:
    b = _block.validate_python(_sample(language="  ", caption=""))
    assert isinstance(b, CodeSampleBlock)
    assert (b.language, b.caption) == (None, None)


def test_an_unknown_field_is_refused() -> None:
    # extra="forbid": no `html`, no `highlight`, nothing the renderer would have to trust.
    with pytest.raises(ValidationError):
        _block.validate_python(_sample(html="<b>x</b>"))


# ── who may place one (author-tier since v1.1.1; editor-tier in v1.1.0) ─────────────────────


def test_a_code_sample_demands_no_tier() -> None:
    # John, 2026-10-17: "open code sample to authors". Escaped text, nothing runs.
    payload = {"blocks": [{"type": "section"}, _sample(language="Python", caption="A helper")]}
    assert content_demands(payload) == []
    for role in ("author", "editor", "admin", "agency"):
        assert unmet_demand(payload, role) is None


def test_a_code_block_beside_a_sample_is_still_editor_tier() -> None:
    # Opening the sample must not open its neighbour: a Code block still demands editor.
    payload = {"blocks": [_sample(), {"type": "code", "html": "<b>x</b>", "scss": "", "js": ""}]}
    assert unmet_demand(payload, "author") is not None
    assert unmet_demand(payload, "editor") is None


def _put_body(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "title": "T",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": blocks,
    }


@pytest.mark.asyncio
async def test_an_author_places_a_code_sample(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    client = await make_role_client(db_session, "author", "cs-author@example.test")
    async with client:
        created = await client.post("/api/pages", json={"slug": "cs-author", "title": "T"})
        assert created.status_code == 201
        resp = await client.put("/api/pages/cs-author", json=_put_body([_sample()]))
        assert resp.status_code == 200, resp.text
        read = await client.get("/api/pages/cs-author?preview=1")
    assert read.json()["blocks"][0]["code"] == _CODE


@pytest.mark.asyncio
async def test_an_editor_places_one_and_gets_the_code_back_byte_for_byte(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    client = await make_role_client(db_session, "editor", "cs-editor@example.test")
    async with client:
        created = await client.post("/api/pages", json={"slug": "cs-editor", "title": "T"})
        assert created.status_code == 201
        resp = await client.put(
            "/api/pages/cs-editor",
            json=_put_body([_sample(language="JavaScript", caption="The helper")]),
        )
        assert resp.status_code == 200, resp.text
        read = await client.get("/api/pages/cs-editor?preview=1")
    stored = read.json()["blocks"][0]
    assert stored == {
        "type": "code_sample",
        "code": _CODE,
        "language": "JavaScript",
        "caption": "The helper",
    }


@pytest.mark.parametrize("field", ["language", "caption"])
def test_nul_in_label_or_caption_is_a_422_not_a_failed_save(field: str) -> None:
    # PR #266 review (Orly, Low): `code` already refused NUL; its label and caption now match it.
    with pytest.raises(ValidationError):
        CodeSampleBlock.model_validate({"type": "code_sample", "code": "x = 1", field: "a\x00b"})

