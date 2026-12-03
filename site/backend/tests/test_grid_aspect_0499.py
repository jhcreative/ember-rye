"""BACKLOG-0499 — an aspect option on image grids and on a pillar's child cards.

Done-when, backend half:
  1. a gallery binding takes `aspect` (4:3, 4:5, 1:1, 16:9; null reads as 4:3);
  2. a page takes `card_aspect` for its child cards (null reads as 4:3);
  3. the server crops to the chosen aspect: `ar=16x9` is a real 16:9 rendition, not the
     silent uncropped fall-through an unlisted aspect gets;
  4. nothing stored before 0499 changes: a binding without the key and a page without the
     column value both read null, which the renderer draws as 4:3.
"""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import cast

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

import routers.media as media_router
from core.portability.export import CLI_OPERATOR, PAGE_COLUMNS, write_export
from core.portability.importer import apply_import
from models import Page
from schemas.galleries import GalleryBinding
from tests.test_media_crop import _FakeMedia, _FakeSession, _FakeStorage, _jpeg

# ---- 1. the gallery binding ----------------------------------------------------------


def test_a_binding_without_aspect_reads_null_which_renders_four_by_three() -> None:
    assert GalleryBinding(name="g").aspect is None


@pytest.mark.parametrize("aspect", ["4:3", "4:5", "1:1", "16:9"])
def test_a_binding_takes_each_aspect(aspect: str) -> None:
    assert GalleryBinding.model_validate({"name": "g", "aspect": aspect}).aspect == aspect


@pytest.mark.parametrize("bad", ["3:2", "4x5", "9:16", ""])
def test_a_binding_refuses_any_other_aspect(bad: str) -> None:
    with pytest.raises(ValidationError):
        GalleryBinding.model_validate({"name": "g", "aspect": bad})


# ---- 3. the crop ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_sixteen_by_nine_crop_is_a_real_crop(monkeypatch: pytest.MonkeyPatch) -> None:
    """Decoded from the served bytes, as test_card_crop_is_landscape_four_by_three does for
    4x3: an aspect missing from CROP_ASPECTS serves a 200 with the UNCROPPED image, so only
    the rendition's own pixel ratio proves the crop."""
    assert "16x9" in media_router.CROP_ASPECTS
    mid = uuid.uuid4()
    source_key = f"media/{mid}.jpg"
    storage = _FakeStorage(source_key, _jpeg(1200, 1200))
    import core.serving as serving

    media_router._variant_locks.clear()
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    await media_router.serve_media(
        filename=f"{mid}.jpg",
        w=900,
        ar="16x9",
        fx=0.5,
        fy=0.5,
        accept="",
        session=cast(AsyncSession, _FakeSession(_FakeMedia(source_key, "image/jpeg"))),
    )
    cropped = Image.open(storage.open(f"{source_key}@900-16x9-0.5-0.5.webp"))
    assert abs(cropped.width / cropped.height - 16 / 9) < 0.02


# ---- 2 and 4. the pillar's card aspect ------------------------------------------------


def _update_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {"title": "Films", "html": "", "js": "", "scss": ""}
    body.update(overrides)
    return body


@pytest.mark.asyncio
async def test_a_page_round_trips_its_card_aspect(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    db_session.add(
        Page(
            id=uuid.uuid4(),
            slug="films",
            title="Films",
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
        before = await client.get("/api/pages/films")
        assert before.status_code == 200, before.text
        assert before.json()["card_aspect"] is None  # 4: an existing page is untouched

        put = await client.put("/api/pages/films", json=_update_body(card_aspect="16:9"))
        assert put.status_code == 200, put.text
        assert put.json()["card_aspect"] == "16:9"

        untouched = await client.put("/api/pages/films", json=_update_body(title="Film"))
        assert untouched.json()["card_aspect"] == "16:9"  # omitted leaves it

        bad = await client.put("/api/pages/films", json=_update_body(card_aspect="3:2"))
        assert bad.status_code == 422, bad.text

        cleared = await client.put("/api/pages/films", json=_update_body(card_aspect=None))
        assert cleared.json()["card_aspect"] is None


def test_the_card_aspect_is_an_export_column() -> None:
    # The value round trip is test_portability_import.py::test_card_aspect_and_area_served_travel.
    assert "card_aspect" in PAGE_COLUMNS


@pytest.mark.asyncio
async def test_an_imported_unknown_card_aspect_reads_null(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    tmp_path: Path,
) -> None:
    """v1.1.6 review m-2: an export edited by hand, or from a later Tailor with a fifth aspect,
    carries `card_aspect: "3:2"`. The import writes it (the importer is generic), and the page
    read must take it as null (4:3), the way `variant_of` reads an unknown feature variant,
    never answer a response-validation 500."""
    db_session.add(Page(slug="films", title="Films", status="published", card_aspect="16:9"))
    await db_session.commit()
    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    for row in export["content"]["pages"]:
        if row["slug"] == "films":
            row["card_aspect"] = "3:2"
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()

    async with admin_client as client:
        read = await client.get("/api/pages/films")
    assert read.status_code == 200, read.text
    assert read.json()["card_aspect"] is None
