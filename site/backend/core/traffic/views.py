"""Read-side queries over the ledger's own tables (BACKLOG-0265 S2/S4/S5).

Nothing here touches the log directory: these read `traffic_*`, `pages`, `redirects` and
`analytics_events` only, so the GETs they serve are plain reads. Every aggregate is grouped in SQL
at hour grain and bucketed here, which keeps one code path for SQLite and Postgres (the day and
month boundaries are UTC by Angela's ruling 1, so a day bucket is `hour.date()`).
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic.classify import CLASS_ORDER, CRAWL_COLUMNS, CompiledTaxonomy, CrawlColumn
from core.traffic.parse import OTHER
from models.analytics_event import AnalyticsEvent
from models.redirects import Redirect
from models.traffic import TrafficBrokenReferrer, TrafficDaily, TrafficHourly

TOP_N = 25
BROKEN_LIMIT = 200
SCANNER_TOP = 10


def as_utc(t: datetime) -> datetime:
    """SQLite returns naive datetimes for timezone-aware columns; Postgres returns aware ones."""
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


async def class_hour_counts(
    session: AsyncSession, start: datetime, end: datetime
) -> dict[str, dict[datetime, int]]:
    stmt = (
        select(TrafficHourly.class_id, TrafficHourly.hour, func.sum(TrafficHourly.count))
        .where(TrafficHourly.hour >= start, TrafficHourly.hour < end)
        .group_by(TrafficHourly.class_id, TrafficHourly.hour)
    )
    out: dict[str, dict[datetime, int]] = defaultdict(dict)
    for class_id, hour, total in (await session.execute(stmt)).all():
        out[class_id][as_utc(hour)] = int(total)
    return out


async def class_totals(session: AsyncSession, start: datetime, end: datetime) -> dict[str, int]:
    stmt = (
        select(TrafficHourly.class_id, func.sum(TrafficHourly.count))
        .where(TrafficHourly.hour >= start, TrafficHourly.hour < end)
        .group_by(TrafficHourly.class_id)
    )
    return {c: int(n) for c, n in (await session.execute(stmt)).all()}


async def family_totals(
    session: AsyncSession, start: datetime, end: datetime, class_id: str
) -> dict[str, int]:
    stmt = (
        select(TrafficHourly.family, func.sum(TrafficHourly.count))
        .where(
            TrafficHourly.hour >= start,
            TrafficHourly.hour < end,
            TrafficHourly.class_id == class_id,
        )
        .group_by(TrafficHourly.family)
    )
    return {f: int(n) for f, n in (await session.execute(stmt)).all()}


async def overflow_requests(session: AsyncSession, start: datetime, end: datetime) -> int:
    stmt = select(func.coalesce(func.sum(TrafficHourly.count), 0)).where(
        TrafficHourly.hour >= start, TrafficHourly.hour < end, TrafficHourly.path_key == OTHER
    )
    return int((await session.execute(stmt)).scalar_one())


async def path_counts(
    session: AsyncSession, start: datetime, end: datetime, class_id: str
) -> dict[str, int]:
    stmt = (
        select(TrafficHourly.path_key, func.sum(TrafficHourly.count))
        .where(
            TrafficHourly.hour >= start,
            TrafficHourly.hour < end,
            TrafficHourly.class_id == class_id,
        )
        .group_by(TrafficHourly.path_key)
    )
    return {p: int(n) for p, n in (await session.execute(stmt)).all()}


@dataclass(frozen=True, slots=True)
class UniquesSummary:
    visitor_days: int
    floor: bool
    gap_days: int
    covered_days: int
    by_day: dict[date, int]


async def uniques(session: AsyncSession, first: date, last_exclusive: date) -> UniquesSummary:
    rows = (
        await session.execute(
            select(TrafficDaily).where(TrafficDaily.day >= first, TrafficDaily.day < last_exclusive)
        )
    ).scalars()
    total = gaps = covered = 0
    floor = False
    by_day: dict[date, int] = {}
    for r in rows:
        if r.gap:
            gaps += 1
            continue
        total += r.people_uniques
        floor = floor or r.uniques_floor
        covered += 1
        by_day[r.day] = r.people_uniques
    return UniquesSummary(total, floor, gaps, covered, by_day)


async def beacon_pageviews(session: AsyncSession, start: datetime, end: datetime) -> int:
    stmt = (
        select(func.count())
        .select_from(AnalyticsEvent)
        .where(
            AnalyticsEvent.event_type == "pageview",
            AnalyticsEvent.ts >= start,
            AnalyticsEvent.ts < end,
        )
    )
    return int((await session.execute(stmt)).scalar_one())


def column_families(tax: CompiledTaxonomy, view: str) -> dict[str, str]:
    """family id → column, for the matrix under Jony's toggle (Madi §4.3).

    Search columns (Google/Bing/Apple) keep their search families under every view; the toggle
    filters the AI families only. "answer" = index ∪ on_request.
    """
    out: dict[str, str] = {}
    for fid, fam in tax.families.items():
        col = fam["column"]
        if col is None:
            continue
        purpose = fam["purpose"]
        is_ai = purpose in ("training", "index", "on_request")
        if view == "training" and is_ai and purpose != "training":
            continue
        if view == "answer" and is_ai and purpose == "training":
            continue
        if view in ("training", "answer") and not is_ai and col not in ("google", "bing", "apple"):
            continue
        out[fid] = col
    return out


def column_kinds(tax: CompiledTaxonomy) -> tuple[list[CrawlColumn], list[CrawlColumn]]:
    """Which columns have a training family and which an answer family (Jony D-29: "–")."""
    training: set[CrawlColumn] = set()
    answer: set[CrawlColumn] = set()
    for fam in tax.families.values():
        if fam["column"] is None:
            continue
        if fam["purpose"] == "training":
            training.add(fam["column"])
        elif fam["purpose"] in ("index", "on_request"):
            answer.add(fam["column"])
    return [c for c in CRAWL_COLUMNS if c in training], [c for c in CRAWL_COLUMNS if c in answer]


async def crawl_cells(
    session: AsyncSession,
    start: datetime,
    end: datetime,
    fam_to_col: dict[str, str],
    tax: CompiledTaxonomy,
) -> tuple[dict[str, dict[str, dict[str, Any]]], set[str]]:
    """path → column → {fetches, last_fetch, last_family, last_purpose, last_status}; plus every
    path any matrix family fetched (for `unlisted_fetched_paths`)."""
    if not fam_to_col:
        return {}, set()
    stmt = (
        select(
            TrafficHourly.path_key,
            TrafficHourly.family,
            TrafficHourly.hour,
            TrafficHourly.status,
            func.sum(TrafficHourly.count),
        )
        .where(
            TrafficHourly.hour >= start,
            TrafficHourly.hour < end,
            TrafficHourly.family.in_(sorted(fam_to_col)),
        )
        .group_by(
            TrafficHourly.path_key, TrafficHourly.family, TrafficHourly.hour, TrafficHourly.status
        )
    )
    seen: dict[tuple[str, str], list[tuple[datetime, str, int, int]]] = defaultdict(list)
    fetched: set[str] = set()
    for path, family, hour, status, n in (await session.execute(stmt)).all():
        if path.startswith(("scanner:", "asset:")) or path == OTHER:
            continue
        fetched.add(path)
        seen[(path, fam_to_col[family])].append((as_utc(hour), family, int(status), int(n)))
    cells: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    for (path, col), entries in seen.items():
        last = max(e[0] for e in entries)
        latest = [e for e in entries if e[0] == last]
        by_family: dict[str, int] = defaultdict(int)
        for _, fam, _, n in latest:
            by_family[fam] += n
        family = min(by_family, key=lambda f: (-by_family[f], f))
        cells[path][col] = {
            "fetches": sum(e[3] for e in entries),
            "last_fetch": last,
            "last_family": family,
            "last_purpose": tax.families[family]["purpose"],
            # The WORST answer in the latest fetched hour: a 404 among 200s is the finding.
            "last_status": max(e[2] for e in latest),
        }
    return cells, fetched


async def request_rows(
    session: AsyncSession, start: datetime, end: datetime, limit: int
) -> tuple[list[tuple[str, str, str, int, str, int]], int]:
    """The explorer's aggregate rows over the hourly table, count desc, at most `limit`."""
    stmt = (
        select(
            TrafficHourly.path_key,
            TrafficHourly.class_id,
            TrafficHourly.family,
            TrafficHourly.status,
            TrafficHourly.host,
            func.sum(TrafficHourly.count),
        )
        .where(TrafficHourly.hour >= start, TrafficHourly.hour < end)
        .group_by(
            TrafficHourly.path_key,
            TrafficHourly.class_id,
            TrafficHourly.family,
            TrafficHourly.status,
            TrafficHourly.host,
        )
    )
    rows = [
        (p, c, f, int(s), h, int(n)) for p, c, f, s, h, n in (await session.execute(stmt)).all()
    ]
    rows.sort(key=lambda r: (-r[5], r[0], r[1], r[2], r[3], r[4]))
    return rows[:limit], len(rows)


async def broken_rows(
    session: AsyncSession, start: datetime, end: datetime, hosts: frozenset[str], limit: int
) -> tuple[list[dict[str, Any]], int]:
    stmt = (
        select(
            TrafficHourly.path_key,
            func.sum(TrafficHourly.count),
            func.min(TrafficHourly.hour),
            func.max(TrafficHourly.hour),
        )
        .where(
            TrafficHourly.hour >= start,
            TrafficHourly.hour < end,
            TrafficHourly.class_id == "broken",
        )
        .group_by(TrafficHourly.path_key)
    )
    agg = [(p, int(n), as_utc(a), as_utc(b)) for p, n, a, b in (await session.execute(stmt)).all()]
    total = sum(n for _, n, _, _ in agg)
    agg.sort(key=lambda r: (-r[1], r[0]))
    top = agg[:limit]
    paths = [p for p, _, _, _ in top]
    refs: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    if paths:
        rstmt = (
            select(
                TrafficBrokenReferrer.path_key,
                TrafficBrokenReferrer.referrer_key,
                func.sum(TrafficBrokenReferrer.count),
            )
            .where(
                TrafficBrokenReferrer.hour >= start,
                TrafficBrokenReferrer.hour < end,
                TrafficBrokenReferrer.path_key.in_(paths),
            )
            .group_by(TrafficBrokenReferrer.path_key, TrafficBrokenReferrer.referrer_key)
        )
        for p, r, n in (await session.execute(rstmt)).all():
            refs[p][r] += int(n)
    redirected = (
        set(
            (
                await session.execute(select(Redirect.old_path).where(Redirect.old_path.in_(paths)))
            ).scalars()
        )
        if paths
        else set()
    )
    rows: list[dict[str, Any]] = []
    for p, n, first, last in top:
        named = {r: c for r, c in refs.get(p, {}).items() if r and r != OTHER}
        top_ref = min(named, key=lambda r: (-named[r], r)) if named else None
        kind = None if top_ref is None else ("internal" if top_ref.startswith("/") else "external")
        rows.append(
            {
                "path": p,
                "count": n,
                "top_referrer": top_ref,
                "referrer_kind": kind,
                "first_seen": first,
                "last_seen": last + timedelta(hours=1) - timedelta(microseconds=1),
                "redirect_exists": p in redirected,
            }
        )
    return rows, total


async def scanner_patterns(
    session: AsyncSession, start: datetime, end: datetime, tax: CompiledTaxonomy
) -> tuple[list[dict[str, Any]], int]:
    counts = await path_counts(session, start, end, "scanners")
    total = sum(counts.values())
    by_rule: dict[str, int] = defaultdict(int)
    for key, n in counts.items():
        rule = "scanner." + key.split(":", 1)[-1] if key.startswith("scanner:") else "scanner.other"
        by_rule[rule] += n
    ranked = sorted(by_rule.items(), key=lambda kv: (-kv[1], kv[0]))[:SCANNER_TOP]
    return [
        {"rule_id": r, "label": tax.rule_labels.get(r, r), "count": n} for r, n in ranked
    ], total


def order_classes(values: dict[str, int]) -> list[tuple[str, int]]:
    return [(c, values.get(c, 0)) for c in CLASS_ORDER]
