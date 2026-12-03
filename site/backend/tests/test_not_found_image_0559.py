"""BACKLOG-0559 — the 404 page's picture is a site setting: a library image or nothing."""

from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.media_referrers import core_index
from core.portability.export import CLI_OPERATOR, build_export
from tests.test_media_alias_0511 import _media


@pytest.mark.asyncio
async def test_the_404_picture_round_trips_exports_is_referenced_and_clears(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    assert (await admin_client.get("/api/site-settings")).json()["not_found_media_id"] is None
    r = await admin_client.put("/api/site-settings", json={"not_found_media_id": str(row.id)})
    assert r.status_code == 200, r.text
    async with anon_client as c:  # the public read carries it, for the 404 to render
        assert (await c.get("/api/site-settings")).json()["not_found_media_id"] == str(row.id)
    assert (await build_export(db_session, caller_role=CLI_OPERATOR))["content"]["site_settings"][
        "not_found_media_id"
    ] == str(row.id)
    # The library knows the 404 uses it, so it cannot be deleted from under the page.
    assert str(row.id) in await core_index(db_session)
    await admin_client.put("/api/site-settings", json={"site_title": "T"})
    assert (await admin_client.get("/api/site-settings")).json()["not_found_media_id"] == str(
        row.id
    )
    cleared = await admin_client.put("/api/site-settings", json={"not_found_media_id": ""})
    assert cleared.json()["not_found_media_id"] is None


@pytest.mark.parametrize("bad", ["not-a-uuid", 'x");}body{color:red', str(uuid.UUID(int=7))])
@pytest.mark.asyncio
async def test_a_404_picture_that_is_not_a_library_image_is_refused(
    admin_client: httpx.AsyncClient, bad: str
) -> None:
    r = await admin_client.put("/api/site-settings", json={"not_found_media_id": bad})
    assert r.status_code == 422, r.text
