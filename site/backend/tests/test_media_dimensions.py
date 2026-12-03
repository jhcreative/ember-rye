"""Intrinsic media dimensions (MEDIA-DIM, BACKLOG-0111).

Why each of these exists, rather than "we added two columns":

  - The BACKFILL runs on every boot of every instance. Its failure modes are the same
    shape as `ensure_seed_media`'s and are tested the same way: it must not re-do its
    work, must not raise on bad storage or bad bytes, and must not be able to stop an
    instance from starting.
  - An unknown dimension must render as NOTHING, never a guessed default. A wrong ratio
    on a logo wall visibly squashes a wordmark on first paint, which is worse than the
    reflow it was meant to fix (PQ-5).
  - The site-settings sidecar is what actually reaches the public renderer, so "the
    column exists" proves nothing on its own.
"""

from __future__ import annotations

import uuid
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import backfill_media_dimensions
from core.config import Settings, get_settings
from core.images import probe_dimensions
from models import Media

pytestmark = pytest.mark.usefixtures("seed_home")


def _png(width: int, height: int) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (10, 20, 30)).save(buf, format="PNG")
    return buf.getvalue()


def _settings(media_root: Path) -> Settings:
    return get_settings().model_copy(update={"MEDIA_ROOT": str(media_root)})


async def _row(session: AsyncSession, key: str, **kw: object) -> Media:
    record = Media(
        id=uuid.uuid4(),
        filename=key.rsplit("/", 1)[-1],
        content_type="image/png",
        size_bytes=1,
        storage_key=key,
        **kw,
    )
    session.add(record)
    await session.flush()
    return record


# --- probe_dimensions ---------------------------------------------------------------


def test_probe_returns_the_intrinsic_pair() -> None:
    assert probe_dimensions(_png(1207, 300)) == (1207, 300)


def test_probe_returns_none_for_non_image_bytes() -> None:
    """None, not an exception: callers are recording provenance, not validating an
    upload. The upload path keeps its own validation and is unchanged."""
    assert probe_dimensions(b"not an image at all") is None


def test_probe_returns_none_for_a_declared_decompression_bomb() -> None:
    """The bomb bound is the shared guard `_open_header` owns. A probe must not become a
    second, weaker door into the same decode (GALLERY-02 / Orly) — and it must refuse
    from the HEADER, without ever allocating the pixels."""
    bomb = Image.new("RGB", (1, 1))
    buf = BytesIO()
    bomb.save(buf, format="PNG")
    data = bytearray(buf.getvalue())
    # Rewrite the IHDR width/height to 60000x60000 (3.6e9 px, past MAX_DECODE_PIXELS).
    ihdr = data.index(b"IHDR") + 4
    data[ihdr : ihdr + 8] = (60000).to_bytes(4, "big") + (60000).to_bytes(4, "big")
    assert probe_dimensions(bytes(data)) is None


# --- the backfill -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_backfill_populates_null_rows(db_session: AsyncSession, tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    key = "media/a.png"
    (tmp_path / "media").mkdir(parents=True, exist_ok=True)
    (tmp_path / key).write_bytes(_png(640, 480))
    record = await _row(db_session, key)
    assert record.width is None

    counts = await backfill_media_dimensions(db_session, settings)

    assert counts == {"populated": 1, "missing": 0, "undecodable": 0}
    written = (
        await db_session.execute(select(Media).where(Media.id == record.id))
    ).scalar_one()
    assert (written.width, written.height) == (640, 480)


@pytest.mark.asyncio
async def test_backfill_is_idempotent(db_session: AsyncSession, tmp_path: Path) -> None:
    """Selects only `WHERE width IS NULL`, so the second boot does no work at all. This
    is what makes it safe to run in the startup lifespan of every instance forever."""
    settings = _settings(tmp_path)
    (tmp_path / "media").mkdir(parents=True, exist_ok=True)
    (tmp_path / "media/a.png").write_bytes(_png(320, 200))
    await _row(db_session, "media/a.png")

    first = await backfill_media_dimensions(db_session, settings)
    second = await backfill_media_dimensions(db_session, settings)

    assert first["populated"] == 1
    assert second == {"populated": 0, "missing": 0, "undecodable": 0}


@pytest.mark.asyncio
async def test_backfill_counts_missing_bytes_and_leaves_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """A row whose bytes are gone is a real condition the exporter already models as
    `media_missing_bytes` — not a hypothetical, and not a reason to fail a boot."""
    record = await _row(db_session, "media/gone.png")

    counts = await backfill_media_dimensions(db_session, _settings(tmp_path))

    assert counts == {"populated": 0, "missing": 1, "undecodable": 0}
    assert record.width is None and record.height is None


@pytest.mark.asyncio
async def test_backfill_counts_undecodable_and_leaves_null(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    settings = _settings(tmp_path)
    (tmp_path / "media").mkdir(parents=True, exist_ok=True)
    (tmp_path / "media/bad.png").write_bytes(b"this is not a png")
    record = await _row(db_session, "media/bad.png")

    counts = await backfill_media_dimensions(db_session, settings)

    assert counts == {"populated": 0, "missing": 0, "undecodable": 1}
    assert record.width is None and record.height is None


@pytest.mark.asyncio
async def test_backfill_never_raises_and_finishes_the_rest(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """One bad row must not strand the good ones behind it, and must not propagate — the
    rule the seed step next to it already states: a provenance pass cannot be allowed to
    stop an instance from starting."""
    settings = _settings(tmp_path)
    (tmp_path / "media").mkdir(parents=True, exist_ok=True)
    (tmp_path / "media/good.png").write_bytes(_png(100, 50))
    (tmp_path / "media/bad.png").write_bytes(b"garbage")
    good = await _row(db_session, "media/good.png")
    await _row(db_session, "media/bad.png")
    await _row(db_session, "media/gone.png")

    counts = await backfill_media_dimensions(db_session, settings)

    assert counts == {"populated": 1, "missing": 1, "undecodable": 1}
    assert (good.width, good.height) == (100, 50)


# --- the API surfaces ---------------------------------------------------------------


class _MemStorage:
    """In-memory storage — the test backend (real MEDIA_ROOT is /data, read-only here).
    Same seam `test_site_icons.py` uses; patched on the media router so an upload can
    actually store bytes under test."""

    def __init__(self) -> None:
        self.blobs: dict[str, bytes] = {}

    def save(self, key: str, fh: BytesIO, content_type: str) -> None:
        self.blobs[key] = fh.read()

    def open(self, key: str) -> BytesIO:
        if key not in self.blobs:
            raise FileNotFoundError(key)
        return BytesIO(self.blobs[key])

    def delete(self, key: str) -> None:
        self.blobs.pop(key, None)

    def url_for(self, storage_key: str) -> str:
        return f"/api/media/{storage_key}"


@pytest.fixture
def mem_storage(monkeypatch: pytest.MonkeyPatch) -> _MemStorage:
    import routers.media as media_router

    mem = _MemStorage()
    monkeypatch.setattr(media_router, "get_storage", lambda: mem)
    return mem


@pytest.mark.asyncio
async def test_upload_records_dimensions_and_read_exposes_them(
    admin_client: httpx.AsyncClient,
    mem_storage: _MemStorage,
) -> None:
    resp = await admin_client.post(
        "/api/media",
        files={"file": ("logo.png", _png(483, 120), "image/png")},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert (body["width"], body["height"]) == (483, 120)


@pytest.mark.asyncio
async def test_site_settings_sidecar_carries_known_and_omits_unknown(
    admin_client: httpx.AsyncClient,
    db_session: AsyncSession,
    mem_storage: _MemStorage,
) -> None:
    """The sidecar is what actually reaches the public renderer. An id with unknown
    dimensions must be ABSENT rather than zero — the consumer's test is presence, and a
    zero would put `width="0"` into real markup."""
    known = await admin_client.post(
        "/api/media", files={"file": ("known.png", _png(300, 90), "image/png")}
    )
    assert known.status_code == 201, known.text
    known_id = known.json()["id"]

    unknown = (
        await db_session.execute(select(Media).where(Media.id == uuid.UUID(known_id)))
    ).scalar_one()
    other = Media(
        id=uuid.uuid4(),
        filename="unknown.png",
        content_type="image/png",
        size_bytes=1,
        storage_key="media/unknown.png",
    )
    db_session.add(other)
    await db_session.flush()
    assert unknown.width == 300

    put = await admin_client.put(
        "/api/site-settings",
        json={
            "galleries": [
                {
                    "name": "partners",
                    "layout": "logos",
                    "items": [
                        {"media_id": known_id, "alt": "Known"},
                        {"media_id": str(other.id), "alt": "Unknown"},
                    ],
                }
            ]
        },
    )
    assert put.status_code == 200, put.text
    dims = put.json()["media_dimensions"]

    assert dims[known_id] == {"width": 300, "height": 90}
    assert str(other.id) not in dims


# --- The page sidecar (BACKLOG-0111's last producer) --------------------------------


async def _page_with_blocks(session: AsyncSession, slug: str, blocks: list[object]) -> None:
    """A published blocks-mode page written straight to the row, as the importer would.

    Through the ORM rather than a PUT on purpose: the importer writes `pages.blocks` with no
    Pydantic validation, and the read path has to hold up against what the COLUMN can
    carry, not only against what a PUT would have accepted.
    """
    from models import Page

    session.add(
        Page(
            id=uuid.uuid4(),
            slug=slug,
            title=slug.title(),
            html="",
            js="",
            scss="",
            sort_order=1,
            status="published",
            content_mode="blocks",
            blocks=blocks,
        )
    )
    await session.commit()


def _section_with_figure(media_id: str) -> dict[str, object]:
    return {
        "type": "section",
        "headline": {"type": "h2", "inlines": [{"text": "Heading"}]},
        "image": {
            "type": "figure",
            "media_id": media_id,
            "alt": "a florist at the bench",
            "placement": "float-left",
        },
        "content": [{"type": "p", "inlines": [{"text": "Body."}]}],
    }


@pytest.mark.asyncio
async def test_page_sidecar_carries_the_figure_and_omits_unknown(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """The figure's pair reaches the ANONYMOUS public read — the one the renderer makes —
    and an id with unknown dimensions is absent, never zero (same contract as the gallery
    sidecar above)."""
    known = await _row(db_session, "media/figure.png", width=1600, height=1067)
    unknown = await _row(db_session, "media/unknown.png")
    await db_session.commit()
    await _page_with_blocks(
        db_session,
        "about",
        [_section_with_figure(str(known.id)), _section_with_figure(str(unknown.id))],
    )

    resp = await anon_client.get("/api/pages/about")
    assert resp.status_code == 200, resp.text
    dims = resp.json()["media_dimensions"]

    assert dims == {str(known.id): {"width": 1600, "height": 1067}}


@pytest.mark.asyncio
async def test_page_sidecar_is_empty_for_a_page_naming_no_media(
    anon_client: httpx.AsyncClient,
) -> None:
    """A page with no block media reads `{}` — present and empty, so the consumer's
    presence test is the only branch it ever needs."""
    resp = await anon_client.get("/api/pages/home")
    assert resp.status_code == 200, resp.text
    assert resp.json()["media_dimensions"] == {}


@pytest.mark.asyncio
async def test_page_sidecar_survives_hostile_ids_and_non_positive_pairs(
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """The column is opaque jsonb the importer writes unvalidated. A malformed id must be
    skipped, not 500 the public read; a negative pair must never reach markup (Orly, F-3 —
    the lookup is shared with the gallery sidecar, so this proves the page path inherits
    it rather than re-implementing it)."""
    bad = await _row(db_session, "media/bad.png", width=-1, height=-2)
    await db_session.commit()
    await _page_with_blocks(
        db_session,
        "hostile",
        [
            _section_with_figure("not-a-uuid"),
            _section_with_figure(str(bad.id)),
        ],
    )

    resp = await anon_client.get("/api/pages/hostile")
    assert resp.status_code == 200, resp.text
    assert resp.json()["media_dimensions"] == {}
