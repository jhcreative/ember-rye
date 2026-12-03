"""BACKLOG-0155 — a site document (a PDF a page links to) has a home, and it is served safely.

The route half. The portability half — the document travels through export/import, and an
export from before 0155 still imports — is `test_site_documents_portability.py`.

Each security rule in `routers/documents.py` has a test that fails without it:
  - the bytes decide the type (an HTML body named `.pdf` is refused);
  - the size cap is the image cap;
  - the download is an attachment, nosniff, sandboxed — never rendered in the site's origin;
  - editor tier only; an author and an anonymous caller are refused;
  - the name is a slug, so it cannot steer the URL or the key;
  - a document a page links cannot be deleted out from under it.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

import core.serving
from core.storage import LocalStorage
from models import Alteration, AuditLog, Page, Redirect, SiteDocument, SiteSettings
from routers import documents as documents_router
from tests.conftest import make_role_client

PDF = b"%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"


@pytest.fixture
def doc_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    storage = LocalStorage(str(tmp_path))
    monkeypatch.setattr(documents_router, "get_storage", lambda: storage)
    monkeypatch.setattr(core.serving, "get_storage", lambda: storage)
    return tmp_path


async def _upload(
    client: httpx.AsyncClient,
    data: bytes = PDF,
    filename: str = "Speaker Kit.pdf",
    **form: str,
) -> httpx.Response:
    return await client.post(
        "/api/documents",
        files={"file": (filename, data, "application/pdf")},
        data=form,
    )


@pytest.mark.asyncio
async def test_upload_then_download_as_an_attachment(
    admin_client: httpx.AsyncClient, anon_client: httpx.AsyncClient, doc_root: Path
) -> None:
    r = await _upload(admin_client, name="heather-speaker-kit", title="Speaker kit")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["name"] == "heather-speaker-kit"
    assert body["url"] == "/api/documents/heather-speaker-kit.pdf"
    assert body["size_bytes"] == len(PDF)

    got = await anon_client.get(body["url"])
    assert got.status_code == 200
    assert got.content == PDF
    assert got.headers["content-type"] == "application/pdf"
    assert got.headers["content-disposition"] == 'attachment; filename="heather-speaker-kit.pdf"'
    assert got.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in got.headers["content-security-policy"]
    assert got.headers["cache-control"] == "public, max-age=3600"


@pytest.mark.asyncio
async def test_name_defaults_from_the_filename(
    admin_client: httpx.AsyncClient, doc_root: Path
) -> None:
    r = await _upload(admin_client, filename="Menu — Autumn 2026.PDF")
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "menu-autumn-2026"


@pytest.mark.asyncio
async def test_html_named_pdf_is_refused_by_its_bytes(
    admin_client: httpx.AsyncClient, doc_root: Path, db_session: AsyncSession
) -> None:
    r = await _upload(admin_client, data=b"<html><script>alert(1)</script></html>")
    assert r.status_code == 415
    assert r.json()["error"]["code"] == "UNSUPPORTED_DOCUMENT_TYPE"
    assert await db_session.scalar(select(func.count()).select_from(SiteDocument)) == 0
    assert not (doc_root / "documents").exists() or not any((doc_root / "documents").iterdir())


@pytest.mark.asyncio
async def test_oversize_is_refused(
    admin_client: httpx.AsyncClient, doc_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from core.config import get_settings

    monkeypatch.setattr(get_settings(), "MAX_UPLOAD_BYTES", len(PDF) - 1)
    r = await _upload(admin_client)
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "FILE_TOO_LARGE"


@pytest.mark.asyncio
async def test_a_name_with_nothing_usable_is_refused(
    admin_client: httpx.AsyncClient, doc_root: Path
) -> None:
    r = await _upload(admin_client, name="../..", filename="../...pdf")
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "INVALID_DOCUMENT_NAME"


@pytest.mark.asyncio
async def test_a_path_in_the_name_collapses_to_a_slug(
    admin_client: httpx.AsyncClient, doc_root: Path
) -> None:
    r = await _upload(admin_client, name="../../etc/passwd")
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "etc-passwd"


@pytest.mark.asyncio
async def test_a_taken_name_is_refused(admin_client: httpx.AsyncClient, doc_root: Path) -> None:
    assert (await _upload(admin_client, name="menu")).status_code == 201
    r = await _upload(admin_client, name="menu")
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "DOCUMENT_NAME_TAKEN"


@pytest.mark.asyncio
async def test_author_and_anonymous_cannot_upload_or_list(
    anon_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path
) -> None:
    author = await make_role_client(db_session, "author", "author@example.com")
    assert (await _upload(author)).status_code == 403
    assert (await author.get("/api/documents")).status_code == 403
    assert (await _upload(anon_client)).status_code == 401
    assert (await anon_client.get("/api/documents")).status_code == 401


@pytest.mark.asyncio
async def test_serve_refuses_anything_but_name_dot_pdf(
    anon_client: httpx.AsyncClient, doc_root: Path
) -> None:
    for path in ("/api/documents/menu", "/api/documents/menu.html", "/api/documents/..%2Fx.pdf"):
        assert (await anon_client.get(path)).status_code == 404, path


@pytest.mark.asyncio
async def test_list_returns_every_document(admin_client: httpx.AsyncClient, doc_root: Path) -> None:
    await _upload(admin_client, name="first")
    await _upload(admin_client, name="second")
    names = [d["name"] for d in (await admin_client.get("/api/documents")).json()]
    assert set(names) == {"first", "second"}


@pytest.mark.asyncio
async def test_delete_removes_row_and_bytes_and_audits(
    admin_client: httpx.AsyncClient,
    anon_client: httpx.AsyncClient,
    db_session: AsyncSession,
    doc_root: Path,
) -> None:
    doc = (await _upload(admin_client, name="menu")).json()
    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 204
    assert (await anon_client.get(doc["url"])).status_code == 404
    assert not any((doc_root / "documents").iterdir())
    actions = (await db_session.execute(select(AuditLog.action))).scalars().all()
    assert "document.upload" in actions
    assert "document.delete" in actions


@pytest.mark.asyncio
async def test_delete_is_refused_while_a_page_links_it(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path
) -> None:
    doc = (await _upload(admin_client, name="speaker-kit")).json()
    db_session.add(
        Page(
            slug="speaking",
            title="Speaking",
            html=f'<a href="{doc["url"]}">Download Speaker Kit</a>',
        )
    )
    db_session.add(Redirect(old_path="/docs/speaker-kit.pdf", new_path=doc["url"]))
    await db_session.commit()

    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 409
    body = r.json()["error"]
    assert body["code"] == "DOCUMENT_IN_USE"
    labels = [ref["label"] for ref in body["details"]["referrers"]]
    assert "Page: Speaking" in labels
    assert any(label.startswith("Redirect: /docs/speaker-kit.pdf") for label in labels)
    assert await db_session.get(SiteDocument, uuid.UUID(doc["id"])) is not None


@pytest.mark.asyncio
async def test_a_link_inside_blocks_also_blocks_the_delete(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path
) -> None:
    doc = (await _upload(admin_client, name="price-list")).json()
    db_session.add(
        Page(
            slug="prices",
            title="Prices",
            blocks=[{"type": "section", "body": [{"text": "Prices", "href": doc["url"]}]}],
        )
    )
    await db_session.commit()
    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 409


# v0.9.95 cold review: the in-use check searched a page's html + blocks and redirects only. A
# link to the document in any other place a site authors content still 404s after a delete —
# the exact failure this table exists to end. One case per place, each red without its search.
def _other_page(url: str, field: str) -> Page:
    fields: dict[str, Any] = {"slug": f"p-{field}", "title": f"Page {field}"}
    if field == "hero_text":
        fields["hero_text"] = {"headline": "Book me", "cta": {"label": "Kit", "href": url}}
    else:
        fields[field] = f"/* {url} */" if field == "scss" else f'location.href = "{url}";'
    return Page(**fields)


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["js", "scss", "hero_text"])
async def test_a_link_in_a_pages_other_authored_fields_blocks_the_delete(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path, field: str
) -> None:
    doc = (await _upload(admin_client, name=f"kit-{field.replace('_', '-')}")).json()
    db_session.add(_other_page(doc["url"], field))
    await db_session.commit()
    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 409, r.text
    labels = [ref["label"] for ref in r.json()["error"]["details"]["referrers"]]
    assert f"Page: Page {field}" in labels


@pytest.mark.asyncio
async def test_a_link_in_the_site_footer_blocks_the_delete(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path
) -> None:
    doc = (await _upload(admin_client, name="menu")).json()
    db_session.add(
        SiteSettings(
            id=1,
            footer_text={"title": "", "columns": [], "lines": [f"[Menu]({doc['url']})"]},
        )
    )
    await db_session.commit()
    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 409, r.text
    labels = [ref["label"] for ref in r.json()["error"]["details"]["referrers"]]
    assert "Site settings (footer, social links)" in labels


@pytest.mark.asyncio
async def test_a_link_in_an_alteration_blocks_the_delete(
    admin_client: httpx.AsyncClient, db_session: AsyncSession, doc_root: Path
) -> None:
    doc = (await _upload(admin_client, name="price-sheet")).json()
    db_session.add(
        Alteration(
            key="site-layer",
            label="Site layer",
            scope="site",
            authored_at=datetime(2026, 9, 25, tzinfo=UTC),
            fingerprint="x",
            payload={"css": "", "js": f'fetch("{doc["url"]}")'},
        )
    )
    await db_session.commit()
    r = await admin_client.delete(f"/api/documents/{doc['id']}")
    assert r.status_code == 409, r.text
    labels = [ref["label"] for ref in r.json()["error"]["details"]["referrers"]]
    assert "Alteration: Site layer" in labels
