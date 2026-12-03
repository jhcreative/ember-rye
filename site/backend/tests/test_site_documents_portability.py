"""BACKLOG-0155 — a site document survives a rebuild (Path P), and an import re-checks it.

The failure this ends: rsb-977 came up with its speaker page's "Download Speaker Kit" link
404ing, because the PDF lived in the instance tree and a rebuild throws the tree away. Here a
document is written, exported, the database wiped, the export imported, and the same address
serves the same bytes.

The importer half holds the upload route's rules again, because an export's rows never pass
through the route: the name, the storage key and the declared type are re-checked, and the
bytes are sniffed.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import core.portability.export as export_mod
import core.portability.importer as importer_mod
from core.documents import storage_key_for
from core.portability.export import CLI_OPERATOR, write_export
from core.portability.importer import ImportRefused, apply_import, verify_importable
from core.storage import LocalStorage
from models import SiteDocument
from tests.test_portability_import import _minimal_export, _write_export_dir

PDF = b"%PDF-1.4\n% speaker kit\n%%EOF\n"


@pytest.fixture
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> LocalStorage:
    s = LocalStorage(str(tmp_path / "store"))
    monkeypatch.setattr(export_mod, "get_storage", lambda: s)
    monkeypatch.setattr(importer_mod, "get_storage", lambda: s)
    return s


def _doc_row(data: bytes = PDF, **over: Any) -> dict[str, Any]:
    doc_id = uuid.uuid4()
    row: dict[str, Any] = {
        "id": str(doc_id),
        "name": "speaker-kit",
        "title": "Speaker kit",
        "content_type": "application/pdf",
        "size_bytes": len(data),
        "storage_key": storage_key_for(doc_id),
        "created_at": "2026-09-24T00:00:00Z",
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    row.update(over)
    return row


def _export_with(tmp_path: Path, rows: list[dict[str, Any]], blobs: dict[str, bytes]) -> Path:
    export = _minimal_export()
    export["content"]["site_documents"] = rows
    src = _write_export_dir(tmp_path, export, {})
    (src / "documents").mkdir(exist_ok=True)
    for digest, data in blobs.items():
        (src / "documents" / digest).write_bytes(data)
    return src


def _read(src: Path) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((src / "export.json").read_text())
    return loaded


@pytest.mark.asyncio
async def test_a_document_survives_export_wipe_import(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    doc_id = uuid.uuid4()
    key = storage_key_for(doc_id)
    storage.save(key, BytesIO(PDF), "application/pdf")
    db_session.add(
        SiteDocument(
            id=doc_id,
            name="speaker-kit",
            title="Speaker kit",
            content_type="application/pdf",
            size_bytes=len(PDF),
            storage_key=key,
        )
    )
    await db_session.commit()

    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    assert [d["name"] for d in export["content"]["site_documents"]] == ["speaker-kit"]
    assert export["site_documents_missing_bytes"] == []
    assert (tmp_path / "out" / "documents" / hashlib.sha256(PDF).hexdigest()).is_file()

    # The rebuild: the instance tree and its storage are gone; only the export remains.
    storage.delete(key)
    await verify_importable(db_session, export, tmp_path / "out", replace=True)
    written = await apply_import(db_session, export, tmp_path / "out", replace=True)
    await db_session.commit()

    assert written["site_documents"] == 1
    assert written["site_document_bytes"] == 1
    back = await db_session.get(SiteDocument, doc_id)
    assert back is not None, "the document did not come back under its own id"
    assert back.name == "speaker-kit", "the name IS the URL — it must survive verbatim"
    with storage.open(key) as fh:
        assert fh.read() == PDF


@pytest.mark.asyncio
async def test_an_export_from_before_0155_still_imports(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    export = _minimal_export()
    assert "site_documents" not in export["content"]
    src = _write_export_dir(tmp_path, export, {})
    await verify_importable(db_session, export, src)
    written = await apply_import(db_session, export, src)
    await db_session.commit()
    assert written["site_documents"] == 0
    assert await db_session.scalar(select(func.count()).select_from(SiteDocument)) == 0


@pytest.mark.asyncio
async def test_html_bytes_declared_pdf_are_refused(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    html = b"<html><script>alert(document.cookie)</script></html>"
    row = _doc_row(html)
    src = _export_with(tmp_path, [row], {row["sha256"]: html})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, _read(src), src)
    assert any("bytes are not one" in r for r in caught.value.reasons)


@pytest.mark.parametrize(
    "over",
    [
        {"storage_key": "../../etc/cron.d/pwn"},
        {"storage_key": "media/x.pdf"},
        {"storage_key": "documents/../../x.pdf"},
        {"name": "../speaker"},
        {"name": "Speaker Kit"},
        {"content_type": "text/html"},
    ],
    ids=["traversal-key", "wrong-prefix", "dotdot-key", "dotdot-name", "spaced-name", "html-type"],
)
@pytest.mark.asyncio
async def test_a_row_the_upload_route_would_refuse_is_refused_before_any_write(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage, over: dict[str, str]
) -> None:
    row = {**_doc_row(), **over}
    src = _export_with(tmp_path, [row], {row["sha256"]: PDF})
    with pytest.raises(ImportRefused):
        await verify_importable(db_session, _read(src), src)
    assert await db_session.scalar(select(func.count()).select_from(SiteDocument)) == 0


@pytest.mark.asyncio
async def test_missing_bytes_are_refused(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    row = _doc_row()
    src = _export_with(tmp_path, [row], {})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, _read(src), src)
    assert any("missing its bytes" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_bytes_gone_at_export_time_are_recorded_and_refused(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    doc_id = uuid.uuid4()
    db_session.add(
        SiteDocument(
            id=doc_id,
            name="menu",
            content_type="application/pdf",
            size_bytes=1,
            storage_key=storage_key_for(doc_id),
        )
    )
    await db_session.commit()
    export = await write_export(db_session, tmp_path / "out", caller_role=CLI_OPERATOR)
    assert export["site_documents_missing_bytes"] == [f"menu (key={storage_key_for(doc_id)})"]
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, export, tmp_path / "out", replace=True)
    assert any("site document(s) whose bytes were already gone" in r for r in caught.value.reasons)


@pytest.mark.asyncio
async def test_a_target_holding_only_documents_is_not_empty(
    db_session: AsyncSession, tmp_path: Path, storage: LocalStorage
) -> None:
    """v0.9.95 cold review: the AC-8 "never destroy by default" check counted pages and media
    only. A target holding nothing but a document passed it, and an import of an export with a
    document of the same name then failed on the unique name with a raw IntegrityError, not a
    refusal that says what to do."""
    doc_id = uuid.uuid4()
    db_session.add(
        SiteDocument(
            id=doc_id,
            name="speaker-kit",
            title="Speaker kit",
            content_type="application/pdf",
            size_bytes=len(PDF),
            storage_key=storage_key_for(doc_id),
        )
    )
    await db_session.commit()

    src = _export_with(tmp_path, [_doc_row()], {hashlib.sha256(PDF).hexdigest(): PDF})
    with pytest.raises(ImportRefused) as caught:
        await verify_importable(db_session, _read(src), src)
    reason = next((r for r in caught.value.reasons if "not empty" in r), "")
    assert "1 site document(s)" in reason, caught.value.reasons
    assert "--replace" in reason
