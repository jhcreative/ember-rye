"""Admin download of this site's complete, seedable export — /api/portability (PORT-04).

John, 2026-08-06: *"admin can download current deployed site data in seedable format, like
WordPress, should include images."*

ADR-0053 originally decided CLI-only, explicitly deferring "a client-facing export" as a
separate decision. Its 2026-08-06 amendment takes that decision for the ADMIN surface and
attaches conditions, because what changed is not the data but its REACHABILITY:

    The export contains every user's `password_hash` by design (constraint 4 — no manual
    bridging). Behind `docker exec` that requires host access. Behind HTTP, a hijacked
    admin session is a complete offline password-cracking corpus.

So the route is deliberately expensive to reach and deliberately loud:

    admin role          require_account_manager — agency/admin only, never editor/author
    re-authentication   the caller re-enters their own password; a live session is not
                        enough authority to carry the whole site out
    sealed output       AES-256-GCM under a passphrase the admin supplies, fail-closed on
                        a blank one (`core.portability.sealed`)
    strict rate limit   `export_limiter`, 3/5min — not the 120/min general ceiling
    audited             every attempt, including the refusals

There is deliberately NO import endpoint. The import is an operator action run against a
fresh local instance (`python -m core.portability.importer`); accepting a whole-site
archive over HTTP is a far larger attack surface and nobody asked for it.
"""

from __future__ import annotations

import io
import tarfile
import tempfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.auth import require_account_manager, verify_password_async
from core.db import get_session
from core.errors import AppError
from core.filenames import safe_filename_slug
from core.portability.export import write_export
from core.portability.sealed import SealedExportError, seal
from core.rate_limit import export_limiter, make_rate_limit_dependency
from core.request_context import client_ip
from models.users import User
from schemas.portability import ExportRequest

router = APIRouter(prefix="/api/portability", tags=["portability"])

_REQUIRE_ADMIN_DEP = Depends(require_account_manager)
_SESSION_DEP = Depends(get_session, scope="function")


@router.post(
    "/export",
    summary="Download this site's complete export, sealed under a passphrase",
    response_class=Response,
    responses={
        200: {
            "content": {"application/octet-stream": {}},
            "description": (
                "A sealed `.tar.gz.tailor` archive. The `X-Tailor-Media-Missing` header "
                "carries the number of media rows whose bytes were absent from storage — "
                "0 on a healthy site."
            ),
        },
        401: {"description": "Re-authentication failed."},
        403: {"description": "Caller is not an admin."},
        429: {"description": "Rate limited."},
    },
    dependencies=[Depends(make_rate_limit_dependency(export_limiter))],
)
async def download_export(
    body: ExportRequest,
    request: Request,
    claims: dict[str, Any] = _REQUIRE_ADMIN_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> Response:
    """Build, seal and return this instance's canonical export.

    Order matters and is the security property: role gate (the route dependency), then
    re-auth, then — and only then — is a single byte of content read. Nothing about the
    site is touched on a request that was never entitled to it.
    """
    actor = claims.get("sub")
    ip = client_ip(request)

    # --- re-authentication ---------------------------------------------------
    user = (
        await session.execute(select(User).where(User.email == actor))
    ).scalar_one_or_none()
    stored_hash = user.password_hash if user is not None else None
    # The KDF runs on the bcrypt pool, never on the event loop, and the read ends before the wait
    # (BACKLOG-0529, 0243): commit releases the pooled connection while the KDF may queue. Commit,
    # not rollback, so `expire_on_commit=False` keeps loaded objects usable after it.
    await session.commit()
    if not stored_hash or not await verify_password_async(body.password, stored_hash):
        await record_event(
            session,
            action="portability.export_denied",
            actor=actor,
            actor_ip=ip,
            detail={"reason": "reauth_failed"},
        )
        # INVALID_CREDENTIALS, not FORBIDDEN: the caller IS an admin and their session IS
        # valid — what failed is proving they know the password. Saying "forbidden" would
        # send a legitimate admin to check their role instead of their typing.
        raise AppError("INVALID_CREDENTIALS", status=status.HTTP_401_UNAUTHORIZED)

    # --- build ---------------------------------------------------------------
    # A temp directory, removed on the way out: the export is written, tarred, sealed and
    # handed over. It is never left on disk, because an unencrypted copy of this artifact
    # sitting in the container is the exact thing the passphrase exists to prevent.
    with tempfile.TemporaryDirectory(prefix="tailor-export-") as tmp:
        out = Path(tmp) / "export"
        # BACKLOG-0540: the caller's CURRENT role (require_user reads it from the account) decides
        # which password hashes travel; an admin's export leaves the agency's at home. Indexed,
        # not .get(): claims without a role are a broken gate, and they fail here, loudly.
        export = await write_export(session, out, caller_role=claims["role"])

        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
            archive.add(out, arcname=".")
        plaintext = buffer.getvalue()

    try:
        sealed = seal(plaintext, body.passphrase)
    except SealedExportError as exc:
        # Cannot happen through the schema (min_length=12), but a fail-closed seal must
        # never fall back to shipping the plaintext if it ever could.
        raise AppError("VALIDATION_ERROR", status=status.HTTP_400_BAD_REQUEST) from exc

    missing = len(export.get("media_missing_bytes") or [])
    slug = (export.get("content", {}).get("site_settings") or {}).get("site_title") or "site"

    await record_event(
        session,
        action="portability.export",
        actor=actor,
        actor_ip=ip,
        detail={
            # Data-minimised (AC-SEC03.B3): what happened and how big, never what is in it.
            "bytes": len(sealed),
            "media_missing": missing,
            "schema_version": export.get("schema_version"),
        },
    )

    filename = f"{safe_filename_slug(slug)}-export.tar.gz.tailor"
    return Response(
        content=sealed,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            # The count, not the list: the UI must be able to say "3 images could not be
            # read" without the response body having to be JSON. A media row whose bytes
            # are gone is a real data problem and the download is where a human sees it.
            "X-Tailor-Media-Missing": str(missing),
            # Content-Length is set by Starlette from the body, so the browser shows REAL
            # download progress. That is why the archive is built whole rather than
            # streamed: a streamed response of unknown length gives a progress bar that
            # cannot be honest, and an indeterminate spinner is the thing PQ-5 forbids.
            "Cache-Control": "no-store",
        },
    )
