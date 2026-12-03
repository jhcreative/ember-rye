"""BACKLOG-0486 — `LocalStorage.save` never leaves a half-written file where a reader can see it.

The media route takes "the rendition file exists" as "the rendition is done", and serves it with
a year's immutable cache. The blog's cover warm renders in a second process beside the live
backend, so the same key can be written by one process while the other reads it. Saving into a
temporary sibling and renaming it over the target means a reader sees the old file or the whole
new one.
"""

from __future__ import annotations

from io import BytesIO
from pathlib import Path

import pytest

from core.storage import LocalStorage


class _BreaksMidway(BytesIO):
    """A source that hands over some bytes and then fails, like a render cut short."""

    def read(self, size: int | None = -1) -> bytes:
        if self.tell() > 0:
            raise OSError("render interrupted")
        return super().read(4)


def test_a_save_lands_whole_and_leaves_no_temporary(tmp_path: Path) -> None:
    storage = LocalStorage(str(tmp_path))

    storage.save("media/a.jpg@400-1x1-0.5-0.5.avif", BytesIO(b"whole rendition"), "image/avif")

    with storage.open("media/a.jpg@400-1x1-0.5-0.5.avif") as fh:
        assert fh.read() == b"whole rendition"
    assert sorted(p.name for p in (tmp_path / "media").iterdir()) == ["a.jpg@400-1x1-0.5-0.5.avif"]


def test_an_interrupted_save_keeps_the_old_file_and_cleans_up(tmp_path: Path) -> None:
    storage = LocalStorage(str(tmp_path))
    storage.save("media/a.jpg", BytesIO(b"the old bytes"), "image/jpeg")

    with pytest.raises(OSError, match="render interrupted"):
        storage.save("media/a.jpg", _BreaksMidway(b"the new bytes, never finished"), "image/jpeg")

    with storage.open("media/a.jpg") as fh:
        assert fh.read() == b"the old bytes"
    assert [p.name for p in (tmp_path / "media").iterdir()] == ["a.jpg"]


def test_an_interrupted_first_save_leaves_nothing_a_reader_could_take(tmp_path: Path) -> None:
    storage = LocalStorage(str(tmp_path))

    with pytest.raises(OSError):
        storage.save("media/b.jpg@900-1x1-0.5-0.5.webp", _BreaksMidway(b"partial"), "image/webp")

    assert not storage.exists("media/b.jpg@900-1x1-0.5-0.5.webp")
    assert list((tmp_path / "media").iterdir()) == []
