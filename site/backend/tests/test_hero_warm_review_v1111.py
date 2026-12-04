"""The v1.1.11 review's fixes to the hero warm (BACKLOG-0594).

S1 (Cesar)  the importer starts the warm detached and returns without awaiting it: the import
            runs inside deploy-box.sh's outage window, and every second it waits is a second
            the site is down → test_the_import_returns_without_awaiting_the_warm,
            test_the_import_warm_is_a_detached_hero_warm_process
L2 (Orly)   page-save warms queue one at a time, and the preview's full decode holds one of the
            route's render slots like every other decode
            → test_two_page_save_warms_never_decode_at_once
"""

from __future__ import annotations

import asyncio
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

import core.hero_warm as hero_warm
import routers.media as media_router
from core.portability import importer


async def test_the_import_returns_without_awaiting_the_warm(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A warm that would never finish must not hold the import: the importer returns, and it has
    started the warm (the starter was called) and said so in one line."""
    never = asyncio.Event()

    async def warm_forever(*_a: object, **_k: object) -> Any:
        await never.wait()

    monkeypatch.setattr(hero_warm, "warm_all", warm_forever)
    started: list[bool] = []

    def fake_start() -> str:
        started.append(True)
        return "hero warm: started in the background (docker compose logs backend)"

    monkeypatch.setattr(hero_warm, "start_import_warm", fake_start, raising=False)
    monkeypatch.setattr(importer, "start_import_warm", fake_start, raising=False)

    export: dict[str, Any] = {"schema_version": 1, "content": {"users": []}}

    class Session:
        async def __aenter__(self) -> Session:
            return self

        async def __aexit__(self, *_a: object) -> None:
            return None

        async def commit(self) -> None:
            return None

    async def nothing(*_a: object, **_k: object) -> None:
        return None

    async def written(*_a: object, **_k: object) -> dict[str, int]:
        return {"pages": 2, "media": 3}

    monkeypatch.setattr(importer, "read_export", lambda _src: export)
    monkeypatch.setattr(importer, "async_session_factory", Session)
    monkeypatch.setattr(importer, "verify_importable", nothing)
    monkeypatch.setattr(importer, "apply_import", written)
    monkeypatch.setattr(importer, "record_import_event", nothing)
    monkeypatch.setattr(importer, "report_accounts_without_password", lambda _u: None)
    monkeypatch.setattr(importer, "classify_modules", lambda _e: {})
    monkeypatch.setattr(importer, "needs_source_materialize", lambda _e: False)

    try:
        code = await asyncio.wait_for(
            importer._main(["--from", str(tmp_path), "--replace"]), timeout=2
        )
    except TimeoutError:
        pytest.fail("the importer awaited the hero warm: the import waits on every encode")
    assert code == 0
    assert started == [True]
    out = capsys.readouterr().out.splitlines()
    assert out[0].startswith("imported schema v1")
    assert out[1] == "hero warm: started in the background (docker compose logs backend)"
    # The count gate (scripts/lib/import-counts.py) still finds its lines.
    assert "  pages: 2" in out and "  media: 3" in out


def test_the_import_warm_is_a_detached_hero_warm_process(monkeypatch: pytest.MonkeyPatch) -> None:
    """The warm the importer starts is `python -m core.hero_warm` (the same pass, unchanged), in
    its own session so the import's exit does not take it down, run from the backend root."""
    calls: list[tuple[list[str], dict[str, Any]]] = []

    class FakePopen:
        def __init__(self, argv: list[str], **kw: Any) -> None:
            calls.append((argv, kw))

    monkeypatch.setattr(subprocess, "Popen", FakePopen)
    line = hero_warm.start_import_warm()
    assert line.startswith("hero warm: started in the background")
    [(argv, kw)] = calls
    assert argv == [sys.executable, "-m", "core.hero_warm"]
    assert kw["start_new_session"] is True
    assert kw["stdin"] is subprocess.DEVNULL
    assert kw["stderr"] is subprocess.STDOUT
    assert Path(kw["cwd"], "core", "hero_warm.py").is_file()


def test_a_warm_that_cannot_start_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_a: object, **_k: object) -> None:
        raise OSError("no such interpreter")

    monkeypatch.setattr(subprocess, "Popen", refuse)
    assert hero_warm.start_import_warm().startswith("hero warm: did not start:")


async def test_two_page_save_warms_never_decode_at_once(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from core.storage import LocalStorage

    storage = LocalStorage(str(tmp_path))
    for name in ("a", "b"):
        (tmp_path / "media").mkdir(exist_ok=True)
        (tmp_path / "media" / f"{name}.jpg").write_bytes(b"not decoded here")
    monkeypatch.setattr(media_router, "_variant_cached", lambda *_a: True)  # every rung on disk

    lock = threading.Lock()
    live = 0
    peak = 0
    slots_free: list[int] = []

    def slow_preview(_data: bytes, _fx: float, _fy: float) -> None:
        nonlocal live, peak
        with lock:
            live += 1
            peak = max(peak, live)
            slots_free.append(media_router._VARIANT_RENDER_SEM._value)
        time.sleep(0.2)
        with lock:
            live -= 1

    monkeypatch.setattr(hero_warm, "compute_preview", slow_preview)
    await asyncio.gather(
        hero_warm.warm_hero(storage, "media/a.jpg", 0.5, 0.5),
        hero_warm.warm_hero(storage, "media/b.jpg", 0.3, 0.7),
    )
    assert len(slots_free) == 2
    assert peak == 1, "two warms decoded their originals at once"
    assert slots_free == [3, 3], "the preview's decode ran outside the route's render semaphore"
