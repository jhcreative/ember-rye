"""Reference-instance seed media (ALBUM-07) — `core.bootstrap.ensure_seed_media`.

The risk here is not "does it insert a row". It is that this runs on EVERY boot of
every instance, so the failure modes are: it does something in a client instance (it
must not), it re-does its work (duplicate rows / re-stored bytes), it undoes an
author's decision (the cover they cleared comes back), or it stops the app from
starting. Each has a test below.

AC map (ALBUM-07):
  - A7.01 covers seeded for the reference build   → test_seeds_rows_bytes_and_covers
  - A7.02 one child stays coverless on purpose    → test_third_child_is_left_coverless
  - A7.03 client instance gets nothing            → test_empty_dir_is_a_no_op
                                                    test_missing_dir_is_a_no_op
  - A7.04 idempotent + never overwrites           → test_second_boot_is_a_no_op
                                                    test_author_cleared_cover_stays_cleared
                                                    test_author_chosen_cover_is_never_replaced
  - A7.05 rows look exactly like uploads          → test_seeded_row_matches_the_upload_shape
  - A7.08 non-image bytes are refused             → test_non_image_file_is_skipped_not_stored
  - Orly: never crashes a boot                    → test_unreadable_seed_dir_does_not_raise
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.bootstrap import _seed_media_id, ensure_seed_media
from core.config import Settings, get_settings
from models import Media, Page

pytestmark = pytest.mark.usefixtures("seed_home")

#: The two files the scaffold copies for a reference build, and the child slugs they
#: cover. Mirrors `core.bootstrap._SEED_COVERS` — stated independently here on purpose,
#: so a change to the mapping has to be made in both places deliberately.
COVERED = {"billie-night": "gallery_2_hermann.webp", "the-band-sessions": "gallery_6_band.webp"}
COVERLESS_CHILD = "winter-sessions"

def _webp() -> bytes:
    buf = BytesIO()
    Image.new("RGB", (4, 4), (10, 20, 30)).save(buf, format="WEBP", lossless=True)
    return buf.getvalue()


#: A real (tiny) WebP. A valid header used to be enough, because the seed only sniffed; since
#: BACKLOG-0514 it walks the container to strip its metadata, and refuses one it cannot walk.
#: A Pillow WebP carries no metadata, so the stored bytes are these bytes exactly.
WEBP_BYTES = _webp()


@pytest.fixture
def seed_dir(tmp_path: Path) -> Path:
    """A populated reference-build seed directory."""
    d = tmp_path / "seed_media"
    d.mkdir()
    for name in COVERED.values():
        (d / name).write_bytes(WEBP_BYTES)
    return d


def _settings(seed_dir: Path | str, media_root: Path) -> Settings:
    """The process settings with just these two fields overridden.

    Derived from `get_settings()` rather than constructed: Settings has required fields
    (DATABASE_URL, JWT_SECRET, the bootstrap admin) that pydantic reads from the env at
    runtime, so building a bare one is both a mypy --strict error and a second, divergent
    idea of what an instance's configuration is.
    """
    return get_settings().model_copy(
        update={"SEED_MEDIA_DIR": str(seed_dir), "MEDIA_ROOT": str(media_root)}
    )


@pytest.fixture
def media_root(tmp_path: Path) -> Path:
    d = tmp_path / "media"
    d.mkdir()
    return d


@pytest.fixture(autouse=True)
def _reset_storage_singleton() -> Iterator[None]:
    """`get_storage()` memoizes on settings; clear it so each test's MEDIA_ROOT is used."""
    from core import storage as storage_module

    get_storage = storage_module.get_storage
    if hasattr(get_storage, "cache_clear"):
        get_storage.cache_clear()
    yield
    if hasattr(get_storage, "cache_clear"):
        get_storage.cache_clear()


async def _seed_children(session: AsyncSession) -> None:
    """No-op: the demo pillar and its children are created BY the reference seed.

    Kept as a named call site rather than deleted, because every test below reads as
    "given a fresh instance, when the seed runs..." and the pages arriving is part of
    what is under test. Migration 0035 removed these pages from the CLIENT seed — a
    client site is Home/About/Privacy — so pre-creating them here would test a shape no
    instance is ever in, which is how the earlier version of this fixture produced two
    rows per slug and broke the cover lookup.
    """
    return None


async def _child(session: AsyncSession, slug: str) -> Page:
    """The demo child by slug, scoped under the album pillar the seed creates."""
    return (
        await session.execute(
            select(Page).where(
                Page.slug == slug,
                Page.parent_id.in_(
                    select(Page.id).where(Page.slug == "our-story", Page.parent_id.is_(None))
                ),
            )
        )
    ).scalar_one()


# ---- the client-instance path: this must do nothing ------------------------


async def test_empty_dir_is_a_no_op(
    db_session: AsyncSession, tmp_path: Path, media_root: Path
) -> None:
    """A generated CLIENT instance ships an empty `seed_media/`. Nothing may happen."""
    empty = tmp_path / "seed_media"
    empty.mkdir()
    await _seed_children(db_session)

    await ensure_seed_media(db_session, _settings(empty, media_root))

    assert (await db_session.execute(select(Media))).scalars().all() == []
    covers = (await db_session.execute(select(Page.thumbnail_media_id))).scalars().all()
    assert all(c is None for c in covers), "a client instance must get no covers at all"
    assert list(media_root.iterdir()) == []


async def test_missing_dir_is_a_no_op(
    db_session: AsyncSession, tmp_path: Path, media_root: Path
) -> None:
    """An instance without the directory at all behaves the same as an empty one."""
    await _seed_children(db_session)
    await ensure_seed_media(db_session, _settings(tmp_path / "nope", media_root))
    assert (await db_session.execute(select(Media))).scalars().all() == []


# ---- the reference-build path ----------------------------------------------


async def test_seeds_rows_bytes_and_covers(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.01 — rows, bytes on disk, and the two children pointed at them."""
    await _seed_children(db_session)

    await ensure_seed_media(db_session, _settings(seed_dir, media_root))

    rows = (await db_session.execute(select(Media))).scalars().all()
    assert len(rows) == len(COVERED)
    # The bytes must exist where the row says they do — a row without its file is the
    # broken-image failure this story exists to avoid.
    for row in rows:
        assert (media_root / row.storage_key).is_file()

    for slug, filename in COVERED.items():
        page = await _child(db_session, slug)
        assert page.thumbnail_media_id == str(_seed_media_id(filename))


async def test_third_child_is_left_coverless(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.02 — the reference instance demonstrates BOTH card forms, on purpose."""
    await _seed_children(db_session)
    await ensure_seed_media(db_session, _settings(seed_dir, media_root))

    page = await _child(db_session, COVERLESS_CHILD)
    assert page.thumbnail_media_id is None


async def test_seeded_row_matches_the_upload_shape(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.05 — indistinguishable from an upload, so every downstream surface
    (library, picker, crop route) treats it identically with no special-casing."""
    await _seed_children(db_session)
    await ensure_seed_media(db_session, _settings(seed_dir, media_root))

    row = (
        await db_session.execute(
            select(Media).where(Media.id == _seed_media_id("gallery_2_hermann.webp"))
        )
    ).scalar_one()
    assert row.filename == "gallery_2_hermann.webp"
    assert row.content_type == "image/webp"  # SNIFFED, not guessed from the extension
    assert row.size_bytes == len(WEBP_BYTES)
    assert row.storage_key.startswith("media/gallery-2-hermann-")
    assert row.storage_key.endswith(".webp")
    # The key carries no path separator beyond the single `media/` prefix.
    assert row.storage_key.count("/") == 1


# ---- idempotency + never-overwrite (the boot-time contract) ----------------


async def test_second_boot_is_a_no_op(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.04 — this runs on every boot. Twice must equal once."""
    await _seed_children(db_session)
    settings = _settings(seed_dir, media_root)

    await ensure_seed_media(db_session, settings)
    first = {r.id: r.storage_key for r in (await db_session.execute(select(Media))).scalars()}

    await ensure_seed_media(db_session, settings)
    second = {r.id: r.storage_key for r in (await db_session.execute(select(Media))).scalars()}

    assert first == second, "a second boot duplicated or rewrote the seeded media"


async def test_author_cleared_cover_stays_cleared(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.04 / PP-8 — the seed must never regress a decision the author made.

    Clearing a cover is a real editorial choice: the author wants the typographic
    card. A reboot that silently restores the photograph would overrule them.
    """
    await _seed_children(db_session)
    settings = _settings(seed_dir, media_root)
    await ensure_seed_media(db_session, settings)

    page = await _child(db_session, "billie-night")
    page.thumbnail_media_id = None
    await db_session.commit()

    await ensure_seed_media(db_session, settings)  # reboot

    await db_session.refresh(page)
    assert page.thumbnail_media_id is None, "the seed resurrected a cover the author cleared"


async def test_author_chosen_cover_is_never_replaced(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.04 — an author who picked their OWN cover keeps it across reboots."""
    await _seed_children(db_session)
    settings = _settings(seed_dir, media_root)
    await ensure_seed_media(db_session, settings)  # first boot creates the demo pages

    # The author replaces the seeded cover with one of their own.
    theirs = str(uuid.uuid4())
    page = await _child(db_session, "billie-night")
    page.thumbnail_media_id = theirs
    await db_session.commit()

    await ensure_seed_media(db_session, settings)  # reboot

    await db_session.refresh(page)
    assert page.thumbnail_media_id == theirs


# ---- refusals + the boot-safety guarantee ----------------------------------


async def test_non_image_file_is_skipped_not_stored(
    db_session: AsyncSession, tmp_path: Path, media_root: Path
) -> None:
    """The storage allowlist is the same one uploads use — bytes decide, not the name."""
    d = tmp_path / "seed_media"
    d.mkdir()
    (d / "not-really.webp").write_bytes(b"<svg>definitely not a raster image</svg>")
    await _seed_children(db_session)

    await ensure_seed_media(db_session, _settings(d, media_root))

    assert (await db_session.execute(select(Media))).scalars().all() == []
    assert list(media_root.iterdir()) == []


async def test_unreadable_seed_dir_does_not_raise(
    db_session: AsyncSession, tmp_path: Path, media_root: Path
) -> None:
    """Orly — a cosmetic seed must NEVER stop an instance from starting.

    An instance that will not boot is far worse than one showing typographic covers,
    so the step swallows its own failures and logs. Here the 'directory' is a file.
    """
    not_a_dir = tmp_path / "seed_media"
    not_a_dir.write_text("this is a file, not a directory")
    await _seed_children(db_session)

    await ensure_seed_media(db_session, _settings(not_a_dir, media_root))  # must not raise

    assert (await db_session.execute(select(Media))).scalars().all() == []


async def test_wiped_media_volume_is_restored_on_next_boot(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """AC-A7.03 — the bytes come back when the media volume is lost but the DB is not.

    Found by the truth-pass, not by a unit test: `docker compose down -v` wipes the
    media volume while the database survives (a bind mount locally, a separately
    restored volume in production). Keying "already seeded" on the ROW alone then skips
    the byte write, and every cover 404s against rows that still reference it — the
    broken-image state this story exists to avoid.

    The row's presence and the file's presence are separate questions, and the seed has
    to ask both.
    """
    await _seed_children(db_session)
    settings = _settings(seed_dir, media_root)
    await ensure_seed_media(db_session, settings)

    row = (
        await db_session.execute(
            select(Media).where(Media.id == _seed_media_id("gallery_2_hermann.webp"))
        )
    ).scalar_one()
    stored = media_root / row.storage_key
    assert stored.is_file()

    # The volume is wiped; the database is untouched.
    for f in (media_root / "media").iterdir():
        f.unlink()
    assert not stored.exists()

    await ensure_seed_media(db_session, settings)  # next boot

    assert stored.is_file(), "a wiped media volume was not restored on the next boot"
    # And it restored rather than duplicated: still exactly one row per seed image.
    rows = (await db_session.execute(select(Media))).scalars().all()
    assert len(rows) == len(COVERED)


async def test_restore_does_not_reassign_a_cleared_cover(
    db_session: AsyncSession, seed_dir: Path, media_root: Path
) -> None:
    """The byte restore must not smuggle the cover assignment back in with it.

    Restoring a lost file and re-deciding an author's cover are different acts; only
    the first is ours to do (PP-8).
    """
    await _seed_children(db_session)
    settings = _settings(seed_dir, media_root)
    await ensure_seed_media(db_session, settings)

    page = await _child(db_session, "billie-night")
    page.thumbnail_media_id = None
    await db_session.commit()

    for f in (media_root / "media").iterdir():
        f.unlink()
    await ensure_seed_media(db_session, settings)

    await db_session.refresh(page)
    assert page.thumbnail_media_id is None
