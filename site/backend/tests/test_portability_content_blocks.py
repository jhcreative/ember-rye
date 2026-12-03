"""BACKLOG-0340 — a page carrying the three new blocks survives export → import → export.

The in-process form of PORT-02's proof (test_portability_import's round trip, extended): write
an export, wipe and import it back, export again, and deep-equal the two with the SAME
`compare_exports.compare` the two-instance round trip uses. Identical means portability carries
`ol`, `table` and `callout` with nothing approximated (PQ-5).
"""

from __future__ import annotations

import importlib.util
import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import, read_export, verify_importable
from models.pages import Page

# The repo's two-instance deep-equal, when this runs in the Tailor repo (a scaffolded instance
# carries its tests but not `tools/`). The strict equality below holds either way.
_TOOLS = Path(__file__).resolve().parents[3] / "tools" / "portability"

_TEXT: dict[str, Any] = {"type": "text", "marks": [], "href": None}


def _t(text: str, **over: Any) -> dict[str, Any]:
    return {**_TEXT, "text": text, **over}


BLOCKS: list[dict[str, Any]] = [
    {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "The toolkit"}]},
        "content": [
            {"type": "p", "inlines": [_t("Intro"), {"type": "cite", "cite_id": "ref-1"}]},
            {"type": "ol", "items": [{"type": "li", "inlines": [_t("Step one", marks=["em"])]}]},
        ],
        "image": None,
        "anchor": "toolkit",  # BACKLOG-0416 AC-6: an author-set anchor survives export → import
        "eyebrow": "Case study · 2024",  # BACKLOG-0421 AC-3: the eyebrow survives it too
        "keep_narrow": False,
    },
    {
        "type": "table",
        "caption": "Options at a glance",
        "columns": ["Option", "Evidence"],
        "row_headers": True,
        "rows": [
            {
                "cells": [
                    {"inlines": [_t("HRT", marks=["strong"])]},
                    {"inlines": [_t("Strong"), {"type": "cite", "cite_id": "ref-2"}]},
                ]
            },
            {"cells": [{"inlines": [_t("CBT", href="/cbt")]}, {"inlines": []}]},
        ],
    },
    {
        "type": "callout",
        "title": "How to use your test results",
        "content": [
            {"type": "p", "inlines": [_t("Three steps")]},
            {
                "type": "ol",
                "items": [
                    {"type": "li", "inlines": [_t("Ask"), {"type": "cite", "cite_id": "ref-1"}]}
                ],
            },
            {"type": "ul", "items": [{"type": "li", "inlines": [_t("Re-test when it matters")]}]},
        ],
    },
    # BACKLOG-0417 — the code survives byte for byte: a tab, a blank line, a trailing space.
    {
        "type": "code_sample",
        "code": "def f(x):\n\treturn '<b>' + x  \n\n",
        "language": "Python",
        "caption": None,
    },
    # BACKLOG-0414 — the small print, with a link and the marker a tool finds it by.
    {
        "type": "smallprint",
        "inlines": [_t("Not medical advice. "), _t("Terms", href="/terms")],
        "marker": "podcast-disclaimer",
    },
    {
        "type": "citations",
        "title": "Sources",
        "citations": [
            {"type": "citation", "cid": "ref-1", "title": "NAMS 2023",
             "url": "https://doi.org/1", "note": None},
            {"type": "citation", "cid": "ref-2", "title": "NICE NG23",
             "url": "https://nice.org.uk/ng23", "note": None},
        ],
    },
]


@pytest.mark.asyncio
async def test_ol_table_and_callout_round_trip_identically(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    page_id = uuid.uuid4()
    db_session.add(
        Page(id=page_id, slug="toolkit", title="Toolkit", status="published",
             content_mode="blocks", blocks=BLOCKS)
    )
    await db_session.commit()

    first = await write_export(db_session, tmp_path / "one", caller_role=CLI_OPERATOR)
    # The importer's own gate validates every block against PageBlock before a write.
    await verify_importable(db_session, first, tmp_path / "one", replace=True)
    await apply_import(db_session, first, tmp_path / "one", replace=True)
    await db_session.commit()
    second = await write_export(db_session, tmp_path / "two", caller_role=CLI_OPERATOR)

    a = read_export(tmp_path / "one")
    b = read_export(tmp_path / "two")
    tool = _TOOLS / "compare_exports.py"
    if tool.is_file():
        spec = importlib.util.spec_from_file_location("compare_exports", tool)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        diffs: list[str] = module.compare(a, b)
        assert diffs == [], "\n".join(diffs)
    # Stricter than compare_exports: everything but the export's own timestamp is equal.
    a.pop("exported_at"), b.pop("exported_at")
    assert a == b

    page = await db_session.get(Page, page_id)
    assert page is not None
    assert [blk["type"] for blk in page.blocks] == [
        "section", "table", "callout", "code_sample", "smallprint", "citations",
    ]
    assert page.blocks == BLOCKS, json.dumps(page.blocks, indent=1)[:2000]
    assert second is not None
