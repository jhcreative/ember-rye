"""BACKLOG-0549 — the lead section's drop cap is a site setting. NULL is every site today (on)."""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, build_export
from tests.conftest import make_role_client


@pytest.mark.asyncio
async def test_the_drop_cap_switch_is_set_kept_cleared_and_exported(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0549@example.test")
    async with admin as client:
        assert (await client.get("/api/site-settings")).json()["drop_cap"] is None
        put = await client.put("/api/site-settings", json={"drop_cap": False})
        assert put.status_code == 200, put.text
        assert (await client.get("/api/site-settings")).json()["drop_cap"] is False
        assert (await build_export(db_session, caller_role=CLI_OPERATOR))["content"][
            "site_settings"
        ]["drop_cap"] is False
        await client.put("/api/site-settings", json={"site_title": "Ember & Rye"})
        assert (await client.get("/api/site-settings")).json()["drop_cap"] is False
        await client.put("/api/site-settings", json={"drop_cap": None})
        assert (await client.get("/api/site-settings")).json()["drop_cap"] is None
        for bad in ("false", 0, "off"):
            res = await client.put("/api/site-settings", json={"drop_cap": bad})
            assert res.status_code == 422, bad


def test_an_import_clears_a_drop_cap_that_is_not_a_boolean() -> None:
    from core.portability.import_records import clean_wordmark

    assert clean_wordmark({"drop_cap": "no"})["drop_cap"] is None
    assert clean_wordmark({"drop_cap": False})["drop_cap"] is False
