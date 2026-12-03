"""Server-log visits for a named set of paths, over the ledger's periods (BACKLOG-0283c).

The traffic ledger (BACKLOG-0265) counts people's page views per path per hour. Audience shows
them by class; a module that owns some paths (the shop: `/shop` and its product pages) needs the
same counts for just those paths, on the same Today / 7 days / 30 days windows, with the same
honesty about gaps. This is that one read, for any module. Core names no module here: the caller
passes the paths.

NULL IS NOT ZERO (Audience's D-12). A bucket the ledger has a finalized record for is a number,
0 included. A bucket it has no record for is None: before the log starts, inside a day the
ingest marked as a gap, or an hour not finalized yet. Unlike Audience's Traffic tab, this read
doesn't show Today's still-open hour: the shop view is a summary, so the open hour is simply
not yet counted, and it says so by being null.

THE COMPARISON IS LIKE WITH LIKE. `previous` covers the same span of the previous period, up to
the same finalized point, as Audience does ("compared with yesterday at this hour").
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic.ingest import finalized_boundary, load_cursor
from core.traffic.responses import Bucket, period_window
from core.traffic.views import as_utc
from models.traffic import TrafficDaily, TrafficHourly
from schemas.traffic import Period

PEOPLE_PAGES = "people_pages"


@dataclass(frozen=True, slots=True)
class PathSeries:
    bucket: Bucket
    start: datetime
    end: datetime
    times: list[datetime]
    points: dict[str, list[int | None]]  # path → one value per bucket, None where not covered
    totals: dict[str, int]
    previous: dict[str, int]
    covered: list[bool]


async def path_series(
    session: AsyncSession, paths: Iterable[str], period: Period, now: datetime
) -> PathSeries:
    wanted = sorted(set(paths))
    start, end, bucket, n_points = period_window(period, now)
    step = timedelta(hours=1) if bucket == "hour" else timedelta(days=1)
    times = [start + step * i for i in range(n_points)]

    cursor = await load_cursor(session)
    cov_start = (
        as_utc(cursor.first_line_at).replace(minute=0, second=0, microsecond=0)
        if cursor and cursor.first_line_at
        else None
    )
    fin = as_utc(cursor.finalized_through) if cursor and cursor.finalized_through else None
    gap_days = set(
        (
            await session.execute(
                select(TrafficDaily.day).where(
                    TrafficDaily.gap.is_(True),
                    TrafficDaily.day >= start.date(),
                    TrafficDaily.day < end.date(),
                )
            )
        ).scalars()
    )

    def is_covered(t: datetime) -> bool:
        if cov_start is None or fin is None or t.date() in gap_days:
            return False
        return t + step > cov_start and t < fin

    covered = [is_covered(t) for t in times]

    by_hour: dict[str, dict[datetime, int]] = {p: {} for p in wanted}
    if wanted:
        rows = await session.execute(
            select(TrafficHourly.path_key, TrafficHourly.hour, func.sum(TrafficHourly.count))
            .where(
                TrafficHourly.hour >= start,
                TrafficHourly.hour < end,
                TrafficHourly.class_id == PEOPLE_PAGES,
                TrafficHourly.path_key.in_(wanted),
            )
            .group_by(TrafficHourly.path_key, TrafficHourly.hour)
        )
        for path, hour, n in rows.all():
            by_hour[path][as_utc(hour)] = int(n)

    points: dict[str, list[int | None]] = {}
    totals: dict[str, int] = {}
    for p in wanted:
        values: list[int | None] = []
        for t, ok in zip(times, covered, strict=True):
            n = sum(v for h, v in by_hour[p].items() if t <= h < t + step)
            values.append(n if ok else None)
        points[p] = values
        totals[p] = sum(v for v in values if v is not None)

    # The previous period, to the same finalized point of its own span.
    so_far = min(end, finalized_boundary(now)) if fin is None else min(end, fin)
    prev_start = start - (end - start)
    prev_end = prev_start + max(timedelta(0), so_far - start)
    previous: dict[str, int] = {p: 0 for p in wanted}
    if wanted and prev_end > prev_start:
        prev_rows = await session.execute(
            select(TrafficHourly.path_key, func.sum(TrafficHourly.count))
            .where(
                TrafficHourly.hour >= prev_start,
                TrafficHourly.hour < prev_end,
                TrafficHourly.class_id == PEOPLE_PAGES,
                TrafficHourly.path_key.in_(wanted),
            )
            .group_by(TrafficHourly.path_key)
        )
        for path, n in prev_rows.all():
            previous[path] = int(n)

    return PathSeries(bucket, start, end, times, points, totals, previous, covered)
