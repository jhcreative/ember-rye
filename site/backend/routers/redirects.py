"""Redirect endpoints — /api/redirects* (REDIRECTS-01, B-4 URL preservation).

Surface:

  GET /api/redirects/resolve?path=…  — public lookup: where does this retired path
                                        live now? 200 `{new_path}` on a hit, 404 on
                                        a miss. Consulted by the frontend SSR layer
                                        ONLY where the page fetch already 404'd, so
                                        live pages win structurally (AC-R1.03) —
                                        this endpoint is off the hot path by
                                        construction.
  PUT /api/redirects                  — editor-tier bulk upsert (AC-R1.06): the
                                        deterministic write contract the ECOM-M1
                                        importer emits its redirect map through
                                        (AC-M1.10). Idempotent — rules key on
                                        old_path; a re-run updates in place.

One of the security-relevant backend files; per the pedagogical-comments standard the
why/threat is spelled out.

WHAT THE WRITE PATH REJECTS AND WHY (AC-R1.05/R1.03 — the checks that need DB state;
the value-only checks live in schemas/redirects.py):

  - SELF-REDIRECT  (`/a` → `/a`)      — an infinite loop in one row.
  - CHAINS, both directions            — inserting A→B when B→C exists would 301 a
    visitor twice (A→B→C); inserting B→C when A→B exists creates the same chain from
    the other end. Every hop must be exactly one 301: search engines dilute equity
    across hops and browsers cap them. Checked against BOTH the table and the
    accepted-so-far batch, so a single upsert can't smuggle a chain in either order.
    The upsert-replace case is exempt where it should be: re-mapping A→B to A→C
    replaces the row, it doesn't chain it.
  - LIVE-PAGE COLLISION                — a rule whose old_path is a live page would
    be inert anyway (the resolve is only consulted on a 404 — AC-R1.03) but storing
    it would lie in wait for the page's deletion. Reported honestly at write instead
    (PQ-5). Checked against the real page table at the depths pages can exist
    (top-level `/slug`, child `/parent/child` — deeper paths cannot collide).

Rejections are SKIPS, not failures: the bulk upsert returns an honest manifest
(N upserted, M skipped each with its reason) and never silently coerces (PQ-5). A
malformed envelope (non-path values) is different — that 422s at the schema layer
before any row is considered.

Writes are audited (`redirects.bulk_upsert`, SEC-03): a redirect row steers every
visitor to a retired URL, which makes the map a routing-manipulation surface worth a
trail — who rewired what, when, from where.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.auth import require_editor
from core.db import get_session
from core.errors import AppError
from core.redirects import apply_redirect_rules
from core.request_context import client_ip
from models.redirects import Redirect
from schemas.redirects import (
    RedirectBulkResult,
    RedirectBulkUpsert,
    RedirectErrorResponse,
    RedirectResolveResponse,
    RedirectSkipped,
    normalize_path,
)

router = APIRouter(prefix="/api/redirects", tags=["redirects"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)

_404_DOC = {
    "model": RedirectErrorResponse,
    "description": "No redirect rule exists for the queried path.",
}
_401_DOC = {
    "model": RedirectErrorResponse,
    "description": "Authentication required. Identical shape to AUTH-min's 401.",
}


@router.get(
    "/resolve",
    response_model=RedirectResolveResponse,
    responses={404: _404_DOC},
    summary="Resolve a retired path to its live destination",
)
async def resolve_redirect(
    path: str = Query(..., description="The public path to look up (e.g. /old-product/)."),
    session: AsyncSession = _SESSION_DEP,
) -> RedirectResolveResponse:
    """Public, anonymous — a redirect exists to serve exactly the visitors who hold
    the old URL. The path is normalized before lookup (AC-R1.04): `/foo/` and `/foo`
    are the same address, one row answers both. The query VALUE is looked up, never
    interpreted — an absurd input simply misses (404); nothing here echoes the input
    into a header (the 301's Location comes from the STORED, validated new_path,
    emitted by the SSR layer)."""
    normalized = normalize_path(path)
    row = (
        await session.execute(
            select(Redirect.new_path).where(Redirect.old_path == normalized).limit(1)
        )
    ).first()
    if row is None:
        raise AppError("NOT_FOUND", status=404)
    return RedirectResolveResponse(new_path=row[0])


@router.put(
    "",
    response_model=RedirectBulkResult,
    responses={401: _401_DOC},
    summary="Bulk-upsert redirect rules (idempotent; honest manifest)",
)
async def bulk_upsert_redirects(
    body: RedirectBulkUpsert,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
) -> RedirectBulkResult:
    """The importer's write contract (AC-R1.06). Editor-tier — rewiring public URLs
    is site-wide routing authority, the same trust level as editing any page.

    Per-rule outcomes, in evaluation order (first failure wins the reason):
    self-redirect → chain (either direction, vs table AND accepted batch) →
    live-page collision → upsert. Paths arrive schema-validated + normalized.

    The classification itself lives in `core.redirects.apply_redirect_rules`
    (PQ-4) — shared with the page-rename cascade (RENAME-01), which applies the
    SAME invariants under a different failure policy (abort-the-whole-rename
    rather than skip-and-report). This route keeps the importer's original,
    lenient policy: a rejected rule is a SKIP, the honest manifest reports it,
    and the rest of the batch still lands.
    """
    outcomes = await apply_redirect_rules(
        session, [(rule.old_path, rule.new_path) for rule in body.rules]
    )
    upserted = sum(1 for o in outcomes if o.skip_reason is None)
    skipped = [
        RedirectSkipped(old_path=o.old_path, reason=o.skip_reason)
        for o in outcomes
        if o.skip_reason is not None
    ]

    await session.commit()

    # SEC-03 — routing manipulation leaves a trail. Fail-soft (record_event never
    # raises); counts only, the rules themselves are ordinary data in the table.
    await record_event(
        session,
        action="redirects.bulk_upsert",
        actor=claims.get("sub"),
        actor_ip=client_ip(request),
        target_type="redirects",
        detail={"upserted": upserted, "skipped": len(skipped)},
    )

    return RedirectBulkResult(upserted=upserted, skipped=skipped)
