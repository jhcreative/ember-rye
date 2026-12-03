"""BACKLOG-0118 — a media row whose bytes are gone must be found before anything is measured.

Every case here runs against a REAL `LocalStorage` on a tmp directory, not a double. The
condition under test IS a disagreement between the database and the actual bytes, and a
storage double cannot disagree with itself — it would pass against an implementation that
never looks at the filesystem at all. Deleting a file out from under a committed row is the
whole point, so the test deletes a real file.

Strategy: docs/testing/2026-09-10-block-A-B-test-strategy.md §2.
"""

from __future__ import annotations

import uuid
from pathlib import Path

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.media_integrity import find_media_missing_bytes
from core.storage import LocalStorage
from models.media import Media

pytestmark = pytest.mark.asyncio


async def _add_row(
    session: AsyncSession, storage: LocalStorage, name: str, *, bytes_too: bool
) -> Media:
    """Insert one media row, optionally writing the bytes it names.

    `bytes_too=False` produces the 0118 condition directly: a committed row pointing at a key
    the storage backend has never heard of.
    """
    key = f"media/{uuid.uuid4()}.png"
    if bytes_too:
        import io

        storage.save(key, io.BytesIO(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32), "image/png")
    row = Media(
        filename=name,
        content_type="image/png",
        size_bytes=40,
        storage_key=key,
    )
    session.add(row)
    await session.flush()
    return row


@pytest.fixture
def storage(tmp_path: Path) -> LocalStorage:
    root = tmp_path / "media-root"
    root.mkdir()
    return LocalStorage(str(root))


async def test_a_consistent_library_reports_nothing(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    """Case 1 — the check must not be always-red, or case 2 proves nothing."""
    for n in range(3):
        await _add_row(db_session, storage, f"ok-{n}.png", bytes_too=True)

    assert await find_media_missing_bytes(db_session, storage) == []


async def test_a_row_whose_bytes_were_deleted_is_named(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    """Case 2 — the 0118 condition, reproduced exactly.

    This is the non-vacuous proof (the standard BACKLOG-0102 set): the assertion is made
    against the unfixed state of the world, not against a mocked signal. The row survives;
    the bytes do not — which is precisely what `down -v` does to a slug whose database is
    mounted outside the instance tree.
    """
    keeper = await _add_row(db_session, storage, "keeper.png", bytes_too=True)
    doomed = await _add_row(db_session, storage, "doomed.png", bytes_too=True)

    # The media volume goes away; the database does not.
    storage.delete(doomed.storage_key)

    missing = await find_media_missing_bytes(db_session, storage)

    assert len(missing) == 1
    assert str(doomed.id) in missing[0]
    assert "doomed.png" in missing[0]
    assert doomed.storage_key in missing[0]
    # The healthy row is not swept up with it.
    assert str(keeper.id) not in " ".join(missing)


async def test_the_measured_gatecheck_shape(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    """Case 3 — many rows, few files: `gatecheck` carried 42 rows against 2 stored files.

    Scaled down to 12/2 so the test stays fast; the shape is what matters, and the shape is
    that MOST of the library is orphaned rather than one unlucky row.
    """
    for n in range(2):
        await _add_row(db_session, storage, f"survivor-{n}.png", bytes_too=True)
    for n in range(10):
        await _add_row(db_session, storage, f"orphan-{n}.png", bytes_too=False)

    missing = await find_media_missing_bytes(db_session, storage)

    assert len(missing) == 10


async def test_an_empty_library_is_not_a_failure(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    """Case 4 — a fresh SEED=0 instance has no media at all. That is healthy, not broken.

    Worth an explicit test because the check runs on EVERY spinup, and a check that fails on
    the most common starting state would be turned off within a day.
    """
    assert await find_media_missing_bytes(db_session, storage) == []


async def test_bytes_without_a_row_are_deliberately_ignored(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    """Case 5 — the OTHER orphan is real, and out of scope on purpose.

    Bytes with no row are disk waste: nothing 404s, no test fails, nobody has paid an hour
    for them. Including them here would double the check's surface and let a spin-up fail for
    a reason nobody is currently paying. Asserted rather than merely stated, so that if a
    later change starts reporting them it is a deliberate decision and not a surprise.
    """
    import io

    storage.save("media/nobody-knows-me.png", io.BytesIO(b"\x89PNG\r\n\x1a\n"), "image/png")

    assert await find_media_missing_bytes(db_session, storage) == []
