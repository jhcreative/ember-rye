"""BACKLOG-0514 done-when 2, and Orly's condition 4: the library already stored, and the importer.

Uploads strip from now on; the originals already in a site's library do not, and neither does an
import, whose sha256 check against the export is an integrity control (C4). The one-off command
cleans them, and it is dry-run first: it reports what it would change before it changes
anything, and it writes only with `--apply`. Running it on a live site is John's go (OPS-5);
these tests run it against fixtures and the test database only.
"""

from __future__ import annotations

import io
import uuid
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import core.portability.export as export_mod
import core.portability.importer as importer_mod
from core.media_metadata_backfill import strip_library
from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import apply_import, verify_importable
from core.storage import LocalStorage
from models import Media
from tests.fixtures.metadata.build import LEAKS

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "metadata"


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(export_mod, "get_storage", lambda: s)
    monkeypatch.setattr(importer_mod, "get_storage", lambda: s)
    return s


def _clean_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 6), (20, 30, 200)).save(buf, format="PNG")
    return buf.getvalue()


async def _row(
    db: AsyncSession,
    storage: LocalStorage,
    name: str,
    data: bytes | None,
    dims: tuple[int, int] | None,
) -> Media:
    mid = uuid.uuid4()
    ext = name.rsplit(".", 1)[1]
    key = f"media/{name.rsplit('.', 1)[0]}-{mid}.{ext}"
    if data is not None:
        storage.save(key, io.BytesIO(data), "image/jpeg" if ext == "jpg" else f"image/{ext}")
    row = Media(
        id=mid,
        filename=name,
        content_type="image/jpeg" if ext == "jpg" else f"image/{ext}",
        size_bytes=len(data) if data else 1,
        storage_key=key,
        width=dims[0] if dims else None,
        height=dims[1] if dims else None,
    )
    db.add(row)
    await db.commit()
    return row


async def _library(db: AsyncSession, storage: LocalStorage) -> dict[str, Media]:
    phone = (FIXTURES / "phone.jpg").read_bytes()
    rows = {
        "phone": await _row(db, storage, "phone.jpg", phone, (64, 48)),
        # Stored before C2: the size recorded unrotated, as hrh-anvil-hammer's is.
        "rotated": await _row(
            db, storage, "rotated.jpg", (FIXTURES / "rotated.jpg").read_bytes(), (400, 300)
        ),
        "clean": await _row(db, storage, "clean.png", _clean_png(), (8, 6)),
        "gone": await _row(db, storage, "gone.png", None, None),
    }
    # A rendition cached beside the phone original, as the serve route leaves one.
    storage.save(f"{rows['phone'].storage_key}@400.webp", io.BytesIO(b"cached"), "image/webp")
    return rows


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        str(p.relative_to(root)): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()
    }


@pytest.mark.asyncio
async def test_the_dry_run_reports_every_change_and_writes_nothing(
    db_session: AsyncSession, storage: LocalStorage, tmp_path: Path
) -> None:
    rows = await _library(db_session, storage)
    before_files = _snapshot(tmp_path / "store")
    before_rows = {k: (r.storage_key, r.size_bytes, r.width, r.height) for k, r in rows.items()}

    report = await strip_library(db_session, storage, apply=False)

    by_id = {o.media_id: o for o in report}
    assert by_id[str(rows["phone"].id)].action == "would strip"
    dropped = " ".join(by_id[str(rows["phone"].id)].dropped)
    for label in ("GPS", "Exif sub-IFD", "IFD1", "Photoshop"):
        assert label in dropped
    for label in ("COM", "MPF", "after the image end", "APP11"):
        assert label in dropped
    assert by_id[str(rows["rotated"].id)].action == "would strip"
    assert by_id[str(rows["rotated"].id)].dims_after == (300, 400)
    assert by_id[str(rows["clean"].id)].action == "clean"
    assert by_id[str(rows["gone"].id)].action == "missing"

    assert _snapshot(tmp_path / "store") == before_files
    for key, r in rows.items():
        await db_session.refresh(r)
        assert (r.storage_key, r.size_bytes, r.width, r.height) == before_rows[key]


@pytest.mark.asyncio
async def test_apply_strips_moves_to_a_fresh_key_and_removes_the_old_original(
    db_session: AsyncSession, storage: LocalStorage
) -> None:
    rows = await _library(db_session, storage)
    old_phone_key = rows["phone"].storage_key
    old_clean_key = rows["clean"].storage_key

    report = await strip_library(db_session, storage, apply=True)
    assert sorted(o.action for o in report) == ["clean", "missing", "stripped", "stripped"]

    phone = (
        await db_session.execute(select(Media).where(Media.id == rows["phone"].id))
    ).scalar_one()
    assert phone.storage_key != old_phone_key
    assert phone.storage_key.endswith(f"-{phone.id}.jpg")  # the serve route resolves by the uuid
    assert not storage.exists(old_phone_key)
    assert not storage.exists(f"{old_phone_key}@400.webp")  # its cached rendition went with it
    with storage.open(phone.storage_key) as fh:
        stored = fh.read()
    assert [m for m in LEAKS if m in stored] == []
    assert phone.size_bytes == len(stored)

    rotated = (
        await db_session.execute(select(Media).where(Media.id == rows["rotated"].id))
    ).scalar_one()
    assert (rotated.width, rotated.height) == (300, 400)

    clean = (
        await db_session.execute(select(Media).where(Media.id == rows["clean"].id))
    ).scalar_one()
    assert clean.storage_key == old_clean_key  # nothing to strip: untouched

    again = await strip_library(db_session, storage, apply=True)
    assert sorted(o.action for o in again) == ["clean", "clean", "clean", "missing"]


@pytest.mark.asyncio
async def test_the_command_is_a_dry_run_unless_told_otherwise() -> None:
    from scripts.strip_media_metadata import parse_args

    assert parse_args([]).apply is False
    assert parse_args(["--apply"]).apply is True


@pytest.mark.asyncio
async def test_c4_the_importer_stays_byte_exact(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    """An import stores the export's bytes as they are; its sha256 check is the integrity control.
    The backfill above is how an imported library is cleaned."""
    phone = (FIXTURES / "phone.jpg").read_bytes()
    mid = uuid.uuid4()
    key = f"media/{mid}.jpg"
    storage.save(key, io.BytesIO(phone), "image/jpeg")
    db_session.add(
        Media(
            id=mid,
            filename="phone.jpg",
            content_type="image/jpeg",
            size_bytes=len(phone),
            storage_key=key,
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    await verify_importable(db_session, export, tmp_path / "out", replace=True)
    await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()
    db_session.expire_all()
    back = await db_session.get(Media, mid)
    assert back is not None
    with storage.open(back.storage_key) as fh:
        assert fh.read() == phone
