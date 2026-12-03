"""The VIDEO GALLERY block (BACKLOG-0393, ADR-0112 amendment): schema and the page edge.

A strip of YouTube films, one aspect per gallery, each film ADR-0112's facade. The story's
acceptance rows this file is evidence for (and BACKLOG-0433's grid layout, below):

  - AC-4  Shorts: a film stores the bare 11-char id, never a URL; the edge refuses anything else.
  - AC-7  Caps: a gallery over MAX_FILMS_PER_GALLERY and a page over MAX_VIDEO_GALLERIES_PER_PAGE
          are refused with a message an author can read; the caps themselves are accepted.
  - Covers (John's ruling 3): a cover per film and one for the gallery, both counted as media
          uses so deleting either from the library cannot blank a live page.

Schema tests are pure Pydantic (no DB). The page-edge tests go through the real PUT, because a
cap that only the schema knows about and the router bypasses is not a cap (PQ-5).
"""

from __future__ import annotations

import re
import uuid
from pathlib import Path

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from schemas.blocks import PageBlock
from schemas.video_block import (
    MAX_FILMS_PER_GALLERY,
    MAX_VIDEO_CAPTION_LEN,
    MAX_VIDEO_DESCRIPTION_LEN,
    MAX_VIDEO_GALLERIES_PER_PAGE,
    MAX_VIDEO_TITLE_LEN,
    VideoGalleryBlock,
)

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_ID = "dQw4w9WgXcQ"


def _film(**over: object) -> dict[str, object]:
    film: dict[str, object] = {"youtube_id": _ID}
    film.update(over)
    return film


def _gallery(n: int = 2, **over: object) -> dict[str, object]:
    g: dict[str, object] = {"type": "video_gallery", "items": [_film() for _ in range(n)]}
    g.update(over)
    return g


# ── Schema ────────────────────────────────────────────────────────────────────


def test_minimal_gallery_defaults_to_16x9() -> None:
    b = _block.validate_python(_gallery(1))
    assert isinstance(b, VideoGalleryBlock)
    assert b.aspect == "16:9"
    assert b.title is None and b.cover_media_id is None
    assert b.items[0].youtube_id == _ID


def test_the_aspect_is_one_of_two() -> None:
    tall = _block.validate_python(_gallery(1, aspect="9:16"))
    assert isinstance(tall, VideoGalleryBlock) and tall.aspect == "9:16"
    for bad in ("4:3", "1:1", "16x9", ""):
        with pytest.raises(ValidationError):
            _block.validate_python(_gallery(1, aspect=bad))


def test_every_field_round_trips() -> None:
    mid, film_mid = "3f7c1b52-0000-4000-8000-000000000001", "3f7c1b52-0000-4000-8000-000000000002"
    b = _block.validate_python(
        _gallery(
            0,
            aspect="9:16",
            title="The DEMO series",
            cover_media_id=mid,
            items=[_film(title="Tailor Publishing", caption="One take.", cover_media_id=film_mid)],
        )
    )
    dumped = b.model_dump()
    assert dumped["title"] == "The DEMO series" and dumped["cover_media_id"] == mid
    assert dumped["items"][0] == {
        "youtube_id": _ID,
        "title": "Tailor Publishing",
        "caption": "One take.",
        "cover_media_id": film_mid,
    }


# ── The layout (BACKLOG-0433) ─────────────────────────────────────────────────


def test_the_layout_is_absent_by_default_and_slide_is_normalised_to_absent() -> None:
    for g in (_gallery(1), _gallery(1, layout="slide"), _gallery(1, layout=None)):
        b = _block.validate_python(g)
        assert isinstance(b, VideoGalleryBlock) and b.layout is None
        # T-1: the rail stores no key at all, so a 1.1.0 box reads the page.
        assert "layout" not in _block.dump_python(b, mode="json")


def test_a_grid_is_stored_and_nothing_else_is_a_layout() -> None:
    b = _block.validate_python(_gallery(1, layout="grid"))
    assert isinstance(b, VideoGalleryBlock) and b.layout == "grid"
    assert _block.dump_python(b, mode="json")["layout"] == "grid"
    for bad in ("logos", "Grid", "carousel", ""):
        with pytest.raises(ValidationError):
            _block.validate_python(_gallery(1, layout=bad))


# ── The answer-engine fields (BACKLOG-0396) ───────────────────────────────────


def _video(**over: object) -> dict[str, object]:
    v: dict[str, object] = {"type": "video", "youtube_id": _ID}
    v.update(over)
    return v


def test_description_and_upload_date_are_absent_by_default_on_a_film_and_a_video() -> None:
    # Every page stored before 1.1.1 has neither; it reads, and dumps without either key (T-1).
    for raw in (_gallery(1), _video()):
        dumped = _block.dump_python(_block.validate_python(raw), mode="json")
        films = dumped.get("items", [dumped])
        for f in films:
            assert "description" not in f and "upload_date" not in f, f


def test_both_round_trip_as_written_on_a_film_and_a_video() -> None:
    extra = {"description": "How a page is published.", "upload_date": "2026-10-16"}
    g = _block.dump_python(_block.validate_python(_gallery(0, items=[_film(**extra)])), mode="json")
    assert {k: g["items"][0][k] for k in extra} == extra
    v = _block.dump_python(_block.validate_python(_video(**extra)), mode="json")
    assert {k: v[k] for k in extra} == extra
    # The block still opens with its own fields: the new keys come last.
    assert list(v)[:2] == ["type", "youtube_id"]


def test_a_blank_description_or_date_is_no_key() -> None:
    v = _block.dump_python(
        _block.validate_python(_video(description="   ", upload_date="")), mode="json"
    )
    assert "description" not in v and "upload_date" not in v
    trimmed = _block.dump_python(
        _block.validate_python(_video(description="  A film. ")), mode="json"
    )
    assert trimmed["description"] == "A film."


@pytest.mark.parametrize(
    "bad_date",
    [1760572800, "2026-10-16T00:00:00", "16/10/2026", "2026-13-01", "2026-02-30", "yesterday"],
)
def test_an_upload_date_is_a_calendar_day_written_yyyy_mm_dd(bad_date: object) -> None:
    for raw in (_video(upload_date=bad_date), _gallery(0, items=[_film(upload_date=bad_date)])):
        with pytest.raises(ValidationError):
            _block.validate_python(raw)


def test_the_description_is_bounded() -> None:
    _block.validate_python(_video(description="x" * MAX_VIDEO_DESCRIPTION_LEN))
    for raw in (
        _video(description="x" * (MAX_VIDEO_DESCRIPTION_LEN + 1)),
        _gallery(0, items=[_film(description="x" * (MAX_VIDEO_DESCRIPTION_LEN + 1))]),
    ):
        with pytest.raises(ValidationError):
            _block.validate_python(raw)


@pytest.mark.parametrize("field", ["title", "caption", "description"])
def test_a_nul_in_a_video_s_text_is_refused_not_a_500(field: str) -> None:
    # v1.1.1 review, Orly L-2. On SQLite a NUL would store; on Postgres jsonb refuses \u0000 and
    # the write was a 500. The edge refuses it on both (tools/postgres-suite runs this on Postgres).
    for raw in (_video(**{field: "a\x00b"}), _gallery(0, items=[_film(**{field: "a\x00b"})])):
        with pytest.raises(ValidationError, match="NUL"):
            _block.validate_python(raw)
    with pytest.raises(ValidationError, match="NUL"):
        _block.validate_python(_gallery(1, title="The\x00 series"))


@pytest.mark.asyncio
async def test_the_page_edge_answers_a_nul_with_a_422(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    blocks = [_gallery(0, items=[_film(description="How\x00 it works")])]
    async with admin_client as client:
        resp = await client.put("/api/pages/films", json=_put(blocks))
    assert resp.status_code == 422, resp.text
    assert "NUL" in resp.text


@pytest.mark.parametrize(
    "bad_id",
    [
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",  # AC-4: a URL never persists, only the id
        "",
        "short",
        "dQw4w9WgXcQx",  # 12 chars
        "dQw4w9WgXc!",
        'dQw4w9Wg"<>',
    ],
)
def test_a_film_stores_only_a_bounded_id_AC4(bad_id: str) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_gallery(0, items=[_film(youtube_id=bad_id)]))


def test_extra_fields_are_refused_at_both_levels() -> None:
    with pytest.raises(ValidationError):
        _block.validate_python(_gallery(1, autoplay=True))
    with pytest.raises(ValidationError):
        _block.validate_python(_gallery(0, items=[_film(embed_url="https://x.test/")]))


def test_text_and_cover_bounds_match_the_single_player() -> None:
    for over in ({"title": "x" * 161}, {"caption": "x" * 301}, {"cover_media_id": "x" * 65}):
        with pytest.raises(ValidationError):
            _block.validate_python(_gallery(0, items=[_film(**over)]))
    for over in ({"title": "x" * 161}, {"cover_media_id": "x" * 65}):
        with pytest.raises(ValidationError):
            _block.validate_python(_gallery(1, **over))


def test_an_empty_gallery_is_refused() -> None:
    # The editor holds an empty gallery back (PQ-21); a direct caller gets a 422, not a block
    # that renders as nothing.
    with pytest.raises(ValidationError):
        _block.validate_python(_gallery(0))


def test_the_film_cap_is_twelve_and_says_so_AC7() -> None:
    assert MAX_FILMS_PER_GALLERY == 12
    _block.validate_python(_gallery(MAX_FILMS_PER_GALLERY))  # the cap itself is fine
    with pytest.raises(ValidationError) as err:
        _block.validate_python(_gallery(MAX_FILMS_PER_GALLERY + 1))
    assert "a video gallery holds 12 films at most; this has 13" in str(err.value)


def test_both_covers_count_as_media_references() -> None:
    from core.media_referrers import _media_ids_in

    block = _gallery(0, cover_media_id="GALLERY-COVER", items=[_film(cover_media_id="FILM-COVER")])
    assert _media_ids_in([block]) == {"gallery-cover", "film-cover"}


def test_the_page_cap_constant() -> None:
    assert MAX_VIDEO_GALLERIES_PER_PAGE == 4


# 0393 cold review V-1: the editor stops a film's title and caption (and the gallery's title) at
# these bounds while the author types, and holds an over-long one back from the PUT. The generated
# types carry no lengths, so `app/lib/section/video.ts` restates them; this reads that file and
# fails if either side moves alone (test_reserved_slugs_parity's pattern). The frontend sits in the
# templates tree (`frontend-react/`) or in an instance (`frontend/`); finding neither is a failure.
_BACKEND = Path(__file__).resolve().parents[1]
_VIDEO_TS = [
    _BACKEND.parent / d / "app" / "lib" / "section" / "video.ts"
    for d in ("frontend-react", "frontend")
]


def test_the_editor_mirrors_the_text_bounds_V1() -> None:
    path = next((p for p in _VIDEO_TS if p.is_file()), None)
    assert path is not None, f"video.ts not found at {[str(p) for p in _VIDEO_TS]}"
    source = path.read_text()
    bounds = {
        "MAX_VIDEO_TITLE_LEN": MAX_VIDEO_TITLE_LEN,
        "MAX_VIDEO_CAPTION_LEN": MAX_VIDEO_CAPTION_LEN,
        "MAX_VIDEO_DESCRIPTION_LEN": MAX_VIDEO_DESCRIPTION_LEN,
    }
    for name, edge in bounds.items():
        found = re.search(rf"export const {name} = (\d+);", source)
        assert found, f"no `export const {name} = <n>;` in {path}"
        said = int(found.group(1))
        assert said == edge, f"{name}: the editor says {said}, the edge {edge}"


# ── The page edge ─────────────────────────────────────────────────────────────


async def _blocks_page(db_session: AsyncSession) -> Page:
    page = Page(
        id=uuid.uuid4(),
        slug="films",
        title="Films",
        html="",
        js="",
        scss="",
        sort_order=1,
        is_home=False,
        status="draft",
        content_mode="blocks",
        blocks=[],
    )
    db_session.add(page)
    await db_session.commit()
    return page


def _put(blocks: list[dict[str, object]]) -> dict[str, object]:
    return {
        "title": "Films",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": blocks,
    }


@pytest.mark.asyncio
async def test_a_gallery_saves_and_reads_back(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    g = _gallery(0, aspect="9:16", items=[_film(title="Tailor Editing")])
    async with admin_client as client:
        put = await client.put("/api/pages/films", json=_put([g]))
        assert put.status_code == 200, put.text
        read = (await client.get("/api/pages/films?preview=1")).json()
    stored = read["blocks"][0]
    assert stored["type"] == "video_gallery" and stored["aspect"] == "9:16"
    assert stored["items"][0]["youtube_id"] == _ID


@pytest.mark.asyncio
async def test_the_page_edge_refuses_a_thirteenth_film_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    async with admin_client as client:
        resp = await client.put(
            "/api/pages/films", json=_put([_gallery(MAX_FILMS_PER_GALLERY + 1)])
        )
    assert resp.status_code == 422
    assert "a video gallery holds 12 films at most; this has 13" in resp.text


@pytest.mark.asyncio
async def test_the_page_edge_refuses_a_fifth_gallery_AC7(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    async with admin_client as client:
        four = await client.put("/api/pages/films", json=_put([_gallery(1)] * 4))
        assert four.status_code == 200, four.text
        five = await client.put("/api/pages/films", json=_put([_gallery(1)] * 5))
    assert five.status_code == 422
    assert "a page holds 4 video galleries at most; this has 5" in five.text


@pytest.mark.asyncio
async def test_single_videos_do_not_count_toward_the_gallery_cap(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    singles: list[dict[str, object]] = [{"type": "video", "youtube_id": _ID} for _ in range(6)]
    async with admin_client as client:
        resp = await client.put("/api/pages/films", json=_put([*singles, *([_gallery(1)] * 4)]))
    assert resp.status_code == 200, resp.text


@pytest.mark.asyncio
async def test_a_grid_gallery_round_trips_and_a_slide_one_stores_no_layout(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    await _blocks_page(db_session)
    async with admin_client as client:
        put = await client.put(
            "/api/pages/films", json=_put([_gallery(1, layout="grid"), _gallery(1, layout="slide")])
        )
        assert put.status_code == 200, put.text
        read = (await client.get("/api/pages/films?preview=1")).json()
    grid, rail = read["blocks"]
    assert grid["layout"] == "grid"
    assert "layout" not in rail
