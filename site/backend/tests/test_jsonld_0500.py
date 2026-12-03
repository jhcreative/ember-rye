"""BACKLOG-0500 — the backend half: ProfilePage and Service in `pages.structured_data`, and an
Organization that can say where it serves without an address.

Done-when, backend half:
  3. `structured_data` accepts `ProfilePage` (about a Person: the fields `Person` already holds)
     and `Service` (name, description, `area_served`, and whether the site's provider is an
     Organization or a Person); both round-trip through the pages API, so the Workbench can set
     them; `Person` is unchanged.
  4. site settings take `area_served` (e.g. "Worldwide"), cleared by a blank, and it travels in
     the export. (Leaving out `address` and `telephone` when empty is the emitter's, and tested
     in app/lib/jsonld/jsonld-0500.test.ts.)
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import SITE_SETTINGS_COLUMNS
from models import Page
from schemas.structured_data import StructuredData

_ADAPTER: TypeAdapter[StructuredData] = TypeAdapter(StructuredData)

PROFILE = {
    "type": "ProfilePage",
    "name": "Heather Reilly Hiemstra",
    "job_title": "Metalsmith",
    "same_as": ["https://www.instagram.com/heatherreilly"],
}
SERVICE = {
    "type": "Service",
    "name": "Custom jewelry",
    "description": "A ring, a pendant or a chain made to order from your own story.",
    "area_served": "Worldwide",
}


# ---- 3. the allow-list ------------------------------------------------------------------


def test_profile_page_holds_the_person_fields() -> None:
    v = _ADAPTER.validate_python(PROFILE)
    assert v.type == "ProfilePage"
    assert v.model_dump(mode="json") == {**PROFILE, "image_media_id": None}


def test_service_defaults_its_provider_to_the_organization() -> None:
    v = _ADAPTER.validate_python(SERVICE)
    assert v.model_dump(mode="json") == {**SERVICE, "provider": "Organization"}
    person = _ADAPTER.validate_python({**SERVICE, "provider": "Person"})
    assert person.model_dump(mode="json")["provider"] == "Person"


def test_a_service_needs_a_name_and_nothing_else() -> None:
    only = _ADAPTER.validate_python({"type": "Service", "name": "Repairs"})
    assert only.model_dump(mode="json") == {
        "type": "Service",
        "name": "Repairs",
        "description": None,
        "area_served": None,
        "provider": "Organization",
    }
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python({"type": "Service", "name": "  "})


@pytest.mark.parametrize(
    "bad",
    [
        {**SERVICE, "provider": "LocalBusiness"},
        {**SERVICE, "price": "100"},
        {**SERVICE, "description": "x" * 1001},
        {**SERVICE, "area_served": "x" * 201},
        {**PROFILE, "same_as": ["http://insecure.example"]},
        {"type": "Event", "name": "Not yet"},
    ],
)
def test_the_allow_list_stays_closed(bad: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        _ADAPTER.validate_python(bad)


def test_person_is_unchanged() -> None:
    p: dict[str, object] = {"type": "Person", "name": "Heather", "job_title": None, "same_as": []}
    assert _ADAPTER.validate_python(p).model_dump(mode="json") == {**p, "image_media_id": None}


# ---- 3. the router edge (what the Workbench saves through) ------------------------------


def _body(**over: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "About", "html": "", "js": "", "scss": ""}
    body.update(over)
    return body


@pytest.mark.asyncio
async def test_profile_page_and_service_round_trip_through_the_pages_api(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    db_session.add(
        Page(
            id=uuid.uuid4(),
            slug="about",
            title="About",
            html="",
            js="",
            scss="",
            sort_order=1,
            is_home=False,
            status="published",
        )
    )
    await db_session.commit()
    async with admin_client as client:
        put = await client.put("/api/pages/about", json=_body(structured_data=PROFILE))
        assert put.status_code == 200, put.text
        assert put.json()["structured_data"] == {**PROFILE, "image_media_id": None}
        got = await client.get("/api/pages/about")
        assert got.json()["structured_data"]["type"] == "ProfilePage"

        put = await client.put("/api/pages/about", json=_body(structured_data=SERVICE))
        assert put.status_code == 200, put.text
        assert put.json()["structured_data"] == {**SERVICE, "provider": "Organization"}

        bad = await client.put(
            "/api/pages/about", json=_body(structured_data={**SERVICE, "type": "Product"})
        )
        assert bad.status_code == 422, bad.text


# ---- 4. the Organization's area served --------------------------------------------------


@pytest.mark.asyncio
async def test_site_settings_take_area_served(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        put = await client.put("/api/site-settings", json={"area_served": "Worldwide"})
        assert put.status_code == 200, put.text
        assert put.json()["area_served"] == "Worldwide"
        cleared = await client.put("/api/site-settings", json={"area_served": "  "})
        assert cleared.json()["area_served"] is None


def test_area_served_is_an_export_column() -> None:
    # The value round trip is test_portability_import.py::test_card_aspect_and_area_served_travel.
    assert "area_served" in SITE_SETTINGS_COLUMNS
