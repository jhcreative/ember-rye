"""BACKLOG-0305 — `GET /api/media/{file}` ends its read before it waits to render.

The serve path is public. On a `?w=`/`?h=`/`?ar=` request whose rendition is not cached yet it
queues on `_VARIANT_RENDER_SEM` (4 slots) and then encodes in the threadpool. Before the fix
the request's `session.get(Media, ...)` left a transaction open on a pooled connection for that
whole wait, so N queued cold reads held N connections: Orly measured [6, 6, 5, 4, 3, 2] on
Postgres for six requests behind a one-slot stand-in. The pool is 15, so one address inside
the 600/min media budget could pin it behind the encoders and every page waited on the pool —
the 0236/0243 symptom by another road. The rule from 0243's root-cause note: **end the read
before you wait.**

These tests drive the real app (real session dependency, real `get_or_render_*`, real Pillow
encode into a temp LocalStorage) and replace only the render semaphore with a gate the test
holds shut until every request is queued on it. At that moment:

- no request session is in a transaction (dialect-agnostic, runs on the SQLite core suite);
- on Postgres, the engine's pool has nothing checked out (`pool.checkedout()`), which is the
  number Orly measured. SQLite's in-memory engine uses one static connection, so that count
  means nothing there and the Postgres assertion is skipped, not faked.

Red on the pre-fix code (proven 2026-10-01): every queued session `in_transaction()` and, on
Postgres 16, `pool.checkedout() == N`.
"""

from __future__ import annotations

import asyncio
import uuid
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import QueuePool

import core.serving as serving
import routers.media as media_router
from core.storage import LocalStorage
from models import Media


def _checked_out(engine: AsyncEngine) -> int:
    """Pooled connections checked out right now. Only a QueuePool counts them (Postgres runs
    AsyncAdaptedQueuePool, a subclass); every caller is already behind a Postgres check, so a
    different pool here is a wrong test setup and fails loudly rather than counting zero."""
    pool = engine.pool
    assert isinstance(pool, QueuePool), f"expected a QueuePool, got {type(pool).__name__}"
    return pool.checkedout()


N = 6  # Orly's probe size; any N > 1 shows the hold.


class _GatedRenderSem:
    """Stands in for `_VARIANT_RENDER_SEM`: counts arrivals, keeps every caller waiting until
    the test opens the gate, then lets them through one at a time (Orly's one-slot stand-in).
    While a caller waits here it is exactly where a cold read waits behind four busy encoders."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.gate = asyncio.Event()
        self.arrived = 0
        self._slot = asyncio.Semaphore(1)
        self._engine = engine
        self.checked_out_in_render: list[int] = []

    async def __aenter__(self) -> None:
        self.arrived += 1
        await self.gate.wait()
        await self._slot.acquire()
        if self._engine.dialect.name == "postgresql":
            self.checked_out_in_render.append(_checked_out(self._engine))

    async def __aexit__(self, *_exc: object) -> None:
        self._slot.release()


def _jpeg(width: int = 800, height: int = 600) -> bytes:
    buf = BytesIO()
    Image.new("RGB", (width, height), (90, 120, 150)).save(buf, format="JPEG")
    return buf.getvalue()


@pytest.fixture
def media_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    storage = LocalStorage(str(tmp_path))
    monkeypatch.setattr(media_router, "get_storage", lambda: storage)
    monkeypatch.setattr(serving, "get_storage", lambda: storage)
    return tmp_path


async def _seed(db_session: AsyncSession, root: Path, n: int) -> list[uuid.UUID]:
    (root / "media").mkdir(parents=True, exist_ok=True)
    data = _jpeg()
    ids: list[uuid.UUID] = []
    for _ in range(n):
        mid = uuid.uuid4()
        key = f"media/{mid}.jpg"
        (root / key).write_bytes(data)
        db_session.add(
            Media(
                id=mid,
                filename="x.jpg",
                content_type="image/jpeg",
                size_bytes=len(data),
                storage_key=key,
            )
        )
        ids.append(mid)
    await db_session.commit()
    return ids


async def _queue_cold_reads(
    client: httpx.AsyncClient,
    sem: _GatedRenderSem,
    urls: list[str],
    recorded: list[AsyncSession],
    engine: AsyncEngine,
) -> tuple[list[httpx.Response], list[bool], int | None]:
    """Fire every URL at once, wait until all are parked on the render gate, sample who holds
    a connection, then open the gate and collect the responses."""
    tasks = [asyncio.create_task(client.get(u, headers={"accept": "image/webp"})) for u in urls]
    try:
        for _ in range(1000):  # ≤ 10 s; arrivals take milliseconds
            if sem.arrived >= len(urls) or any(t.done() for t in tasks):
                break
            await asyncio.sleep(0.01)
        assert sem.arrived == len(urls), f"only {sem.arrived}/{len(urls)} reached the render wait"
        held = [s.in_transaction() for s in recorded]
        checked = _checked_out(engine) if engine.dialect.name == "postgresql" else None
    finally:
        sem.gate.set()
        responses = await asyncio.gather(*tasks)
    return list(responses), held, checked


@pytest.mark.parametrize(
    "query",
    ["w=400", "h=150", "w=400&ar=3x2"],
    ids=["width", "height", "crop"],
)
async def test_queued_cold_variant_reads_hold_no_connection(
    query: str,
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    recorded_sessions: list[AsyncSession],
    _test_engine: AsyncEngine,
    media_root: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-1: N cold reads parked on the render semaphore hold no session transaction, and on
    Postgres no pooled connection. Red before the fix: N of N held, `checkedout() == N`."""
    if "ar=" in query:
        ar = query.split("ar=", 1)[1]
        w = int(query.split("w=", 1)[1].split("&", 1)[0])
        assert ar in media_router.CROP_ASPECTS and w in media_router.CROP_VARIANT_WIDTHS
    ids = await _seed(db_session, media_root, N)
    sem = _GatedRenderSem(_test_engine)
    monkeypatch.setattr(media_router, "_VARIANT_RENDER_SEM", sem)

    async with anon_client as c:
        responses, held, checked = await _queue_cold_reads(
            c,
            sem,
            [f"/api/media/{mid}.jpg?{query}" for mid in ids],
            recorded_sessions,
            _test_engine,
        )

    assert [r.status_code for r in responses] == [200] * N, [r.text for r in responses]
    # The renders really ran: a WebP rendition, not the original falling through.
    assert {r.headers["content-type"] for r in responses} == {"image/webp"}
    assert len(held) == N, f"expected {N} request sessions, saw {len(held)}"
    assert not any(held), f"{sum(held)}/{N} queued requests still held their read: {held}"
    if checked is not None:
        assert checked == 0, f"{checked} pooled connections checked out with {N} reads queued"
        assert sem.checked_out_in_render and max(sem.checked_out_in_render) == 0, (
            sem.checked_out_in_render
        )


async def test_a_missing_row_is_still_a_404_and_holds_nothing(
    anon_client: httpx.AsyncClient,
    recorded_sessions: list[AsyncSession],
    _test_engine: AsyncEngine,
    media_root: Path,
) -> None:
    """The 404 decision stays before the release: an unknown uuid never reaches the render."""
    async with anon_client as c:
        r = await c.get(f"/api/media/{uuid.uuid4()}.jpg?w=400")
    assert r.status_code == 404
    assert not any(s.in_transaction() for s in recorded_sessions)
    if _test_engine.dialect.name == "postgresql":
        assert _checked_out(_test_engine) == 0
