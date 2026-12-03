"""BACKLOG-0511: a media item addressed by a stable name, and the footer background image.

The alias is opt-in, editor-tier, slug-shaped and unique, and never derived from the upload's
name (media has no draft state, so a guessable name would publish unpublished photographs:
Orly, 2026-11-24). `GET /api/media/named/{alias}` answers a 302 with `no-cache` to the current
uuid URL, and only for a rendition: it never sends a caller to the stored original, which still
carries its camera metadata (MINOR-5, BACKLOG-0514).

The footer image is a site setting that stores the media id, as a page's hero does.
"""

from __future__ import annotations

import io
import uuid
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

import core.portability.export as export_mod
import core.portability.importer as importer_mod
import routers.media as media_router
from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import ImportRefused, apply_import, verify_importable
from core.storage import LocalStorage
from models import Media, SiteSettings
from tests.conftest import make_role_client
from tests.test_media_alt_0251 import _media_row
from tests.test_portability_import import _minimal_export, _write_export_dir


async def _media(
    db: AsyncSession,
    *,
    width: int | None = 2400,
    height: int | None = 800,
    alias: str | None = None,
    filename: str = "launch-photo.jpg",
) -> Media:
    mid = uuid.uuid4()
    row = Media(
        id=mid,
        filename=filename,
        content_type="image/jpeg",
        size_bytes=3,
        storage_key=f"media/{mid}.jpg",
        width=width,
        height=height,
    )
    row.alias = (
        alias  # set after construction, so the pre-0511 red is the behaviour, not a TypeError
    )
    db.add(row)
    await db.commit()
    return row


# ---- the alias: set by an editor, unique, never derived ----------------------------------------


@pytest.mark.asyncio
async def test_an_editor_sets_the_alias_and_it_reads_back(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alias": "footer-bangles"})
    assert r.status_code == 200, r.text
    assert r.json()["alias"] == "footer-bangles"
    listed = (await admin_client.get("/api/media")).json()
    assert [m["alias"] for m in listed] == ["footer-bangles"]


@pytest.mark.asyncio
async def test_an_upload_never_gets_an_alias_from_its_name(
    admin_client: httpx.AsyncClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(media_router, "get_storage", lambda: store)
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (10, 20, 30)).save(buf, format="PNG")
    r = await admin_client.post(
        "/api/media", files={"file": ("launch-photo.png", buf.getvalue(), "image/png")}
    )
    assert r.status_code == 201, r.text
    assert r.json()["alias"] is None


@pytest.mark.asyncio
async def test_blank_clears_the_alias(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session, alias="footer-bangles")
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alias": " "})
    assert r.status_code == 200, r.text
    assert r.json()["alias"] is None


@pytest.mark.parametrize(
    "bad",
    [
        "Footer",
        "footer bangles",
        "footer_bangles",
        "-footer",
        "footer-",
        "a--b",
        "../x",
        "x" * 61,
        "footer.jpg",
    ],
)
@pytest.mark.asyncio
async def test_an_alias_that_is_not_slug_shaped_is_refused(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, bad: str
) -> None:
    row = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{row.id}", json={"alias": bad})
    assert r.status_code == 422, r.text


@pytest.mark.asyncio
async def test_an_alias_already_in_use_is_a_409_and_changes_nothing(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await _media(db_session, alias="footer-bangles")
    other = await _media(db_session)
    r = await admin_client.patch(f"/api/media/{other.id}", json={"alias": "footer-bangles"})
    assert r.status_code == 409, r.text
    await db_session.refresh(other)
    assert other.alias is None
    # Setting an item's own alias again is not a conflict with itself.
    mine = await _media(db_session, alias="own-name")
    again = await admin_client.patch(f"/api/media/{mine.id}", json={"alias": "own-name"})
    assert again.status_code == 200, again.text


@pytest.mark.asyncio
async def test_an_author_and_an_anonymous_caller_cannot_set_an_alias(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    author = await make_role_client(db_session, "author", "author-alias@example.test")
    async with author:
        r = await author.patch(f"/api/media/{row.id}", json={"alias": "mine"})
        assert r.status_code == 403
    async with anon_client as c:
        assert (await c.patch(f"/api/media/{row.id}", json={"alias": "mine"})).status_code == 401
    await db_session.refresh(row)
    assert row.alias is None


# ---- the route: a 302, no-cache, to a rendition, never to the original ------------------------


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("w=1600", "w=1600"),
        ("w=600&use=hero", "w=600&use=hero"),
        ("w=900&ar=16x9&fx=0.3&fy=0.7", "w=900&ar=16x9&fx=0.3&fy=0.7"),
        ("w=400&ar=1x1", "w=400&ar=1x1"),
    ],
)
@pytest.mark.asyncio
async def test_a_named_rendition_is_a_302_no_cache_to_the_uuid_url_with_its_query(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, query: str, expected: str
) -> None:
    row = await _media(db_session, alias="footer-bangles")
    async with anon_client as c:
        r = await c.get(f"/api/media/named/footer-bangles?{query}")
    assert r.status_code == 302, r.text
    assert r.headers["location"] == f"/api/media/{row.id}.jpg?{expected}"
    assert r.headers["cache-control"] == "no-cache"


@pytest.mark.asyncio
async def test_re_pointing_the_alias_moves_the_redirect(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """Why the redirect is a 302 with no-cache and never a 301: a cached 301 would pin the old
    record after the alias is re-pointed (Orly)."""
    first = await _media(db_session, alias="footer-bangles")
    second = await _media(db_session)
    assert (
        await admin_client.patch(f"/api/media/{first.id}", json={"alias": None})
    ).status_code == 200
    assert (
        await admin_client.patch(f"/api/media/{second.id}", json={"alias": "footer-bangles"})
    ).status_code == 200
    async with anon_client as c:
        r = await c.get("/api/media/named/footer-bangles?w=1600")
    assert r.status_code == 302
    assert r.headers["location"].startswith(f"/api/media/{second.id}.jpg?")


@pytest.mark.parametrize(
    "query",
    [
        "",  # no rendition at all: the original is never an alias's target
        "h=100",  # the height ladder is the logo wall's, not this route's
        "w=1599",  # an unlisted width would fall through to the original on the uuid URL
        "w=wide",
        "w=1600&ar=21x9",  # an unlisted aspect falls through on the uuid URL
        "w=1600&ar=16x9",  # a crop only at the crop widths (400, 900)
        "w=900&ar=16x9&fx=nan",
        "w=600&use=print",
    ],
)
@pytest.mark.asyncio
async def test_a_request_without_a_valid_rendition_is_a_400_before_any_lookup(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, query: str
) -> None:
    await _media(db_session, alias="footer-bangles")
    async with anon_client as c:
        known = await c.get(f"/api/media/named/footer-bangles?{query}")
        unknown = await c.get(f"/api/media/named/no-such-name?{query}")
    assert known.status_code == 400, known.text
    # Checked before the lookup, so the answer says nothing about whether an alias exists.
    assert (unknown.status_code, unknown.json()) == (known.status_code, known.json())
    assert "location" not in known.headers


@pytest.mark.asyncio
async def test_an_unknown_alias_is_the_same_404_as_a_bad_uuid(
    anon_client: httpx.AsyncClient,
) -> None:
    async with anon_client as c:
        named = await c.get("/api/media/named/no-such-name?w=1600")
        junk = await c.get(f"/api/media/{uuid.uuid4()}.jpg")
        not_a_slug = await c.get("/api/media/named/Not_A_Slug?w=1600")
    assert named.status_code == 404
    assert named.json() == junk.json()
    assert not_a_slug.status_code == 404 and not_a_slug.json() == junk.json()


@pytest.mark.parametrize(
    ("width", "height", "query"),
    [
        (1200, 400, "w=1600"),  # narrower than the rendition: the uuid URL would serve the original
        (1600, 500, "w=1600"),  # equal is the same: we never upscale
        (None, None, "w=600"),  # unknown size: undecodable or never probed
        (None, None, "w=400&ar=1x1"),
        (9000, 6000, "w=1600"),  # past the decode cap: the uuid URL falls back to the original
    ],
)
@pytest.mark.asyncio
async def test_an_alias_whose_rendition_would_be_the_original_is_a_404(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    width: int | None,
    height: int | None,
    query: str,
) -> None:
    await _media(db_session, alias="small-one", width=width, height=height)
    async with anon_client as c:
        r = await c.get(f"/api/media/named/small-one?{query}")
        junk = await c.get(f"/api/media/{uuid.uuid4()}.jpg")
    assert r.status_code == 404
    assert r.json() == junk.json()


@pytest.mark.asyncio
async def test_there_is_no_listing_of_aliases(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as c:
        for path in ("/api/media/named", "/api/media/named/", "/api/media/named?w=1600"):
            # The trailing slash is the framework's 307 to the bare path, which is a 404.
            r = await c.get(path, follow_redirects=True)
            assert r.status_code in (404, 405), (path, r.status_code)
            assert "alias" not in r.text


# ---- export and import --------------------------------------------------------------------------


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(export_mod, "get_storage", lambda: s)
    monkeypatch.setattr(importer_mod, "get_storage", lambda: s)
    return s


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (2, 2), (20, 30, 200)).save(buf, format="PNG")
    return buf.getvalue()


@pytest.mark.asyncio
async def test_the_alias_and_the_footer_image_survive_export_wipe_import(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    data = _png()
    mid = uuid.uuid4()
    key = f"media/{mid}.png"
    storage.save(key, io.BytesIO(data), "image/png")
    media = Media(
        id=mid,
        filename="bangles.png",
        content_type="image/png",
        size_bytes=len(data),
        storage_key=key,
        width=2,
        height=2,
    )
    media.alias = "footer-bangles"
    settings_row = SiteSettings(id=1)
    settings_row.footer_image_media_id = str(mid)
    db_session.add_all([media, settings_row])
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    assert [m["alias"] for m in export["content"]["media"]] == ["footer-bangles"]
    assert export["content"]["site_settings"]["footer_image_media_id"] == str(mid)

    await verify_importable(db_session, export, tmp_path / "out", replace=True)
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Media, mid)
    assert back is not None and back.alias == "footer-bangles"
    settings = await db_session.get(SiteSettings, 1)
    assert settings is not None and settings.footer_image_media_id == str(mid)


@pytest.mark.parametrize("bad", ["Footer Bangles", "../etc", "x" * 61, 7])
@pytest.mark.asyncio
async def test_an_export_with_a_bad_alias_is_refused_before_any_write(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage, bad: object
) -> None:
    data = _png()
    row = _media_row(data, alias=bad)
    export = _minimal_export()
    export["content"]["media"] = [row]
    src = _write_export_dir(tmp_path, export, {row["sha256"]: data})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, src)
    assert any("alias" in r for r in caught.value.reasons)


# ---- the footer image setting -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_footer_image_setting_round_trips_and_clears(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    before = (await admin_client.get("/api/site-settings")).json()
    assert before["footer_image_media_id"] is None  # no setting: today's footer

    r = await admin_client.put("/api/site-settings", json={"footer_image_media_id": str(row.id)})
    assert r.status_code == 200, r.text
    assert r.json()["footer_image_media_id"] == str(row.id)
    async with anon_client as c:  # the public read carries it, for the footer to render
        assert (await c.get("/api/site-settings")).json()["footer_image_media_id"] == str(row.id)

    # A save that does not send it leaves it alone (PATCH semantics of the settings PUT).
    assert (await admin_client.put("/api/site-settings", json={"site_title": "T"})).json()[
        "footer_image_media_id"
    ] == str(row.id)

    cleared = await admin_client.put("/api/site-settings", json={"footer_image_media_id": ""})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["footer_image_media_id"] is None


@pytest.mark.parametrize("bad", ["not-a-uuid", "javascript:alert(1)", 'x");}body{color:red'])
@pytest.mark.asyncio
async def test_a_footer_image_that_is_not_a_uuid_is_refused(
    admin_client: httpx.AsyncClient, bad: str
) -> None:
    r = await admin_client.put("/api/site-settings", json={"footer_image_media_id": bad})
    assert r.status_code == 422, r.text


@pytest.mark.asyncio
async def test_a_footer_image_naming_no_media_row_is_refused(
    admin_client: httpx.AsyncClient,
) -> None:
    r = await admin_client.put(
        "/api/site-settings", json={"footer_image_media_id": str(uuid.uuid4())}
    )
    assert r.status_code == 422, r.text
    assert (await admin_client.get("/api/site-settings")).json()["footer_image_media_id"] is None


@pytest.mark.asyncio
async def test_an_author_cannot_set_the_footer_image(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    row = await _media(db_session)
    author = await make_role_client(db_session, "author", "author-footer@example.test")
    async with author:
        r = await author.put("/api/site-settings", json={"footer_image_media_id": str(row.id)})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_the_footer_image_holds_its_media_row_against_delete(
    admin_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """A delete is refused while anything names the row (BACKLOG-0198), and says what does."""
    row = await _media(db_session)
    await admin_client.put("/api/site-settings", json={"footer_image_media_id": str(row.id)})
    r = await admin_client.delete(f"/api/media/{row.id}")
    assert r.status_code == 409, r.text
    assert "footer" in r.text.lower()
