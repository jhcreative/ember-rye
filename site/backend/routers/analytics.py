"""Analytics endpoints — /api/analytics* (GA-06 — the cookieless visitor counter).

  POST /api/analytics/events   — PUBLIC, unauthenticated. The public render path calls
                                 this on every route the visitor lands on; it exists
                                 specifically so a visitor who declines or ignores the
                                 GA consent banner is still counted (GA-00 epic — the
                                 honest fallback to Basic Consent Mode's "zero data for
                                 non-consenters" gap). Rate-limited on a dedicated tier,
                                 NOT `general_limiter` (see `core.rate_limit.analytics_limiter`
                                 for the budget and reasoning).
  GET  /api/analytics/summary  — EDITOR-TIER, same gate as `PUT /api/site-settings`. This
                                 is the one deliberate asymmetry with that router: GET
                                 /api/site-settings is public because the footer/structured
                                 data need it at render time, but nothing on the PUBLIC
                                 surface ever reads the visitor count — it exists only to
                                 feed the Commerce tab's admin panel (GA-00 epic). Leaving a
                                 raw visitor count publicly readable by anyone would be an
                                 unforced information leak with no public consumer to justify
                                 it, so this reuses `require_editor` rather than staying open.

WHY THIS TABLE NEEDS NO CONSENT: no client storage of any kind (no cookie, no
`localStorage`, no `sessionStorage`) — see `models.analytics_event`'s module docstring for
the full ePrivacy Art. 5(3) argument. `session_id` is server-minted or echoed, never read
from anything persisted on the visitor's device.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.analytics_events import check_event
from core.audit import record_event
from core.auth import require_editor
from core.config import get_settings
from core.db import get_session
from core.errors import AppError
from core.filenames import safe_filename_slug
from core.rate_limit import (
    analytics_limiter,
    make_rate_limit_dependency,
    traffic_ingest_limiter,
)
from core.request_context import client_ip
from core.traffic import responses as traffic_responses
from core.traffic.ingest import TrafficConfig, load_cursor, traffic_config, traffic_now
from core.traffic.ingest import ingest as run_ingest
from models.analytics_event import AnalyticsEvent
from models.site_settings import SiteSettings
from models.traffic import TrafficStatement
from schemas.analytics import (
    MAX_PATH_LEN,
    MAX_SESSION_ID_LEN,
    AnalyticsErrorResponse,
    AnalyticsEventCreate,
    AnalyticsEventCreateResponse,
    AnalyticsSummary,
)
from schemas.traffic import (
    CrawlMatrixResponse,
    IngestStatus,
    NotFoundResponse,
    Period,
    RequestsResponse,
    StatementBody,
    StatementListResponse,
    TrafficClass,
    TrafficResponse,
)

router = APIRouter(prefix="/api/analytics", tags=["analytics"])

_SESSION_DEP = Depends(get_session, scope="function")
_EDITOR_DEP = Depends(require_editor)
_RATE_LIMIT_DEP = Depends(make_rate_limit_dependency(analytics_limiter))

_413_DOC = {
    "model": AnalyticsErrorResponse,
    "description": "path or session_id exceeds the maximum allowed length.",
}
_429_DOC = {
    "model": AnalyticsErrorResponse,
    "description": "Rate limit exceeded for this IP (core.rate_limit.analytics_limiter).",
}
_401_DOC = {
    "model": AnalyticsErrorResponse,
    "description": "Editor authentication required.",
}


@router.post(
    "/events",
    response_model=AnalyticsEventCreateResponse,
    responses={413: _413_DOC, 429: _429_DOC},
    summary="Record one pageview beacon (public, unauthenticated).",
    dependencies=[_RATE_LIMIT_DEP],
)
async def create_event(
    body: AnalyticsEventCreate,
    session: AsyncSession = _SESSION_DEP,
) -> AnalyticsEventCreateResponse:
    """Session minting (GA-00 epic, Pete's review): the client omits/nulls `session_id`
    on the first beacon of a visit; the server mints a fresh UUID and returns it for the
    client to hold in memory (never persisted client-side) and echo back on later calls
    in the same visit. A hard reload or new tab has no way to recover the old id and gets
    a fresh one — the accepted "ephemeral" tradeoff, not a bug.

    We do NOT verify that an echoed `session_id` was actually one we minted — a client
    could send any string. That is an accepted, named limitation (the "distinct sessions"
    figure, if it ever ships, is a soft/approximate metric): the only real defense against
    a client fabricating sessions to inflate a count is the rate limit above, which bounds
    total request volume regardless of what `session_id` a request carries.

    Oversized `path`/`session_id` are rejected with 413, not silently truncated (PQ-5) —
    checked explicitly here rather than via a Pydantic `max_length` so the failure reads
    as "too large" (413), not "malformed" (422); see schemas/analytics.py's docstring.
    """
    if len(body.path) > MAX_PATH_LEN:
        raise AppError(
            "PAYLOAD_TOO_LARGE",
            status=413,
            message=f"path exceeds the maximum length of {MAX_PATH_LEN} characters.",
        )
    session_id = body.session_id
    if session_id is not None and len(session_id) > MAX_SESSION_ID_LEN:
        raise AppError(
            "PAYLOAD_TOO_LARGE",
            status=413,
            message=f"session_id exceeds the maximum length of {MAX_SESSION_ID_LEN} characters.",
        )
    if not session_id:
        session_id = str(uuid.uuid4())
    # BACKLOG-0283b / ADR-0107: only a declared event, carrying exactly its declared meta.
    try:
        meta = check_event(body.event_type, body.meta)
    except ValueError as err:
        raise AppError("VALIDATION_ERROR", status=422, message=str(err)) from err

    session.add(
        AnalyticsEvent(
            event_type=body.event_type, path=body.path, session_id=session_id, meta=meta
        )
    )
    await session.flush()
    return AnalyticsEventCreateResponse(session_id=session_id)


@router.get(
    "/summary",
    response_model=AnalyticsSummary,
    responses={401: _401_DOC},
    summary="Read the visitor-count summary (editor-tier — feeds the Commerce tab).",
)
async def get_summary(
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
) -> AnalyticsSummary:
    total = (
        await session.execute(
            select(func.count())
            .select_from(AnalyticsEvent)
            .where(AnalyticsEvent.event_type == "pageview")
        )
    ).scalar_one()
    return AnalyticsSummary(total_pageviews=total)


# ---- BACKLOG-0265: the Traffic Ledger ---------------------------------------------------------
#
# Seven editor-only endpoints (contract §2.8, C-7): one POST that ingests, six GETs that only
# read. No GET writes: a prefetch, a link checker or a retried GET must never run a parse.
# Every response is `Cache-Control: no-store` (Orly Q5) and every body is a closed model that
# cannot carry an address, a user agent or a log line (O-4). Views are not audited; a CSV
# download is (`analytics.statement_csv`), and a month close is (`analytics.statement_closed`).

_NO_STORE = {"Cache-Control": "no-store"}
_TRAFFIC_CFG_DEP = Depends(traffic_config)
_NOW_DEP = Depends(traffic_now)
_INGEST_LIMIT_DEP = Depends(make_rate_limit_dependency(traffic_ingest_limiter))
_MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"
_PERIOD_7D = Query("7d")
_PERIOD_30D = Query("30d")
_CLASS_Q = Query(None, alias="class")
_VIEW_Q = Query("all")
_LIMIT_Q = Query(100, ge=1, le=500)
_OFFSET_Q = Query(0, ge=0)
_MONTH_PATH = Path(..., pattern=_MONTH)

_503_DOC = {
    "model": AnalyticsErrorResponse,
    "description": "TRAFFIC_LOG_UNAVAILABLE: no server log on this box and nothing ever counted.",
}
_403_DOC = {"model": AnalyticsErrorResponse, "description": "Editor role required."}
_404_STMT = {"model": AnalyticsErrorResponse, "description": "STATEMENT_NOT_FOUND."}
_409_STMT = {"model": AnalyticsErrorResponse, "description": "STATEMENT_NOT_CLOSED."}
# 422 is left to FastAPI's own schema: that is the body this app actually sends for a bad
# query or path parameter (the contract's "422 VALIDATION_ERROR envelope" line was corrected).
_TRAFFIC_ERRORS: dict[int | str, dict[str, Any]] = {401: _401_DOC, 403: _403_DOC}


def _unavailable() -> AppError:
    return AppError("TRAFFIC_LOG_UNAVAILABLE", status=503, headers=dict(_NO_STORE))


@router.post(
    "/traffic/ingest",
    response_model=IngestStatus,
    responses={**_TRAFFIC_ERRORS, 429: _429_DOC, 503: _503_DOC},
    summary="Count what the server log holds since the last pass (editor-tier; single-flight).",
    dependencies=[_INGEST_LIMIT_DEP],
)
async def post_traffic_ingest(
    response: Response,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    cfg: TrafficConfig = _TRAFFIC_CFG_DEP,
    now: datetime = _NOW_DEP,
) -> IngestStatus:
    """Idempotent and bodiless: a second POST with nothing new changes nothing. A POST that finds
    a pass already running returns the current status at once (`catching_up`) and never queues
    holding a connection (Orly A.1). No audit event per ingest; the close it may trigger is."""
    response.headers.update(_NO_STORE)
    report = await run_ingest(session, cfg=cfg, now=now)
    try:
        return traffic_responses.status_from_report(report, await load_cursor(session), now)
    except traffic_responses.LogUnavailableError:
        raise _unavailable() from None


@router.get(
    "/traffic",
    response_model=TrafficResponse,
    responses={**_TRAFFIC_ERRORS, 503: _503_DOC},
    summary="Requests by class for today / 7 days / 30 days (server log; editor-tier).",
)
async def get_traffic(
    response: Response,
    period: Period = _PERIOD_7D,
    class_id: TrafficClass | None = _CLASS_Q,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    cfg: TrafficConfig = _TRAFFIC_CFG_DEP,
    now: datetime = _NOW_DEP,
) -> TrafficResponse:
    response.headers.update(_NO_STORE)
    try:
        return await traffic_responses.traffic(session, cfg, now, period, class_id)
    except traffic_responses.LogUnavailableError:
        raise _unavailable() from None


@router.get(
    "/crawl-matrix",
    response_model=CrawlMatrixResponse,
    responses={**_TRAFFIC_ERRORS, 503: _503_DOC},
    summary="Who fetched each published page, by crawler family (editor-tier).",
)
async def get_crawl_matrix(
    response: Response,
    period: Period = _PERIOD_30D,
    view: Literal["all", "training", "answer"] = _VIEW_Q,
    limit: int = _LIMIT_Q,
    offset: int = _OFFSET_Q,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    cfg: TrafficConfig = _TRAFFIC_CFG_DEP,
    now: datetime = _NOW_DEP,
) -> CrawlMatrixResponse:
    response.headers.update(_NO_STORE)
    try:
        return await traffic_responses.crawl_matrix(
            session, cfg, now, period, view, limit, offset
        )
    except traffic_responses.LogUnavailableError:
        raise _unavailable() from None


@router.get(
    "/not-found",
    response_model=NotFoundResponse,
    responses={**_TRAFFIC_ERRORS, 503: _503_DOC},
    summary="Broken-for-real 404s and the scanner probes held (editor-tier).",
)
async def get_not_found(
    response: Response,
    period: Period = _PERIOD_30D,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    cfg: TrafficConfig = _TRAFFIC_CFG_DEP,
    now: datetime = _NOW_DEP,
) -> NotFoundResponse:
    response.headers.update(_NO_STORE)
    try:
        return await traffic_responses.not_found(session, cfg, now, period)
    except traffic_responses.LogUnavailableError:
        raise _unavailable() from None


@router.get(
    "/requests",
    response_model=RequestsResponse,
    responses={**_TRAFFIC_ERRORS, 503: _503_DOC},
    summary="The request explorer: aggregates by path, class, agent, status, host (editor-tier).",
)
async def get_requests(
    response: Response,
    period: Period = _PERIOD_7D,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    cfg: TrafficConfig = _TRAFFIC_CFG_DEP,
    now: datetime = _NOW_DEP,
) -> RequestsResponse:
    """Aggregates from the hourly table, capped at 500 rows (`truncated` says so). Never a log line,
    an address or a user agent: the rows are the same canonical keys every other view reads."""
    response.headers.update(_NO_STORE)
    try:
        return await traffic_responses.requests(session, cfg, now, period)
    except traffic_responses.LogUnavailableError:
        raise _unavailable() from None


@router.get(
    "/statements",
    response_model=StatementListResponse,
    responses=_TRAFFIC_ERRORS,
    summary="Closed monthly traffic statements, newest first (editor-tier).",
)
async def get_statements(
    response: Response,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    now: datetime = _NOW_DEP,
) -> StatementListResponse:
    response.headers.update(_NO_STORE)
    return await traffic_responses.statements(session, now)


async def _closed_statement(session: AsyncSession, month: str, now: datetime) -> TrafficStatement:
    found = await traffic_responses.statement_or_state(session, month, now)
    if found == "open":
        raise AppError("STATEMENT_NOT_CLOSED", status=409, headers=dict(_NO_STORE))
    if isinstance(found, str):
        raise AppError("STATEMENT_NOT_FOUND", status=404, headers=dict(_NO_STORE))
    return found


# Declared BEFORE `/statements/{month}` so `2026-10.csv` is never read as a month (§2.8).
@router.get(
    "/statements/{month}.csv",
    response_class=Response,
    responses={
        200: {"content": {"text/csv": {}}, "description": "The stored CSV, byte-identical."},
        **_TRAFFIC_ERRORS,
        404: _404_STMT,
        409: _409_STMT,
    },
    summary="Download a closed month's statement as CSV (editor-tier; audited).",
)
async def get_statement_csv(
    request: Request,
    month: str = _MONTH_PATH,
    session: AsyncSession = _SESSION_DEP,
    claims: dict[str, Any] = _EDITOR_DEP,
    now: datetime = _NOW_DEP,
) -> Response:
    """The CSV stored at close, never re-rendered (AC-3), formula-escaped (O-8). The filename is
    ASCII, built from the VALIDATED month and the site title's safe slug (L-5)."""
    stmt = await _closed_statement(session, month, now)
    title = (
        await session.execute(select(SiteSettings.site_title).limit(1))
    ).scalar_one_or_none() or get_settings().SITE_NAME or "site"
    body = stmt.csv_text.encode("utf-8")
    await record_event(
        session,
        action="analytics.statement_csv",
        actor=claims.get("sub"),
        actor_ip=client_ip(request),
        target_type="traffic_statement",
        target_id=month,
        detail={"month": month, "rows": stmt.csv_text.count("\r\n") - 1, "bytes": len(body)},
    )
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{safe_filename_slug(title)}-traffic-{month}.csv"'
            ),
            **_NO_STORE,
        },
    )


@router.get(
    "/statements/{month}",
    response_model=StatementBody,
    responses={**_TRAFFIC_ERRORS, 404: _404_STMT, 409: _409_STMT},
    summary="A closed month's statement (editor-tier).",
)
async def get_statement(
    response: Response,
    month: str = _MONTH_PATH,
    session: AsyncSession = _SESSION_DEP,
    _claims: dict[str, Any] = _EDITOR_DEP,
    now: datetime = _NOW_DEP,
) -> StatementBody:
    response.headers.update(_NO_STORE)
    stmt = await _closed_statement(session, month, now)
    return StatementBody.model_validate(stmt.body_json)
