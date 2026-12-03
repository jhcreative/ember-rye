"""BACKLOG-0447 — video search indexing: the edge half of AC-1, AC-4 and AC-5.

  - AC-1  `show_title`: a film's name (its title) is separate from whether the page prints it. A
          strict boolean, absent by default, so every film stored before 1.1.3 stores its old bytes
          and renders as it did (the absent key means today's behaviour: the title shows).
  - AC-5  `featured_in`: the published page that features the film, as the page's own address
          (`about`, `blog/a-post`) and never a URL. Shape-bounded here; resolved against the
          published pages at render, where a path that resolves to nothing is left out.
  - AC-4  `GET /api/videos`: the published pages' film blocks in one read, so the sitemap states
          `<video:video>` entries from the same blocks the page's JSON-LD reads (no per-page fetch).

Schema tests are pure Pydantic; the endpoint tests go through the real app as an anonymous visitor.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from models import Page
from schemas.blocks import PageBlock
from schemas.video_block import MAX_FEATURED_IN_LEN, MAX_FILMS_PER_GALLERY

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)
_ID = "dQw4w9WgXcQ"


def _video(**over: object) -> dict[str, object]:
    v: dict[str, object] = {"type": "video", "youtube_id": _ID}
    v.update(over)
    return v


def _gallery(**film: object) -> dict[str, object]:
    return {"type": "video_gallery", "items": [{"youtube_id": _ID, **film}]}


def _films_of(raw: dict[str, object]) -> list[dict[str, object]]:
    dumped = _block.dump_python(_block.validate_python(raw), mode="json")
    return list(dumped.get("items", [dumped]))


# ── AC-1: show_title ──────────────────────────────────────────────────────────


def test_show_title_is_absent_by_default_on_a_film_and_a_video() -> None:
    for raw in (_video(title="A film"), _gallery(title="A film")):
        (film,) = _films_of(raw)
        assert "show_title" not in film, film


@pytest.mark.parametrize("value", [True, False])
def test_show_title_round_trips_as_written(value: bool) -> None:
    for raw in (_video(show_title=value), _gallery(show_title=value)):
        (film,) = _films_of(raw)
        assert film["show_title"] is value


@pytest.mark.parametrize("bad", ["yes", "true", 1, 0, "off"])
def test_show_title_is_a_real_boolean(bad: object) -> None:
    # Strict: Pydantic's lax bool takes "yes" and 1, neither of which the editor sends.
    for raw in (_video(show_title=bad), _gallery(show_title=bad)):
        with pytest.raises(ValidationError):
            _block.validate_python(raw)


def test_show_title_null_is_absent() -> None:
    for raw in (_video(show_title=None), _gallery(show_title=None)):
        (film,) = _films_of(raw)
        assert "show_title" not in film


# ── AC-5: featured_in ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("path", ["about", "blog/menopause-toolkit", "a", "e2e-vg-wide"])
def test_featured_in_takes_a_page_address(path: str) -> None:
    for raw in (_video(featured_in=path), _gallery(featured_in=path)):
        (film,) = _films_of(raw)
        assert film["featured_in"] == path


def test_featured_in_is_absent_by_default_and_blank_is_absent() -> None:
    for raw in (_video(), _gallery(), _video(featured_in=""), _gallery(featured_in="  ")):
        (film,) = _films_of(raw)
        assert "featured_in" not in film, film


@pytest.mark.parametrize(
    "bad",
    [
        "https://example.com/about",  # never a URL
        "//example.com",
        "/about",  # the address, not a path the browser would resolve
        "about/",
        "../about",
        "blog//post",
        "a/b/c",  # one level of hierarchy (UPM-01)
        "About",
        "-about",
        "blog/-post",
        "javascript:alert(1)",
        "about?x=1",
        "about#top",
        "a\x00b",
        "x" * (MAX_FEATURED_IN_LEN + 1),
    ],
)
def test_featured_in_refuses_anything_but_an_address(bad: str) -> None:
    for raw in (_video(featured_in=bad), _gallery(featured_in=bad)):
        with pytest.raises(ValidationError):
            _block.validate_python(raw)


def test_featured_in_bound_is_two_slugs_and_a_slash() -> None:
    # A slug is at most 64 characters (schemas.pages); a child's address is two and a slash.
    assert MAX_FEATURED_IN_LEN == 129
    longest = f"{'a' * 64}/{'b' * 64}"
    (film,) = _films_of(_gallery(featured_in=longest))
    assert film["featured_in"] == longest


def test_new_keys_come_after_the_film_s_own() -> None:
    dumped = _block.dump_python(
        _block.validate_python(_video(title="T", show_title=False, featured_in="about")),
        mode="json",
    )
    assert list(dumped)[:2] == ["type", "youtube_id"]


# ── AC-4: GET /api/videos ─────────────────────────────────────────────────────


_FILM: dict[str, object] = {
    "youtube_id": _ID,
    "title": "Tailor Build",
    "description": "How.",
    "upload_date": "2026-10-16",
}
_SECTION: dict[str, object] = {"type": "section", "heading": None, "paragraphs": []}


def _page(slug: str, blocks: list[Any], **over: object) -> Page:
    fields: dict[str, object] = {
        "id": uuid.uuid4(),
        "slug": slug,
        "title": slug.title(),
        "html": "",
        "js": "",
        "scss": "",
        "sort_order": 1,
        "is_home": False,
        "status": "published",
        "content_mode": "blocks",
        "blocks": blocks,
    }
    fields.update(over)
    return Page(**fields)


@pytest.mark.asyncio
async def test_videos_lists_each_published_page_s_film_blocks_in_order(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    gallery = {
        "type": "video_gallery",
        "aspect": "9:16",
        "items": [_FILM, {"youtube_id": "TLR-DEMO-02"}],
    }
    single = {"type": "video", **_FILM}
    blog = _page("blog", [], sort_order=2)
    db_session.add_all(
        [
            _page("watch", [_SECTION, gallery, _SECTION, single]),
            _page("words", [_SECTION]),  # no film: no row
            _page("draft", [single], status="draft"),  # never public
            _page("coded", [single], content_mode="code"),  # Code mode renders no blocks
            blog,
        ]
    )
    await db_session.flush()
    db_session.add(_page("a-post", [single], parent_id=blog.id))
    hidden = _page("hidden", [], status="draft", sort_order=3)
    db_session.add(hidden)
    await db_session.flush()
    db_session.add(_page("orphan", [single], parent_id=hidden.id))  # its parent is a draft
    await db_session.commit()

    async with anon_client as client:
        resp = await client.get("/api/videos")
    assert resp.status_code == 200, resp.text
    rows = resp.json()
    assert [(r["slug"], r["parent_slug"]) for r in rows] == [("watch", None), ("a-post", "blog")]
    watch = rows[0]
    assert watch["is_home"] is False
    assert [b["type"] for b in watch["blocks"]] == ["video_gallery", "video"]
    assert watch["blocks"][0]["items"][1] == {
        "youtube_id": "TLR-DEMO-02",
        "title": None,
        "caption": None,
        "cover_media_id": None,
    }
    assert watch["blocks"][1]["title"] == "Tailor Build"


@pytest.mark.asyncio
async def test_videos_is_public_view_even_for_a_signed_in_editor(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # The sitemap is public; so is this. A cookie never reveals a draft's films here.
    db_session.add(_page("draft", [{"type": "video", **_FILM}], status="draft"))
    await db_session.commit()
    async with admin_client as client:
        resp = await client.get("/api/videos")
    assert resp.status_code == 200, resp.text
    assert resp.json() == []


@pytest.mark.asyncio
async def test_videos_skips_a_stored_block_the_edge_would_refuse(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    # A row written around the edge (an old import, a hand edit) never 500s the sitemap: the one
    # block that fails is left out, the rest are listed (PQ-5: never claim what cannot be read).
    bad = {"type": "video", "youtube_id": "not-an-id"}
    db_session.add(_page("watch", [bad, {"type": "video", **_FILM}]))
    await db_session.commit()
    async with anon_client as client:
        rows = (await client.get("/api/videos")).json()
    assert len(rows) == 1 and len(rows[0]["blocks"]) == 1
    assert rows[0]["blocks"][0]["youtube_id"] == _ID


# ── Cold review (2026-10-22): one bad film never drops its gallery ─────────────
#
# `_films` re-validated each stored BLOCK, so one film a later schema refuses (an unknown key, an
# old over-length title) dropped the whole gallery from the sitemap while the page's JSON-LD still
# stated every film: two sources. Now each film is validated on its own and the valid ones are
# kept; every dropped film is logged by page slug and youtube_id (no PII), so none goes silently.


@pytest.mark.asyncio
async def test_videos_keeps_a_gallery_s_valid_films_and_logs_the_one_it_drops(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    gallery = {
        "type": "video_gallery",
        "aspect": "16:9",
        "items": [
            _FILM,
            {"youtube_id": "TLR-OLD-001", "from_a_later_box": True},  # an unknown key
            {"youtube_id": "TLR-DEMO-02"},
        ],
    }
    db_session.add(_page("watch", [gallery]))
    await db_session.commit()
    with caplog.at_level(logging.WARNING, logger="routers.videos"):
        async with anon_client as client:
            rows = (await client.get("/api/videos")).json()
    (watch,) = rows
    (kept,) = watch["blocks"]
    assert [f["youtube_id"] for f in kept["items"]] == [_ID, "TLR-DEMO-02"]
    dropped = [r for r in caplog.records if r.name == "routers.videos"]
    assert len(dropped) == 1
    assert "watch" in dropped[0].getMessage() and "TLR-OLD-001" in dropped[0].getMessage()


@pytest.mark.asyncio
async def test_videos_keeps_the_films_when_only_the_gallery_s_own_fields_fail(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # An old over-length gallery title is not a film: the films still reach the sitemap.
    gallery = {"type": "video_gallery", "aspect": "16:9", "title": "x" * 500, "items": [_FILM]}
    db_session.add(_page("watch", [gallery]))
    await db_session.commit()
    with caplog.at_level(logging.WARNING, logger="routers.videos"):
        async with anon_client as client:
            rows = (await client.get("/api/videos")).json()
    (watch,) = rows
    assert [f["youtube_id"] for f in watch["blocks"][0]["items"]] == [_ID]
    assert any(r.name == "routers.videos" for r in caplog.records)


@pytest.mark.asyncio
async def test_videos_logs_a_single_film_it_drops(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    db_session.add(_page("watch", [{"type": "video", "youtube_id": "not-an-id"}]))
    await db_session.commit()
    with caplog.at_level(logging.WARNING, logger="routers.videos"):
        async with anon_client as client:
            assert (await client.get("/api/videos")).json() == []
    (record,) = [r for r in caplog.records if r.name == "routers.videos"]
    assert "watch" in record.getMessage() and "not-an-id" in record.getMessage()


@pytest.mark.asyncio
async def test_videos_keeps_the_first_films_of_a_gallery_over_the_cap_and_says_why(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    seed_home: Page,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Second cold review #5: a stored gallery over MAX_FILMS_PER_GALLERY (written around the
    edge, or before the cap) failed on `items`, the bare-frame retry failed the same way, and
    every film was dropped and logged as a bad film, hiding the real cause. The first
    MAX_FILMS_PER_GALLERY are kept, and the log line names the cap."""
    ids = [f"film{n:02d}abcde" for n in range(MAX_FILMS_PER_GALLERY + 3)]
    gallery = {"type": "video_gallery", "aspect": "16:9", "items": [{"youtube_id": i} for i in ids]}
    db_session.add(_page("watch", [gallery]))
    await db_session.commit()
    with caplog.at_level(logging.WARNING, logger="routers.videos"):
        async with anon_client as client:
            rows = (await client.get("/api/videos")).json()
    (watch,) = rows
    assert [f["youtube_id"] for f in watch["blocks"][0]["items"]] == ids[:MAX_FILMS_PER_GALLERY]
    lines = [r.getMessage() for r in caplog.records if r.name == "routers.videos"]
    assert any("over the cap" in line and "watch" in line for line in lines), lines
    assert not any("dropped a stored film" in line for line in lines), lines
