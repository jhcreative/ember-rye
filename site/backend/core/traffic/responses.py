"""The Traffic Ledger's endpoint bodies, built from the ledger tables (BACKLOG-0265 §2.8).

Kept out of `routers/analytics.py` so the router stays a list of routes. Every body is a closed
Pydantic model from `schemas/traffic.py`; nothing here can put an address, a user agent or a log
line into one, because nothing here ever holds one.

HONEST NUMBERS (PQ-5).
- `total_requests` is the sum of the class totals, always (AC-1).
- A bucket with no server record is `covered: false`, never a silent 0 (Jony D-12).
- "Nothing ingested and no log" is a 503, never an empty chart; a vanished log with a month of
  data behind it is a 200 that says `unavailable` (§2.8).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic import views
from core.traffic.classify import (
    CLASS_LABELS,
    CLASS_ORDER,
    CRAWL_COLUMNS,
    TAXONOMY,
    CompiledTaxonomy,
)
from core.traffic.close import month_label, month_start, next_month
from core.traffic.ingest import (
    IngestReport,
    TrafficConfig,
    finalized_boundary,
    published_paths,
    read_open_hours,
    status,
)
from models.traffic import TrafficCursor, TrafficStatement
from schemas.traffic import (
    BeaconComparison,
    BrokenRow,
    ClassSeries,
    CrawlCell,
    CrawlMatrixResponse,
    CrawlRow,
    FamilyTotal,
    IngestStatus,
    NotFoundResponse,
    Period,
    RequestRow,
    RequestsResponse,
    ScannerPattern,
    SeriesPoint,
    StatementListResponse,
    StatementSummary,
    TrafficClass,
    TrafficResponse,
    Uniques,
)

BEACON_NOTE = (
    "The server counts every page a browser asked for; the browser count includes only visitors "
    "whose browser ran the page counter, so the server's number is usually higher."
)


class LogUnavailableError(Exception):
    """Nothing has ever been ingested and the log is missing or unreadable: the 503 case."""


Bucket = Literal["hour", "day"]
View = Literal["all", "training", "answer"]


def period_window(period: Period, now: datetime) -> tuple[datetime, datetime, Bucket, int]:
    """(start, end, bucket, points) in UTC. 7d/30d end with today's (partial) day."""
    today = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "today":
        return today, today + timedelta(days=1), "hour", 24
    days = 7 if period == "7d" else 30
    end = today + timedelta(days=1)
    return end - timedelta(days=days), end, "day", days


def _behind(cursor: TrafficCursor | None, now: datetime) -> int | None:
    if cursor is None or cursor.finalized_through is None:
        return None
    gap = finalized_boundary(now) - views.as_utc(cursor.finalized_through)
    return max(0, int(gap.total_seconds() // 3600))


async def ingest_status(
    session: AsyncSession, cfg: TrafficConfig, now: datetime, tax: CompiledTaxonomy = TAXONOMY
) -> tuple[IngestStatus, TrafficCursor | None]:
    state, reason, cursor = await status(session, cfg, now)
    if state == "unavailable" and (cursor is None or not cursor.lines_total):
        raise LogUnavailableError
    return (
        IngestStatus(
            state=state,
            reason=reason,
            finalized_through=views.as_utc(cursor.finalized_through)
            if cursor and cursor.finalized_through
            else None,
            gap_detected=bool(cursor and cursor.gaps),
            taxonomy_version=tax.version,
            behind_hours=_behind(cursor, now),
        ),
        cursor,
    )


def status_from_report(
    report: IngestReport, cursor: TrafficCursor | None, now: datetime
) -> IngestStatus:
    if report.state == "unavailable" and (cursor is None or not cursor.lines_total):
        raise LogUnavailableError
    return IngestStatus(
        state=report.state,
        reason=report.reason,
        finalized_through=views.as_utc(report.finalized_through)
        if report.finalized_through
        else None,
        gap_detected=report.gap_detected,
        taxonomy_version=report.taxonomy_version,
        behind_hours=_behind(cursor, now),
    )


async def traffic(
    session: AsyncSession,
    cfg: TrafficConfig,
    now: datetime,
    period: Period,
    class_id: TrafficClass | None,
    tax: CompiledTaxonomy = TAXONOMY,
) -> TrafficResponse:
    ingest, cursor = await ingest_status(session, cfg, now, tax)
    start, end, bucket, n_points = period_window(period, now)
    step = timedelta(hours=1) if bucket == "hour" else timedelta(days=1)
    prev_start = start - (end - start)
    # Like with like (Jony §9.1, "compared with yesterday at this hour"): the period runs to the
    # current hour, so the previous one stops at the same point of its own span. Comparing a few
    # hours of today with all of yesterday read as "▼ 90%" on every row at 04:00 UTC.
    # Today counts the open hour (in memory); 7d/30d count finished hours only.
    this_hour = now.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    so_far = min(end, this_hour + (timedelta(hours=1) if period == "today" else timedelta(0)))
    prev_end = prev_start + (so_far - start)
    hours = await views.class_hour_counts(session, start, end)
    previous = await views.class_totals(session, prev_start, prev_end)
    provisional: dict[datetime, dict[str, int]] = {}
    if period == "today" and ingest.state == "current":
        for oh in await read_open_hours(session, cfg, now, tax):
            if start <= oh.hour < end:
                provisional[oh.hour] = oh.counts

    cov_start = (
        views.as_utc(cursor.first_line_at).replace(minute=0, second=0, microsecond=0)
        if cursor and cursor.first_line_at
        else None
    )
    fin = views.as_utc(cursor.finalized_through) if cursor and cursor.finalized_through else None
    uniq = await views.uniques(session, start.date(), end.date())
    gap_days = set()
    if uniq.gap_days:
        from models.traffic import TrafficDaily

        rows = await session.execute(
            select(TrafficDaily.day).where(
                TrafficDaily.gap.is_(True),
                TrafficDaily.day >= start.date(),
                TrafficDaily.day < end.date(),
            )
        )
        gap_days = set(rows.scalars())

    def covered(t: datetime) -> bool:
        if t in provisional:
            return True
        if cov_start is None or fin is None:
            return False
        if t.date() in gap_days:
            return False
        return t + step > cov_start and t < fin

    classes = [class_id] if class_id else list(CLASS_ORDER)
    series: list[ClassSeries] = []
    grand = 0
    for c in CLASS_ORDER:
        points: list[SeriesPoint] = []
        total = 0
        for i in range(n_points):
            t = start + step * i
            if bucket == "hour":
                count = hours.get(c, {}).get(t, 0)
            else:
                count = sum(v for h, v in hours.get(c, {}).items() if t <= h < t + step)
            extra = provisional.get(t, {}).get(c, 0) if bucket == "hour" else 0
            total += count + extra
            points.append(
                SeriesPoint(
                    t=t,
                    count=count + extra if covered(t) else None,
                    provisional=t in provisional,
                )
            )
        grand += total
        if c in classes:
            prev = previous.get(c, 0)
            series.append(
                ClassSeries(
                    class_id=c,
                    label=CLASS_LABELS[c],
                    total=total,
                    previous_total=prev,
                    change_pct=None if prev == 0 else round((total - prev) * 100.0 / prev, 1),
                    points=points,
                )
            )
    families = None
    if class_id:
        fams = await views.family_totals(session, start, end, class_id)
        families = [
            FamilyTotal(
                family=f,
                label=tax.families[f]["label"] if f in tax.families else "Unnamed",
                purpose=tax.families[f]["purpose"] if f in tax.families else "other",
                total=n,
            )
            for f, n in sorted(fams.items(), key=lambda kv: (-kv[1], kv[0]))
        ]
    people = sum(hours.get("people_pages", {}).values()) + sum(
        p.get("people_pages", 0) for p in provisional.values()
    )
    return TrafficResponse(
        period=period,
        bucket=bucket,
        start=start,
        end=end,
        timezone="UTC",
        total_requests=grand if not class_id else sum(s.total for s in series),
        classes=series,
        families=families,
        overflow_requests=await views.overflow_requests(session, start, end),
        uniques=Uniques(
            people_visitor_days=uniq.visitor_days, floor=uniq.floor, gap_days=uniq.gap_days
        ),
        beacon=BeaconComparison(
            server_people_pages=people,
            beacon_pageviews=await views.beacon_pageviews(session, start, end),
            note=BEACON_NOTE,
        ),
        ingest=ingest,
        coverage_start=cov_start,
        previous_coverage_complete=(
            cov_start is not None
            and cov_start <= prev_start
            and not await _gap_between(session, prev_start, prev_end)
        ),
    )


async def _gap_between(session: AsyncSession, start: datetime, end: datetime) -> bool:
    from models.traffic import TrafficDaily

    row = await session.execute(
        select(TrafficDaily.day)
        .where(
            TrafficDaily.gap.is_(True),
            TrafficDaily.day >= start.date(),
            TrafficDaily.day < end.date(),
        )
        .limit(1)
    )
    return row.first() is not None


async def crawl_matrix(
    session: AsyncSession,
    cfg: TrafficConfig,
    now: datetime,
    period: Period,
    view: View,
    limit: int,
    offset: int,
    tax: CompiledTaxonomy = TAXONOMY,
) -> CrawlMatrixResponse:
    ingest, _ = await ingest_status(session, cfg, now, tax)
    start, end, _, _ = period_window(period, now)
    published = await _published_pages(session)
    fam_to_col = views.column_families(tax, view)
    cells, fetched = await views.crawl_cells(session, start, end, fam_to_col, tax)
    human = await views.path_counts(session, start, end, "people_pages")
    ordered = sorted(published, key=lambda p: (-human.get(p, 0), p))
    rows = []
    for path in ordered[offset : offset + limit]:
        row_cells = []
        for col in CRAWL_COLUMNS:
            c = cells.get(path, {}).get(col)
            last_status = c["last_status"] if c else None
            row_cells.append(
                CrawlCell(
                    column=col,
                    fetches=c["fetches"] if c else 0,
                    last_fetch=c["last_fetch"] if c else None,
                    last_family=c["last_family"] if c else None,
                    last_family_label=(
                        tax.families[c["last_family"]]["label"] if c and c["last_family"] else None
                    ),
                    last_purpose=c["last_purpose"] if c else None,
                    last_status=last_status,
                    non_200=last_status is not None and last_status not in (200, 304),
                )
            )
        rows.append(CrawlRow(path=path, human_views=human.get(path, 0), cells=row_cells))
    training, answer = views.column_kinds(tax)
    return CrawlMatrixResponse(
        period=period,
        view=view,
        columns=list(CRAWL_COLUMNS),
        rows=rows,
        total_rows=len(ordered),
        unlisted_fetched_paths=len(fetched - set(published)),
        ingest=ingest,
        training_columns=training,
        answer_columns=answer,
    )


async def _published_pages(session: AsyncSession) -> list[str]:
    """The sitemap's set: published pages only (redirect sources are not pages)."""
    from core.traffic.parse import canonical_path
    from models.pages import Page

    pages = list((await session.execute(select(Page).where(Page.status == "published"))).scalars())
    by_id = {p.id: p for p in pages}
    out: list[str] = []
    for p in pages:
        if p.is_home:
            out.append("/")
        elif p.parent_id is None:
            out.append(canonical_path(f"/{p.slug}"))
        elif p.parent_id in by_id:
            out.append(canonical_path(f"/{by_id[p.parent_id].slug}/{p.slug}"))
    return sorted(set(out))


REQUEST_ROWS = 500


async def requests(
    session: AsyncSession,
    cfg: TrafficConfig,
    now: datetime,
    period: Period,
    tax: CompiledTaxonomy = TAXONOMY,
) -> RequestsResponse:
    ingest, _ = await ingest_status(session, cfg, now, tax)
    start, end, _, _ = period_window(period, now)
    rows, total = await views.request_rows(session, start, end, REQUEST_ROWS)
    return RequestsResponse(
        period=period,
        rows=[
            RequestRow(
                path=p,
                class_id=cast(TrafficClass, c),  # stored class_ids come from the taxonomy's set
                family=f or None,
                family_label=tax.families[f]["label"] if f in tax.families else None,
                status=s,
                host=h,
                count=n,
            )
            for p, c, f, s, h, n in rows
        ],
        total_rows=total,
        truncated=total > len(rows),
        ingest=ingest,
    )


async def not_found(
    session: AsyncSession,
    cfg: TrafficConfig,
    now: datetime,
    period: Period,
    tax: CompiledTaxonomy = TAXONOMY,
) -> NotFoundResponse:
    ingest, _ = await ingest_status(session, cfg, now, tax)
    start, end, _, _ = period_window(period, now)
    broken, broken_total = await views.broken_rows(
        session, start, end, cfg.hosts, views.BROKEN_LIMIT
    )
    patterns, held = await views.scanner_patterns(session, start, end, tax)
    return NotFoundResponse(
        period=period,
        broken=[BrokenRow(**b) for b in broken],
        broken_total=broken_total,
        scanners_held_total=held,
        scanner_top=[ScannerPattern(**p) for p in patterns],
        ingest=ingest,
    )


def _total(body: dict[str, Any], class_id: str) -> int:
    return next((int(t["this_month"]) for t in body["totals"] if t["class_id"] == class_id), 0)


async def statements(session: AsyncSession, now: datetime) -> StatementListResponse:
    rows = (
        await session.execute(select(TrafficStatement).order_by(TrafficStatement.month.desc()))
    ).scalars()
    out = []
    for s in rows:
        label = month_label(s.month)
        body = s.body_json
        out.append(
            StatementSummary(
                month=label,
                closed_at=views.as_utc(s.closed_at),
                taxonomy_version=s.taxonomy_version,
                total_requests=int(body["total_requests"]),
                people_pages=_total(body, "people_pages"),
                answer_fetches=_total(body, "ai_answer"),
                broken_404s=_total(body, "broken"),
                coverage_complete=bool(body["coverage"]["complete"]),
                csv_url=f"/api/analytics/statements/{label}.csv",
            )
        )
    return StatementListResponse(statements=out, open_month=month_label(now.astimezone(UTC)))


async def statement_or_state(
    session: AsyncSession, month: str, now: datetime
) -> TrafficStatement | str:
    """The stored statement, or "open" (409) / "missing" (404)."""
    year, mon = int(month[:4]), int(month[5:7])
    start = datetime(year, mon, 1, tzinfo=UTC)
    stmt = await session.get(TrafficStatement, start.date())
    if stmt is not None:
        return stmt
    if next_month(start) > now:
        return "open"
    cursor = await session.get(TrafficCursor, 1)
    if cursor is not None and cursor.first_line_at is not None:
        first_month = month_start(views.as_utc(cursor.first_line_at).date())
        if start >= first_month:
            return "open"  # ended, but not yet closed: the next ingest closes it
    return "missing"


__all__ = [
    "LogUnavailableError",
    "crawl_matrix",
    "ingest_status",
    "not_found",
    "published_paths",
    "statement_or_state",
    "statements",
    "status_from_report",
    "traffic",
]
