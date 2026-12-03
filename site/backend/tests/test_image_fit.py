"""BACKLOG-0201 — an Image block may be the shape it is.

The contract under test, and why each piece is pinned here rather than trusted:

  - AC-1 · `fit` DEFAULTS TO COVER. Every Image block stored before this ticket has no
    `fit` key in its jsonb. It must read back as "cover", or every existing site changes
    shape on upgrade — the one thing John's ruling says must not happen.
  - AC-1 · THE VOCABULARY IS CLOSED. `fit` is a Literal; a third value 422s at the edge
    rather than reaching a renderer that only knows two.
  - AC-2 · THE PAGE READ CARRIES THE INTRINSIC PAIR for its "whole image" blocks. The
    site-settings sidecar covers gallery media only, so without `PageRead.media_dimensions`
    the renderer could never know a body image's true box. Scoped to contain-fit ids the
    payload already discloses (never the library), and absent — not zero — when unknown.
"""

from __future__ import annotations

import uuid

import httpx
import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media, Page
from schemas.blocks import ImageBlock, PageBlock

_block: TypeAdapter[PageBlock] = TypeAdapter(PageBlock)


# --- schema: default, round trip, closed vocabulary ---------------------------------


def test_image_block_without_fit_reads_as_cover() -> None:
    """A block stored before BACKLOG-0201 — no `fit` key at all — is today's crop."""
    block = _block.validate_python({"type": "image", "media_id": "m-1", "alt": "a portrait"})
    assert isinstance(block, ImageBlock)
    assert block.fit == "cover"


def test_image_block_fit_contain_round_trips() -> None:
    """Validate → dump (the router's write path) → validate (its read path) keeps `contain`."""
    block = _block.validate_python(
        {"type": "image", "media_id": "m-1", "alt": "a portrait", "fit": "contain"}
    )
    dumped = _block.dump_python(block, mode="json")
    assert dumped["fit"] == "contain"
    again = _block.validate_python(dumped)
    assert isinstance(again, ImageBlock)
    assert again.fit == "contain"


def test_image_block_default_is_written_on_dump() -> None:
    """The write path dumps the default too, so a block saved after this ticket says what
    it is in the stored row instead of relying on the reader's default."""
    block = _block.validate_python({"type": "image", "gallery_name": "event-recap"})
    assert _block.dump_python(block, mode="json")["fit"] == "cover"


@pytest.mark.parametrize("bad", ["fill", "Contain", "", None, 1])
def test_image_block_rejects_an_unknown_fit(bad: object) -> None:
    with pytest.raises(ValidationError):
        _block.validate_python({"type": "image", "media_id": "m-1", "alt": "a", "fit": bad})


# --- the page read's media_dimensions sidecar ---------------------------------------


async def _media(session: AsyncSession, width: int | None, height: int | None) -> str:
    row = Media(
        id=uuid.uuid4(),
        filename="p.png",
        content_type="image/png",
        size_bytes=1,
        storage_key=f"media/p-{uuid.uuid4()}.png",
        width=width,
        height=height,
    )
    session.add(row)
    await session.flush()
    return str(row.id)


async def _published(session: AsyncSession, blocks: list[dict[str, object]]) -> None:
    session.add(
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
            content_mode="blocks",
            blocks=blocks,
        )
    )
    await session.commit()


@pytest.mark.asyncio
async def test_page_read_carries_dimensions_for_contain_blocks_only(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    portrait = await _media(db_session, 600, 1034)  # the rsb-991 worst case
    cropped = await _media(db_session, 1200, 800)
    unknown = await _media(db_session, None, None)  # backfill has not run
    await _published(
        db_session,
        [
            {"type": "image", "media_id": portrait, "alt": "tall", "fit": "contain"},
            {"type": "image", "media_id": cropped, "alt": "wide", "fit": "cover"},
            {"type": "image", "media_id": unknown, "alt": "unknown", "fit": "contain"},
            # A pre-0201 row: no `fit` key. It must read back as cover, and it must not
            # be looked up — a cover block consumes no dimensions.
            {"type": "image", "media_id": cropped, "alt": "legacy"},
        ],
    )
    async with anon_client as client:
        resp = await client.get("/api/pages/about")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert [b["fit"] for b in body["blocks"]] == ["contain", "cover", "contain", "cover"]
    # Known contain → present with its TRUE pair; unknown → ABSENT (never zero); cover →
    # never looked up, so never disclosed here either.
    assert body["media_dimensions"] == {portrait: {"width": 600, "height": 1034}}


@pytest.mark.asyncio
async def test_page_read_without_contain_blocks_has_an_empty_sidecar(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    cropped = await _media(db_session, 1200, 800)
    await _published(db_session, [{"type": "image", "media_id": cropped, "alt": "wide"}])
    async with anon_client as client:
        resp = await client.get("/api/pages/about")
    assert resp.status_code == 200, resp.text
    assert resp.json()["media_dimensions"] == {}


@pytest.mark.asyncio
async def test_put_stores_and_returns_the_chosen_fit(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, seed_home: Page
) -> None:
    """The editor's choice survives the real write path: PUT → jsonb → read."""
    portrait = await _media(db_session, 600, 1034)
    await _published(db_session, [])
    body = {
        "title": "About",
        "html": "",
        "js": "",
        "scss": "",
        "content_mode": "blocks",
        "blocks": [{"type": "image", "media_id": portrait, "alt": "tall", "fit": "contain"}],
    }
    async with admin_client as client:
        resp = await client.put("/api/pages/about", json=body)
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks"][0]["fit"] == "contain"
    assert resp.json()["media_dimensions"] == {portrait: {"width": 600, "height": 1034}}

    stored = (
        await db_session.execute(select(Page.blocks).where(Page.slug == "about"))
    ).scalar_one()
    assert stored[0]["fit"] == "contain"
