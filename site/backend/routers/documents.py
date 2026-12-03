"""Site documents — upload, list, delete, and the public download (BACKLOG-0155).

A downloadable file a page links to (a speaker kit, a menu, a price list), with a home that
export/import carries, so a rebuild no longer ships a 404 on the page's own download link.

SECURITY — what each rule here defends against:
  - PDF ONLY, SNIFFED. The bytes must start with `%PDF-`; the client's content type and
    filename are never consulted. An upload that is really HTML would otherwise be served
    same-origin under a type the attacker chose (stored XSS).
  - ALWAYS A DOWNLOAD, NEVER RENDERED IN THE PAGE'S ORIGIN. `Content-Disposition: attachment`
    tells the browser to save the file, `nosniff` stops it guessing a different type, and
    `Content-Security-Policy: sandbox` means that if a browser renders it anyway, it runs
    in an opaque origin with no script — a PDF can carry JavaScript, and its viewer is
    the browser's.
  - SIZE-CAPPED at `MAX_UPLOAD_BYTES`, the same limit as images. That keeps ADR-0067's one
    edge/app coupling (Caddy 12 MB > app 10 MB, BACKLOG-0030) at one number instead of two.
  - EDITOR TIER to write. Narrower than media, where an author may upload onto its own page
    (0216): a document belongs to the site, not a page, so there is no page to scope an
    author to. Upload and delete are audited.
  - THE NAME IS A SLUG (`core.documents.NAME_RE`), so it can never carry a path separator
    or a second extension into the URL. The storage key is `documents/{uuid}.pdf`, never
    derived from client input.
  - PUBLIC READS spend the general rate budget (the limiter middleware); they are rare and
    small next to image reads, which have their own (0187/0190).
"""

from __future__ import annotations

import logging
import uuid
from io import BytesIO
from typing import Any

from fastapi import APIRouter, Depends, Form, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import String, cast, desc, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.auth import require_editor
from core.config import get_settings
from core.db import get_session
from core.documents import (
    PDF_CONTENT_TYPE,
    is_pdf,
    is_valid_name,
    name_from,
    public_path,
    storage_key_for,
)
from core.errors import AppError
from core.request_context import client_ip, request_id_of
from core.serving import stream_stored_file
from core.storage import get_storage
from models import Alteration, Page, Redirect, SiteDocument, SiteSettings
from schemas.documents import SiteDocumentRead, SiteDocumentReferrer

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/documents", tags=["documents"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)
_NAME_FORM = Form(default=None)
_TITLE_FORM = Form(default=None)

# A document's name can be reused after a delete, so its URL may come to mean different
# bytes. An hour, not the year-long `immutable` the media keys earn by carrying a uuid.
_CACHE_CONTROL = "public, max-age=3600"


def _to_read(d: SiteDocument) -> SiteDocumentRead:
    return SiteDocumentRead(
        id=d.id,
        name=d.name,
        title=d.title,
        url=public_path(d.name),
        size_bytes=d.size_bytes,
        created_at=d.created_at,
    )


@router.get("", response_model=list[SiteDocumentRead], summary="List site documents (editor).")
async def list_documents(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> list[SiteDocumentRead]:
    """Every document, newest first."""
    rows = (
        (await session.execute(select(SiteDocument).order_by(desc(SiteDocument.created_at))))
        .scalars()
        .all()
    )
    return [_to_read(d) for d in rows]


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    response_model=SiteDocumentRead,
    summary="Upload a PDF site document (editor).",
)
async def upload_document(
    request: Request,
    file: UploadFile,
    name: str | None = _NAME_FORM,
    title: str | None = _TITLE_FORM,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> SiteDocumentRead:
    """Store a PDF under `/api/documents/{name}.pdf`.

    `name` is the URL slug; omitted, it comes from the uploaded filename. Refusals:
    413 `FILE_TOO_LARGE` over `MAX_UPLOAD_BYTES` · 415 `UNSUPPORTED_DOCUMENT_TYPE` unless the
    bytes are a PDF · 422 `INVALID_DOCUMENT_NAME` when no usable slug results ·
    409 `DOCUMENT_NAME_TAKEN` when another document already has that name.
    """
    cap = get_settings().MAX_UPLOAD_BYTES
    data = await file.read(cap + 1)
    if len(data) > cap:
        raise AppError("FILE_TOO_LARGE", status=status.HTTP_413_CONTENT_TOO_LARGE)
    if not is_pdf(data):
        raise AppError(
            "UNSUPPORTED_DOCUMENT_TYPE", status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE
        )

    slug = name_from(name if name and name.strip() else (file.filename or ""))
    if not is_valid_name(slug):
        raise AppError("INVALID_DOCUMENT_NAME", status=status.HTTP_422_UNPROCESSABLE_CONTENT)
    taken = (
        await session.execute(select(SiteDocument.id).where(SiteDocument.name == slug))
    ).scalar_one_or_none()
    if taken is not None:
        raise AppError("DOCUMENT_NAME_TAKEN", status=status.HTTP_409_CONFLICT)

    document_id = uuid.uuid4()
    storage_key = storage_key_for(document_id)
    get_storage().save(storage_key, BytesIO(data), PDF_CONTENT_TYPE)
    record = SiteDocument(
        id=document_id,
        name=slug,
        title=(title.strip()[:200] or None) if title else None,
        content_type=PDF_CONTENT_TYPE,
        size_bytes=len(data),
        storage_key=storage_key,
    )
    session.add(record)
    try:
        await session.commit()
    except IntegrityError:
        # Two uploads racing for one name: the unique constraint decides, and the loser's
        # bytes are removed so nothing is left in storage that no row names.
        await session.rollback()
        await run_in_threadpool(get_storage().delete, storage_key)
        raise AppError("DOCUMENT_NAME_TAKEN", status=status.HTTP_409_CONFLICT) from None
    await session.refresh(record)
    await record_event(
        session,
        action="document.upload",
        actor=str(claims.get("sub")),
        actor_ip=client_ip(request),
        target_type="site_document",
        target_id=str(document_id),
        request_id=request_id_of(request),
        detail={"name": slug, "size_bytes": len(data)},
    )
    return _to_read(record)


async def _referrers(session: AsyncSession, name: str) -> list[SiteDocumentReferrer]:
    """Every place a site authors content that links the document, and redirects to it.

    A text search for the public path, not a parse: the path is a fixed string with no
    variants to normalise, and a false positive only costs the editor a look at a page.

    Every authored field is searched, not only a page's html and blocks (v0.9.95 cold review):
    a page's own js/scss and hero, the site footer fine print and social links, and the
    site/page alteration layers. A link in any of them 404s after a delete exactly as one in the
    body would.
    """
    path = public_path(name)
    pattern = f"%{path}%"
    pages = (
        await session.execute(
            select(Page.slug, Page.title).where(
                or_(
                    Page.html.like(pattern),
                    Page.js.like(pattern),
                    Page.scss.like(pattern),
                    cast(Page.blocks, String).like(pattern),
                    cast(Page.hero_text, String).like(pattern),
                )
            )
        )
    ).all()
    redirects = (
        (await session.execute(select(Redirect.old_path).where(Redirect.new_path == path)))
        .scalars()
        .all()
    )
    settings_hit = (
        await session.execute(
            select(SiteSettings.id).where(
                or_(
                    cast(SiteSettings.footer_text, String).like(pattern),
                    cast(SiteSettings.social_links, String).like(pattern),
                )
            )
        )
    ).first()
    alterations = (
        (
            await session.execute(
                select(Alteration.label).where(cast(Alteration.payload, String).like(pattern))
            )
        )
        .scalars()
        .all()
    )
    settings_ref = SiteDocumentReferrer(
        label="Site settings (footer, social links)", href="/workbench/site"
    )
    return [
        *(SiteDocumentReferrer(label=f"Page: {t}", href=f"/workbench/{s}") for s, t in pages),
        *(
            SiteDocumentReferrer(label=f"Redirect: {old} → {path}", href="/workbench/site")
            for old in redirects
        ),
        *([settings_ref] if settings_hit is not None else []),
        *(
            SiteDocumentReferrer(label=f"Alteration: {label}", href="/workbench/site")
            for label in alterations
        ),
    ]


@router.delete(
    "/{document_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a site document (editor). Refused while a page links it.",
)
async def delete_document(
    request: Request,
    document_id: uuid.UUID,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> None:
    """The row and its bytes. REFUSED (409 `DOCUMENT_IN_USE`, referrers in
    `error.details.referrers`) while any page or redirect links it — deleting would ship the
    same 404 this table exists to end, only now on purpose."""
    record = await session.get(SiteDocument, document_id)
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    in_use = await _referrers(session, record.name)
    if in_use:
        raise AppError(
            "DOCUMENT_IN_USE",
            status=status.HTTP_409_CONFLICT,
            details={"referrers": [r.model_dump() for r in in_use]},
        )
    storage_key, name = record.storage_key, record.name
    await session.delete(record)
    await session.commit()
    # After the commit, as media does: bytes that outlive a row are a leak, a row naming
    # bytes that are gone would be a lie. A storage failure is logged, not raised — the
    # delete the caller asked for has happened.
    try:
        await run_in_threadpool(get_storage().delete, storage_key)
    except (OSError, ValueError):
        logger.warning("document %s deleted; its bytes at %r were not removed", name, storage_key)
    await record_event(
        session,
        action="document.delete",
        actor=str(claims.get("sub")),
        actor_ip=client_ip(request),
        target_type="site_document",
        target_id=str(document_id),
        request_id=request_id_of(request),
        detail={"name": name},
    )


@router.get("/{filename}", summary="Download a site document (public).")
async def serve_document(
    filename: str, session: AsyncSession = _SESSION_DEP
) -> StreamingResponse:
    """`/api/documents/{name}.pdf` → the file, as a download. Anything that is not a valid
    name plus `.pdf` is a 404 before the database is asked."""
    if not filename.endswith(".pdf"):
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    name = filename[: -len(".pdf")]
    if not is_valid_name(name):
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    record = (
        await session.execute(select(SiteDocument).where(SiteDocument.name == name))
    ).scalar_one_or_none()
    if record is None:
        raise AppError("NOT_FOUND", status=status.HTTP_404_NOT_FOUND)
    resp = stream_stored_file(record.storage_key, PDF_CONTENT_TYPE)
    resp.headers["Content-Disposition"] = f'attachment; filename="{record.name}.pdf"'
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    resp.headers["Cache-Control"] = _CACHE_CONTROL
    return resp
