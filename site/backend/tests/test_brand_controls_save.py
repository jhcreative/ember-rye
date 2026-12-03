"""The Brand tab's look controls save their columns, and Standard saves NULL.

Closes 0546 #10, 0549 #4, 0554 #4 and 0559 #7, with 0577's two. Each case is the exact body the
Workbench form's `toPayload` builds for one option (asserted on the client by
`app/lib/brand-controls-save.test.ts`, the twin of this list); here it is PUT and the COLUMN is read
back from the database, not the response. Every case starts from a set value, so a Standard that
saved nothing would leave it standing and fail.
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from models.site_settings import SiteSettings
from tests.test_media_alias_0511 import _media

PICTURE = "picture"  # replaced by a real library image's id in the test

# [form key, the body the option sends, the column afterwards]; mirrors the client's CASES.
CASES: list[tuple[str, Any, Any]] = [
    ("hero_scrim_shape", "", None),  # Whole photo (Standard)
    ("hero_scrim_shape", "gradient", "gradient"),
    ("hero_scrim_strength", None, None),  # Standard
    ("hero_scrim_strength", 50, 50),
    ("hero_scrim_strength", 80, 80),
    ("hero_column_title", None, None),  # Shown (Standard)
    ("hero_column_title", False, False),
    ("drop_cap", None, None),  # On (Standard)
    ("drop_cap", False, False),
    ("heading_align", "", None),  # Centred (Standard)
    ("heading_align", "left", "left"),
    ("not_found_media_id", "", None),  # no picture (Standard)
    ("not_found_media_id", PICTURE, PICTURE),
    ("link_color", "", None),  # Blue (Standard)
    ("link_color", "brand", "brand"),
    ("blog_lead_card", None, None),  # Off (Standard)
    ("blog_lead_card", True, True),
]

# A value that is NOT the case's outcome, set first, so the save has to change the column.
_OTHER = {
    "hero_scrim_shape": ("gradient", "full"),
    "hero_scrim_strength": (70, 40),
    "hero_column_title": (False, True),
    "drop_cap": (False, True),
    "heading_align": ("left", None),
    "not_found_media_id": (PICTURE, None),
    "link_color": ("brand", None),
    "blog_lead_card": (True, False),
}


@pytest.mark.parametrize(("key", "sent", "stored"), CASES)
@pytest.mark.asyncio
async def test_each_option_saves_its_column(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    key: str,
    sent: Any,
    stored: Any,
) -> None:
    picture = str((await _media(db_session)).id)
    sent, stored = (picture if v == PICTURE else v for v in (sent, stored))
    first, alt = (picture if v == PICTURE else v for v in _OTHER[key])
    start = alt if first == stored else first
    if start is not None:
        res = await admin_client.put("/api/site-settings", json={key: start})
        assert res.status_code == 200, res.text

    res = await admin_client.put("/api/site-settings", json={key: sent})
    assert res.status_code == 200, res.text
    db_session.expire_all()
    row = await db_session.get(SiteSettings, 1)
    assert row is not None
    assert getattr(row, key) == stored
