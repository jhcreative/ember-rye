"""BACKLOG-0554 — section headings may be set left. NULL is every site today (centred)."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, build_export
from tests.conftest import make_role_client


@pytest.mark.asyncio
async def test_heading_align_is_set_kept_cleared_and_exported(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0554@example.test")
    async with admin as client:
        assert (await client.get("/api/site-settings")).json()["heading_align"] is None
        put = await client.put("/api/site-settings", json={"heading_align": "left"})
        assert put.status_code == 200, put.text
        assert (await client.get("/api/site-settings")).json()["heading_align"] == "left"
        assert (await build_export(db_session, caller_role=CLI_OPERATOR))["content"][
            "site_settings"
        ]["heading_align"] == "left"
        await client.put("/api/site-settings", json={"site_title": "Ember & Rye"})
        assert (await client.get("/api/site-settings")).json()["heading_align"] == "left"
        await client.put("/api/site-settings", json={"heading_align": ""})
        assert (await client.get("/api/site-settings")).json()["heading_align"] is None
        for bad in ("right", "center", "left;}x{", 1):
            res = await client.put("/api/site-settings", json={"heading_align": bad})
            assert res.status_code == 422, bad


def test_an_import_clears_an_unknown_heading_align() -> None:
    from core.portability.import_records import clean_wordmark

    assert clean_wordmark({"heading_align": "right"})["heading_align"] is None
    assert clean_wordmark({"heading_align": "left"})["heading_align"] == "left"
