"""BACKLOG-0577 — link colour and the blog lead card are site settings (John, 2026-12-02).

Unset is the look every site had before v1.1.10: the accessible blue link and no lead card. Both
are set, kept by an unrelated save, cleared, refused when malformed, and carried through a real
export and import.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, build_export, write_export
from core.portability.importer import apply_import
from models.site_settings import SiteSettings
from tests.conftest import make_role_client

URL = "/api/site-settings"


@pytest.mark.asyncio
async def test_both_are_unset_by_default_then_set_kept_cleared_and_refused(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0577@example.test")
    async with admin as client:
        got = (await client.get(URL)).json()
        assert (got["link_color"], got["blog_lead_card"]) == (None, None)  # today's look

        put = await client.put(URL, json={"link_color": "brand", "blog_lead_card": True})
        assert put.status_code == 200, put.text
        got = (await client.get(URL)).json()
        assert (got["link_color"], got["blog_lead_card"]) == ("brand", True)

        await client.put(URL, json={"site_title": "Ember & Rye"})  # an unrelated save keeps them
        got = (await client.get(URL)).json()
        assert (got["link_color"], got["blog_lead_card"]) == ("brand", True)

        await client.put(URL, json={"link_color": "", "blog_lead_card": None})
        got = (await client.get(URL)).json()
        assert (got["link_color"], got["blog_lead_card"]) == (None, None)

        for bad in ("blue", "#ff0000", "brand;}x{", 1):
            res = await client.put(URL, json={"link_color": bad})
            assert res.status_code == 422, bad
        for bad in ("true", 1, "on"):
            res = await client.put(URL, json={"blog_lead_card": bad})
            assert res.status_code == 422, bad
        # A misspelt key is a 422, never a 200 that saved nothing (extra="forbid", Cesar's nit).
        res = await client.put(URL, json={"link_colour": "brand"})
        assert res.status_code == 422, res.text
        assert (await client.get(URL)).json()["link_color"] is None


@pytest.mark.asyncio
async def test_both_travel_through_export_and_import(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Changed in the database after the export, so the values read back came from the import."""
    db_session.add(SiteSettings(id=1, site_title="Site", link_color="brand", blog_lead_card=True))
    await db_session.commit()
    assert (await build_export(db_session, caller_role=CLI_OPERATOR))["content"]["site_settings"][
        "link_color"
    ] == "brand"

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    row = await db_session.get(SiteSettings, 1)
    assert row is not None
    row.link_color, row.blog_lead_card = None, None
    await db_session.commit()

    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(SiteSettings, 1)
    assert back is not None
    assert (back.link_color, back.blog_lead_card) == ("brand", True)


def test_an_import_clears_a_malformed_value() -> None:
    from core.portability.import_records import clean_wordmark

    assert clean_wordmark({"link_color": "#f00"})["link_color"] is None
    assert clean_wordmark({"link_color": "brand"})["link_color"] == "brand"
    assert clean_wordmark({"blog_lead_card": "yes"})["blog_lead_card"] is None
    assert clean_wordmark({"blog_lead_card": True})["blog_lead_card"] is True
