"""BACKLOG-0198: a portrait is named to the media-delete walk, and reads back with its alt."""

from __future__ import annotations

import uuid

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from models import Media
from modules.providers.backend.media_refs import media_referrers
from modules.providers.backend.models import Provider


async def test_a_portrait_is_named(db_session: AsyncSession) -> None:
    mid = uuid.uuid4()
    db_session.add(
        Media(
            id=mid,
            filename="p.png",
            content_type="image/png",
            size_bytes=10,
            storage_key=f"media/{mid}.png",
        )
    )
    db_session.add(Provider(slug="ana", name="Ana", image_media_id=mid))
    await db_session.commit()
    index = await media_referrers(db_session)
    assert [(r.kind, r.label, r.href) for r in index[str(mid).lower()]] == [
        ("provider_portrait", "Provider: Ana (ana) — portrait", None)
    ]
    assert list(index) == [str(mid).lower()]


async def test_a_portrait_reads_back_with_its_library_alt(
    db_session: AsyncSession, anon_client: httpx.AsyncClient
) -> None:
    """The public list carries the portrait's own alt (`media.alt`), and None where none is written.

    It used to hard-code alt=None on the belief that media had no alt column; a picture
    described in the library then reached every directory card and code page undescribed.
    """
    described, bare = uuid.uuid4(), uuid.uuid4()
    for mid, alt in ((described, "A red drum kit on a dark stage."), (bare, None)):
        db_session.add(
            Media(
                id=mid,
                filename="p.png",
                content_type="image/png",
                size_bytes=10,
                storage_key=f"media/{mid}.png",
                alt=alt,
            )
        )
    db_session.add(Provider(slug="ana", name="Ana", image_media_id=described))
    db_session.add(Provider(slug="ben", name="Ben", image_media_id=bare))
    await db_session.commit()
    async with anon_client as anon:
        resp = await anon.get("/api/modules/providers")
    assert resp.status_code == 200, resp.text
    alts = {p["slug"]: p["image"]["alt"] for p in resp.json()}
    assert alts == {"ana": "A red drum kit on a dark stage.", "ben": None}
