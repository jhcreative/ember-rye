"""Page-level structured data — a page's own schema.org entity (BACKLOG-0149).

AC-0149.1  the schema is a closed allow-list: `type` is an enum, unknown keys are
           refused, `same_as` is https-only and bounded, `image_media_id` is a UUID
AC-0149.2  round-trips through the pages API; omitted leaves it untouched; explicit null
           clears (the same partial-save idiom as hero_text)
AC-0149.3  travels in the export (PAGE_COLUMNS) so a rebuild keeps it
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.portability.export import PAGE_COLUMNS
from models import Page
from schemas.structured_data import PersonStructuredData

PERSON = {
    "type": "Person",
    "name": "Heather Reilly Hiemstra",
    "job_title": "Founder, Rockstar Blends",
    "same_as": ["https://www.instagram.com/rockstarblends", "https://genxhitsmenopause.com"],
}


def _update_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "T", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


async def _seed(db_session: AsyncSession, **over: object) -> Page:
    base: dict[str, object] = {
        "id": uuid.uuid4(),
        "slug": "speaker",
        "title": "Speaker",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "sort_order": 1,
        "is_home": False,
        "status": "draft",
    }
    base.update(over)
    page = Page(**base)
    db_session.add(page)
    await db_session.commit()
    return page


# ---- AC-0149.1 the allow-list ------------------------------------------------


def test_ac_0149_1_type_is_a_closed_enum() -> None:
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "type": "Thing"})


def test_ac_0149_1_unknown_keys_are_refused() -> None:
    """No JSON-LD passthrough: `@context`, `url`, `knowsAbout` … are not fields until
    someone adds them deliberately."""
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "url": "https://x.example"})
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "@context": "https://schema.org"})


@pytest.mark.parametrize(
    "bad",
    [
        "http://insecure.example",
        "javascript:alert(1)",
        "data:text/html,hi",
        "https://x.example/<script>",
        "https://" + "a" * 500,
    ],
)
def test_ac_0149_1_same_as_is_https_only(bad: str) -> None:
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "same_as": [bad]})


def test_ac_0149_1_same_as_is_bounded_and_name_required() -> None:
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate(
            {**PERSON, "same_as": [f"https://p{i}.example" for i in range(11)]}
        )
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "name": "   "})
    with pytest.raises(ValidationError):
        PersonStructuredData.model_validate({**PERSON, "image_media_id": "../etc/passwd"})
    upper = str(uuid.uuid4()).upper()
    ok = PersonStructuredData.model_validate({**PERSON, "image_media_id": upper})
    assert ok.image_media_id == upper.lower()


# ---- AC-0149.2 the router edge -----------------------------------------------


@pytest.mark.asyncio
async def test_ac_0149_2_round_trips_and_partial_save_semantics(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _seed(db_session)
    async with admin_client as client:
        put = await client.put("/api/pages/speaker", json=_update_body(structured_data=PERSON))
        assert put.status_code == 200, put.text
        assert put.json()["structured_data"] == {**PERSON, "image_media_id": None}

        untouched = await client.put("/api/pages/speaker", json=_update_body(title="Renamed"))
        assert untouched.status_code == 200, untouched.text
        assert untouched.json()["structured_data"]["name"] == PERSON["name"]

        bad = await client.put(
            "/api/pages/speaker",
            json=_update_body(structured_data={**PERSON, "same_as": ["javascript:alert(1)"]}),
        )
        assert bad.status_code == 422, bad.text

        cleared = await client.put("/api/pages/speaker", json=_update_body(structured_data=None))
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["structured_data"] is None


@pytest.mark.asyncio
async def test_ac_0149_2_create_accepts_it(
    admin_client: httpx.AsyncClient, seed_home: Page
) -> None:
    async with admin_client as client:
        resp = await client.post(
            "/api/pages", json={"title": "Bio", "slug": "bio", "structured_data": PERSON}
        )
    assert resp.status_code == 201, resp.text
    assert resp.json()["structured_data"]["type"] == "Person"


# ---- AC-0149.3 portability -------------------------------------------------------


def test_ac_0149_3_travels_in_the_export() -> None:
    assert "structured_data" in PAGE_COLUMNS
