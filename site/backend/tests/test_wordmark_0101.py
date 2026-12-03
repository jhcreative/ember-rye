"""BACKLOG-0101 — a client's wordmark case and tracking are site_settings DATA.

The site layer reaches public routes only (ADR-0076), so a wordmark styled there was wrong on
/login and /workbench, and a hand-edited app.scss was lost by every rebuild. These two columns
are read by root.tsx on every route and travel in the export. Both values land in an inline
<style>, so the API's shape check is the injection defence: a closed enum and a bounded number.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import CLI_OPERATOR, build_export
from tests.conftest import make_role_client


@pytest.mark.asyncio
async def test_the_wordmark_is_set_read_cleared_and_exported(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    tmp_path: Path,
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0101@example.test")
    async with admin as client:
        fresh = (await client.get("/api/site-settings")).json()
        assert fresh["wordmark_case"] is None and fresh["wordmark_tracking_em"] is None, (
            "unset on every existing site: the name renders as typed (PP-8)"
        )

        put = await client.put(
            "/api/site-settings",
            json={"wordmark_case": "uppercase", "wordmark_tracking_em": 0.08000000000000002},
        )
        assert put.status_code == 200, put.text
        read = (await client.get("/api/site-settings")).json()
        assert read["wordmark_case"] == "uppercase"
        assert read["wordmark_tracking_em"] == 0.08, "rounded: no float tail reaches the page"

        export = await build_export(db_session, caller_role=CLI_OPERATOR)
        content = export["content"]["site_settings"]
        assert (
            content["wordmark_case"] == "uppercase" and content["wordmark_tracking_em"] == 0.08
        ), "it travels, so a rebuild keeps the client's mark"

        # A PUT that does not send them leaves them alone (the Site tab's partial autosaves).
        await client.put("/api/site-settings", json={"site_title": "Bloom"})
        assert (await client.get("/api/site-settings")).json()["wordmark_case"] == "uppercase"

        # "" and null clear: back to as typed, the face's own tracking.
        await client.put(
            "/api/site-settings", json={"wordmark_case": "", "wordmark_tracking_em": None}
        )
        cleared = (await client.get("/api/site-settings")).json()
        assert cleared["wordmark_case"] is None and cleared["wordmark_tracking_em"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"wordmark_case": "red}body{display:none"},
        {"wordmark_case": "capitalize"},
        {"wordmark_tracking_em": 1},
        {"wordmark_tracking_em": -0.06},
        {"wordmark_tracking_em": "0.08em;color:red"},
    ],
)
async def test_anything_outside_the_two_shapes_is_a_422(
    db_session: AsyncSession,
    _override_get_session_dep: None,
    body: dict[str, object],
) -> None:
    admin = await make_role_client(db_session, "admin", "admin-0101-bad@example.test")
    async with admin as client:
        assert (await client.put("/api/site-settings", json=body)).status_code == 422


@pytest.mark.parametrize(
    ("case", "tracking"),
    [("capitalize", 0.05), ("uppercase", 9.0), ("red}body{", "0.1em;x"), (None, True)],
)
def test_an_import_clears_a_wordmark_value_outside_the_two_shapes(
    case: object, tracking: object
) -> None:
    """Cesar + Orly DOD-3: an import writes site_settings straight from the export; a value the API
    would refuse must not import and then 500 every read of the settings."""
    from core.portability.import_records import clean_wordmark

    row = {"site_title": "Bloom", "wordmark_case": case, "wordmark_tracking_em": tracking}
    out = clean_wordmark(row)
    assert out["site_title"] == "Bloom"
    assert out["wordmark_case"] in (None, "uppercase", "lowercase")
    assert out["wordmark_tracking_em"] is None or -0.05 <= out["wordmark_tracking_em"] <= 0.30
    good = clean_wordmark({"wordmark_case": "uppercase", "wordmark_tracking_em": 0.08})
    assert good == {"wordmark_case": "uppercase", "wordmark_tracking_em": 0.08}
