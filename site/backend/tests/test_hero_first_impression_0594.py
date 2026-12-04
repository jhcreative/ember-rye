"""BACKLOG-0594 — the image hero's first impression: renditions ready, a preview in the first frame.

Measured before any change (the ticket's baseline): on a fresh instance the first `?w=1600&use=hero`
AVIF of a 4000 px photo answered in 2.75 s and the second in 0.08 s; the first visitor paid for
the encode. And until the photo arrived, the hero was flat ink.

The points these tests pin, each as the visitor (or the route) would meet it:

  DW4  a page saved with an image hero has every rung of its ladder rendered before anyone asks:
       the public route answers each rung, both formats, with the render path disabled
       → test_a_hero_save_renders_every_rung_before_the_first_request
  DW4  the import's and the boot's warm (one function, `warm_all`) does the same for every hero
       on the site, drafts included, and a second pass renders nothing
       → test_the_site_warm_renders_every_hero_once
  DW4  the importer's CLI and the app's boot both call it → test_import_and_boot_call_the_warm
  DW5  the desktop rungs reach the route as renditions, never the original: a source no wider
       than the rung is re-encoded at its own width
       → test_a_small_source_rung_is_encoded_not_the_original
  DW5  the variant bound with the new widths, restated (BACKLOG-0534)
       → test_the_variant_bound_restated_with_the_hero_ladder
  DW2/7 the page read carries the preview (a data URI and a tone per crop) once it exists, and a
       preview that does not validate is dropped, never written into the page's CSS
       → test_the_page_read_carries_the_preview, test_a_tampered_preview_is_dropped
  DW7  each preview is a few hundred bytes (the ticket's ceiling is 2 KB per crop)
       → test_a_preview_is_small_and_blurred
"""

from __future__ import annotations

import base64
import inspect
import json
import uuid
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image, ImageDraw
from sqlalchemy.ext.asyncio import AsyncSession

import core.serving as serving
import routers.media as media_router
from core.storage import LocalStorage
from models import Media, Page

DESKTOP = (1280, 1920, 2560)
PHONE = (640, 900, 1280)
ACCEPTS = (("image/avif,image/webp,*/*", "image/avif"), ("image/webp,*/*", "image/webp"))


def _photo(width: int = 2600, height: int = 1700) -> bytes:
    """A photo-shaped JPEG: two colour fields and a shape, so a preview has something to keep."""
    img = Image.new("RGB", (width, height), (196, 120, 60))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, height // 2, width, height), fill=(30, 60, 110))
    draw.ellipse((width // 3, height // 4, width // 2, height // 2), fill=(240, 230, 200))
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=85)
    return buf.getvalue()


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path))
    monkeypatch.setattr(media_router, "get_storage", lambda: s)
    monkeypatch.setattr(serving, "get_storage", lambda: s)
    try:
        import core.hero_preview as hero_preview
        import core.hero_warm as hero_warm

        monkeypatch.setattr(hero_warm, "get_storage", lambda: s)
        monkeypatch.setattr(hero_preview, "get_storage", lambda: s)
    except (ImportError, AttributeError):  # before the fix: nothing to point at the test storage
        pass
    return s


async def _media(db: AsyncSession, storage: LocalStorage, data: bytes | None = None) -> str:
    mid = uuid.uuid4()
    key = f"media/{mid}.jpg"
    body = data if data is not None else _photo()
    storage.save(key, BytesIO(body), "image/jpeg")
    db.add(
        Media(
            id=mid,
            filename=f"{mid}.jpg",
            content_type="image/jpeg",
            size_bytes=len(body),
            storage_key=key,
        )
    )
    await db.commit()
    return str(mid)


async def _settle() -> None:
    """Wait for the background warms a save started. Before the fix there are none."""
    try:
        from core.hero_warm import drain
    except ImportError:
        return
    await drain()


def _never_render(*_a: object, **_k: object) -> bool:
    raise AssertionError("the route encoded a hero rendition in the request path")


async def _assert_served_from_storage(
    client: httpx.AsyncClient, mid: str, fx: float, fy: float
) -> None:
    for w in DESKTOP:
        for accept, ctype in ACCEPTS:
            r = await client.get(f"/api/media/{mid}?w={w}&use=hero", headers={"Accept": accept})
            assert r.status_code == 200, (w, accept)
            assert r.headers["content-type"] == ctype, (w, accept, r.headers["content-type"])
    for w in PHONE:
        for accept, ctype in ACCEPTS:
            r = await client.get(
                f"/api/media/{mid}?w={w}&ar=4x5&use=hero&fx={fx}&fy={fy}",
                headers={"Accept": accept},
            )
            assert r.status_code == 200, (w, accept)
            assert r.headers["content-type"] == ctype, (w, accept, r.headers["content-type"])


async def test_a_hero_save_renders_every_rung_before_the_first_request(
    admin_client: httpx.AsyncClient,
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    storage: LocalStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mid = await _media(db_session, storage)
    async with admin_client as client:
        r = await client.put(
            "/api/pages/home",
            json={
                "title": "Home",
                "html": "",
                "js": "",
                "scss": "",
                "hero_layout": "image_hero",
                "hero_media_id": mid,
                "hero_focal_x": 0.3,
                "hero_focal_y": 0.4,
            },
        )
        assert r.status_code == 200, r.text
    await _settle()

    monkeypatch.setattr(media_router, "_render_blocking", _never_render)
    async with anon_client as client:
        await _assert_served_from_storage(client, mid, 0.3, 0.4)


async def test_the_site_warm_renders_every_hero_once(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    storage: LocalStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from core import hero_warm

    live, draft = await _media(db_session, storage), await _media(db_session, storage)
    db_session.add(
        Page(
            slug="live",
            title="Live",
            status="published",
            hero_layout="image_hero",
            hero_media_id=live,
        )
    )
    db_session.add(
        Page(
            slug="draft",
            title="Draft",
            status="draft",
            hero_layout="text_hero",
            hero_media_id=draft,
            hero_focal_x=0.8,
            hero_focal_y=0.2,
        )
    )
    # A Text Banner keeps its single rendition (done-when 8): not warmed.
    banner = await _media(db_session, storage)
    db_session.add(Page(slug="band", title="Band", hero_layout="text_banner", hero_media_id=banner))
    await db_session.commit()

    counts = await hero_warm.warm_all(db_session, storage)

    per_hero = (len(DESKTOP) + len(PHONE)) * 2
    assert (counts.heroes, counts.rendered, counts.previews, counts.failed) == (
        2,
        2 * per_hero,
        2,
        [],
    )
    monkeypatch.setattr(media_router, "_render_blocking", _never_render)
    again = await hero_warm.warm_all(db_session, storage)
    assert (again.rendered, again.cached, again.previews) == (0, 2 * per_hero, 0)
    async with anon_client as client:
        await _assert_served_from_storage(client, live, 0.5, 0.5)
        await _assert_served_from_storage(client, draft, 0.8, 0.2)
    assert not any("@hero-preview" in k for k, _ in storage.renditions(f"media/{banner}.jpg"))


def test_import_and_boot_call_the_warm() -> None:
    """The two triggers that are not a page save. The app's boot starts it in the background; the
    importer starts it detached, proved by behaviour in test_hero_warm_review_v1111 (Cesar S1)."""
    import main

    assert "start_boot_warm(" in inspect.getsource(main._lifespan)


async def test_a_small_source_rung_is_encoded_not_the_original(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    storage: LocalStorage,
) -> None:
    mid = await _media(db_session, storage, _photo(1500, 1000))
    async with anon_client as client:
        for w in DESKTOP:
            r = await client.get(
                f"/api/media/{mid}?w={w}&use=hero", headers={"Accept": "image/avif"}
            )
            assert r.headers["content-type"] == "image/avif", w
            assert Image.open(BytesIO(r.content)).width == min(w, 1500)


def test_the_variant_bound_restated_with_the_hero_ladder() -> None:
    """BACKLOG-0534's bound with the hero's rungs: three plain widths (1280, 1920, 2560) and two
    4:5-only crop widths (640, 1280). 4 aspects x 2 widths + 4:5 x 4 widths = 12 crop widths, x
    11^2 focal buckets x 2 qualities x 2 formats = 5,808 crops; plus 10 widths and 3 heights x 2
    x 2 = 52. One focal point's working set is 12 x 2 x 2 = 48, which the focal budget holds."""
    assert set(media_router.CROP_WIDTHS["4x5"]) == {400, 640, 900, 1280}
    assert all(set(v) == {400, 900} for k, v in media_router.CROP_WIDTHS.items() if k != "4x5")
    assert media_router.CROP_VARIANTS_PER_MEDIA == (4 * 2 + 4) * 11 * 11 * 2 * 2 == 5808
    assert media_router.VARIANTS_PER_MEDIA == 5808 + 10 * 2 * 2 + 3 * 2 * 2 == 5860
    assert media_router.CROP_FOCAL_WORKING_SET == 48 <= media_router.CROP_FOCAL_BUDGET


async def test_the_page_read_carries_the_preview(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    storage: LocalStorage,
) -> None:
    from core import hero_warm

    mid = await _media(db_session, storage)
    seed_home.hero_layout = "image_hero"
    seed_home.hero_media_id = mid
    await db_session.commit()
    async with anon_client as client:
        before = (await client.get("/api/pages/home")).json()
        assert before["hero_preview"] is None  # no preview yet: the page renders as it always has
        await hero_warm.warm_all(db_session, storage)
        after = (await client.get("/api/pages/home")).json()
    preview = after["hero_preview"]
    for crop in ("desktop", "phone"):
        assert preview[crop]["uri"].startswith("data:image/webp;base64,")
        assert len(preview[crop]["tone"]) == 7 and preview[crop]["tone"].startswith("#")
    # The phone preview is the 4:5 crop, the desktop the whole photo.
    phone, desk = (
        Image.open(BytesIO(base64.b64decode(preview[c]["uri"].split(",")[1])))
        for c in ("phone", "desktop")
    )
    assert (phone.width, phone.height) == (32, 40)
    assert (desk.width, desk.height) == (32, 21)  # 2600 x 1700 at 32 wide


async def test_a_tampered_preview_is_dropped(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    storage: LocalStorage,
) -> None:
    from core.hero_preview import preview_key

    mid = await _media(db_session, storage)
    seed_home.hero_layout = "image_hero"
    seed_home.hero_media_id = mid
    await db_session.commit()
    evil = {"uri": 'data:image/webp;base64,AA");background:url(https://x.test/', "tone": "#000000"}
    storage.save(
        preview_key(f"media/{mid}.jpg", 0.5, 0.5),
        BytesIO(json.dumps({"desktop": evil, "phone": evil}).encode()),
        "application/json",
    )
    async with anon_client as client:
        assert (await client.get("/api/pages/home")).json()["hero_preview"] is None


def test_a_preview_is_small_and_blurred() -> None:
    from core.hero_preview import compute_preview

    value = compute_preview(_photo(), 0.5, 0.5)
    assert value is not None
    for crop in ("desktop", "phone"):
        assert len(value[crop]["uri"]) < 1500, len(value[crop]["uri"])
