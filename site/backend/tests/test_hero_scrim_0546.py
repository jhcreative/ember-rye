"""BACKLOG-0546 — the image hero's scrim is site_settings DATA: a shape and a strength.

Both NULL is every site today (the full 70% wash of the brand primary), and root.tsx emits nothing
for them, so an existing site renders byte-for-byte as before. Both values land in an inline
<style>, so the API's shape check is the injection defence: a closed enum and a bounded integer.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, build_export
from tests.conftest import make_role_client


@pytest.mark.asyncio
async def test_the_scrim_is_set_read_kept_cleared_and_exported(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    tmp_path: Path,
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0546@example.test")
    async with admin as client:
        fresh = (await client.get("/api/site-settings")).json()
        assert fresh["hero_scrim_shape"] is None and fresh["hero_scrim_strength"] is None, (
            "unset on every existing site: today's full wash (PP-8)"
        )

        put = await client.put(
            "/api/site-settings", json={"hero_scrim_shape": "gradient", "hero_scrim_strength": 60}
        )
        assert put.status_code == 200, put.text
        read = (await client.get("/api/site-settings")).json()
        assert read["hero_scrim_shape"] == "gradient" and read["hero_scrim_strength"] == 60

        content = (await build_export(db_session, caller_role=CLI_OPERATOR))["content"][
            "site_settings"
        ]
        assert content["hero_scrim_shape"] == "gradient" and content["hero_scrim_strength"] == 60, (
            "it travels, so a rebuild keeps the client's hero"
        )

        # A PUT that does not send them leaves them alone (the Site tab's partial autosaves).
        await client.put("/api/site-settings", json={"site_title": "Ember & Rye"})
        assert (await client.get("/api/site-settings")).json()["hero_scrim_shape"] == "gradient"

        # A brand-colour save leaves them alone too: they sit beside the palette, not in it.
        await client.put("/api/site-settings", json={"brand_primary": "#1F2E4D"})
        assert (await client.get("/api/site-settings")).json()["hero_scrim_strength"] == 60

        # "" and null clear: back to today's full wash.
        await client.put(
            "/api/site-settings", json={"hero_scrim_shape": "", "hero_scrim_strength": None}
        )
        cleared = (await client.get("/api/site-settings")).json()
        assert cleared["hero_scrim_shape"] is None and cleared["hero_scrim_strength"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"hero_scrim_shape": "radial"},
        {"hero_scrim_shape": "full;}body{display:none"},
        {"hero_scrim_strength": 91},
        {"hero_scrim_strength": -1},
        {"hero_scrim_strength": "60"},
        {"hero_scrim_strength": "60%;color:red"},
        {"hero_scrim_strength": 60.5},
        {"hero_scrim_strength": True},
    ],
)
async def test_anything_outside_the_two_shapes_is_a_422(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    body: dict[str, object],
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0546-bad@example.test")
    async with admin as client:
        assert (await client.put("/api/site-settings", json=body)).status_code == 422


@pytest.mark.parametrize(
    ("shape", "strength"),
    [("radial", 60), ("gradient", 95), ("x}y{", "60%"), (None, True), ("full", 12.5)],
)
def test_an_import_clears_a_scrim_value_the_api_would_refuse(
    shape: object, strength: object
) -> None:
    """An import writes site_settings straight from the export; a value the API would refuse must
    not import and then 500 every read of the settings (the 0101 precedent)."""
    from core.portability.import_records import clean_wordmark

    out = clean_wordmark(
        {"site_title": "Ember", "hero_scrim_shape": shape, "hero_scrim_strength": strength}
    )
    assert out["site_title"] == "Ember"
    assert out["hero_scrim_shape"] in (None, "full", "gradient")
    assert out["hero_scrim_strength"] is None or 0 <= out["hero_scrim_strength"] <= 90
    good = clean_wordmark({"hero_scrim_shape": "gradient", "hero_scrim_strength": 60})
    assert good == {"hero_scrim_shape": "gradient", "hero_scrim_strength": 60}


@pytest.mark.asyncio
async def test_the_column_title_switch_is_set_kept_cleared_and_exported(
    db_session: AsyncSession,
    _override_get_session_dep: None,
) -> None:
    """The second image-hero setting: NULL is every site today (the in-column title shown)."""
    admin = await make_role_client(db_session, "admin", "admin-0546-title@example.test")
    async with admin as client:
        assert (await client.get("/api/site-settings")).json()["hero_column_title"] is None
        put = await client.put("/api/site-settings", json={"hero_column_title": False})
        assert put.status_code == 200, put.text
        assert (await client.get("/api/site-settings")).json()["hero_column_title"] is False
        content = (await build_export(db_session, caller_role=CLI_OPERATOR))["content"][
            "site_settings"
        ]
        assert content["hero_column_title"] is False
        await client.put("/api/site-settings", json={"site_title": "Ember & Rye"})
        assert (await client.get("/api/site-settings")).json()["hero_column_title"] is False
        await client.put("/api/site-settings", json={"hero_column_title": None})
        assert (await client.get("/api/site-settings")).json()["hero_column_title"] is None
        for bad in ("false", 0, "no"):
            res = await client.put("/api/site-settings", json={"hero_column_title": bad})
            assert res.status_code == 422, bad


def test_an_import_clears_a_column_title_that_is_not_a_boolean() -> None:
    from core.portability.import_records import clean_wordmark

    assert clean_wordmark({"hero_column_title": "false"})["hero_column_title"] is None
    assert clean_wordmark({"hero_column_title": False})["hero_column_title"] is False
