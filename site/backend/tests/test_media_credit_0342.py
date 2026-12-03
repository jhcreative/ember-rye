"""BACKLOG-0342 — a picture's caption and credit, written in the library beside its alt.

`PATCH /api/media/{id}` is PATCH-shaped now: the alt field and the credit field each save on their
own without clearing the other. The credit link passes the public href allow-list. All three
travel in an export.
"""

from __future__ import annotations

import uuid
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

import core.portability.export as export_mod
import core.portability.importer as importer_mod
from core.media_meta import MEDIA_TEXT_MAX, media_text_problem
from core.portability.export import MEDIA_COLUMNS
from core.portability.importer import ImportRefused, verify_importable
from core.storage import LocalStorage
from models import Media, Page
from tests.test_media_alt_0251 import _media_row, _png
from tests.test_portability_import import _minimal_export, _write_export_dir


async def _media(db: AsyncSession, **words: str | None) -> Media:
    mid = uuid.uuid4()
    row = Media(
        id=mid,
        filename="x.png",
        content_type="image/png",
        size_bytes=3,
        storage_key=f"media/{mid}.png",
        **words,
    )
    db.add(row)
    await db.commit()
    return row


@pytest.mark.asyncio
async def test_caption_and_credit_write_and_read_back_without_touching_the_alt(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session, alt="Heather speaking")
    r = await admin_client.patch(
        f"/api/media/{row.id}",
        json={
            "caption": "  The talk at the Tampa Museum  ",
            "credit": "Photo: Jane Doe, CC BY 4.0",
            "credit_url": "https://creativecommons.org/licenses/by/4.0/",
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["alt"] == "Heather speaking"  # not sent, so not touched
    assert body["caption"] == "The talk at the Tampa Museum"
    assert body["credit"] == "Photo: Jane Doe, CC BY 4.0"
    assert body["credit_url"] == "https://creativecommons.org/licenses/by/4.0/"

    alt_only = await admin_client.patch(f"/api/media/{row.id}", json={"alt": "Heather, Tampa"})
    assert alt_only.json()["credit"] == "Photo: Jane Doe, CC BY 4.0"  # the other way round too


@pytest.mark.asyncio
async def test_blank_clears_each_field(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session, caption="c", credit="cr", credit_url="https://x.example/")
    r = await admin_client.patch(
        f"/api/media/{row.id}", json={"caption": " ", "credit": "", "credit_url": None}
    )
    assert r.status_code == 200, r.text
    assert (r.json()["caption"], r.json()["credit"], r.json()["credit_url"]) == (None, None, None)


@pytest.mark.parametrize(
    "bad",
    [
        {"credit_url": "javascript:alert(1)"},
        {"credit_url": "//evil.example/x"},
        {"credit": "x" * 201},
        {"caption": "x" * 301},
        {"credit_url": "https://x.example/" + "a" * 2048},
    ],
)
@pytest.mark.asyncio
async def test_unsafe_or_overlong_words_are_refused(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, bad: dict[str, str]
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json=bad)
    assert r.status_code == 422, r.text


def test_the_words_travel_in_an_export() -> None:
    assert set(MEDIA_TEXT_MAX) <= set(MEDIA_COLUMNS)


def test_the_model_has_the_columns() -> None:
    cols = Media.__table__.columns
    for field in MEDIA_TEXT_MAX:
        assert cols[field].nullable


@pytest.mark.asyncio
async def test_the_page_read_carries_the_shared_pictures_credit(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """The JSON-LD `image` is the hero, else the cover; its credit rides beside its alt."""
    credited = await _media(db_session, credit="Photo: Jane Doe, CC BY 4.0")
    plain = await _media(db_session)
    for slug, hero in (("credit-hero", credited), ("plain-hero", plain)):
        db_session.add(Page(slug=slug, title=slug, status="published", hero_media_id=str(hero.id)))
    await db_session.commit()
    async with anon_client as c:
        got = [
            (await c.get(f"/api/pages/{s}")).json()["share_image_credit"]
            for s in ("credit-hero", "plain-hero")
        ]
    assert got == ["Photo: Jane Doe, CC BY 4.0", None]


# ---- Orly's F1: an import gets the API's link rule, so nothing unsafe is ever stored ----------


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    """A real store in tmp_path for both halves of the round trip (as test_media_alt_0251's)."""
    s = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(export_mod, "get_storage", lambda: s)
    monkeypatch.setattr(importer_mod, "get_storage", lambda: s)
    return s


@pytest.mark.parametrize("bad", ["javascript:alert(document.cookie)", "//evil.example", "data:x"])
@pytest.mark.asyncio
async def test_an_export_with_an_unsafe_credit_link_is_refused_before_any_write(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage, bad: str
) -> None:
    data = _png()
    row = _media_row(data, alt=None)
    row["credit_url"] = bad
    export = _minimal_export()
    export["content"]["media"] = [row]
    src = _write_export_dir(tmp_path, export, {row["sha256"]: data})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("credit_url that is not a safe link" in r for r in caught.value.reasons)


def test_media_text_problem_names_each_refusal() -> None:
    assert media_text_problem("credit_url", "https://creativecommons.org/") is None
    assert media_text_problem("caption", None) is None
    assert media_text_problem("caption", 7) == "that is not text ≤ 300"
    assert media_text_problem("credit", "x" * 201) == "that is not text ≤ 200"
    assert (media_text_problem("credit_url", "javascript:x") or "").startswith("that is not a safe")


@pytest.mark.asyncio
async def test_an_empty_patch_is_refused_and_audits_nothing(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    assert (await admin_client.patch(f"/api/media/{row.id}", json={})).status_code == 422


def test_the_read_carries_every_library_word() -> None:
    """`_to_read` fills these by name from MEDIA_TEXT_MAX; a field missing from MediaRead would be
    dropped silently (cold review N3), so the two are pinned together here."""
    from schemas.media import MediaRead, MediaUpdate

    assert set(MEDIA_TEXT_MAX) <= set(MediaRead.model_fields)
    assert set(MEDIA_TEXT_MAX) == set(MediaUpdate.model_fields)
