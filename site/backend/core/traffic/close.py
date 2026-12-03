"""The monthly close: a finished month → one immutable statement (BACKLOG-0265 S5, §2.7).

A statement is built once, from the finalized hourly rows, the daily counts and the beacon, and
stored with its CSV already rendered. It is never rebuilt and never updated: the app role cannot
(`core/db_roles.py`, O-10), and no code path tries. A later taxonomy change restates the PREVIOUS
month forward, as `adjustments` on the next statement, the way a bank corrects a posted entry.

WHEN (contract §2.7, Jen's S5 tests). At every ingest, for each ended month (UTC, Angela's ruling
1) with no statement yet, once every hour of it is finalized. A month the log never reached is not
stated at all; a month the log reached late is stated with its coverage gap on its first line.
A race is harmless: the insert is ON CONFLICT (month) DO NOTHING.

WHAT IS BOUNDED (Orly Q5). Every top-N list ≤ 25 entries and every string ≤ 256 characters.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import record_event
from core.traffic import views
from core.traffic.classify import CLASS_LABELS, CLASS_ORDER, CRAWL_COLUMNS, CompiledTaxonomy
from core.traffic.csv_render import render_csv
from models.traffic import (
    TrafficBrokenReferrer,
    TrafficCursor,
    TrafficHourly,
    TrafficStatement,
)

RETENTION = timedelta(days=90)
MAX_STR = 256

# Verbatim footnotes (Madi M-1, M-9; Orly O-1). They go on every statement.
METHODOLOGY_FIXED = (
    "Every number here comes from the server's own record of requests, except the browser count, "
    "which comes from the consented page beacon. The two are never added together.",
    "Each request is counted in exactly one class, by the published taxonomy named above. "
    "A bot is identified by the name it declares; the name can be imitated.",
    "AI agents that browse as a normal browser are counted as people. "
    "Google does not separate AI Overviews from Search fetches.",
    "Google does not identify training fetches. Google-Extended is a robots.txt switch, and "
    "Googlebot's fetches cannot be split.",
    "Visitors are counted per day and added up as visitor-days; no visitor is identified or "
    "followed from one day to the next, so a month has no unique-visitor figure.",
    "A fetch by an AI system is not a citation: the server can see that a page was read, not "
    "whether an answer used it.",
    "Days and months are UTC.",
)


def month_start(d: date) -> datetime:
    return datetime(d.year, d.month, 1, tzinfo=UTC)


def next_month(d: datetime) -> datetime:
    return datetime(d.year + (d.month == 12), d.month % 12 + 1, 1, tzinfo=UTC)


def month_label(d: date | datetime) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def _s(value: str) -> str:
    return value if len(value) <= MAX_STR else value[: MAX_STR - 1] + "…"


def _change(this: int, last: int | None) -> float | None:
    if last is None or last == 0:
        return None
    return round((this - last) * 100.0 / last, 1)


def _iso(t: datetime | None) -> str | None:
    return None if t is None else views.as_utc(t).isoformat().replace("+00:00", "Z")


async def _previous_totals(
    session: AsyncSession, start: datetime, cursor: TrafficCursor
) -> tuple[dict[str, int] | None, TrafficStatement | None]:
    prev_start = month_start((start - timedelta(days=1)).date())
    prev = await session.get(TrafficStatement, prev_start.date())
    if prev is not None:
        return {t["class_id"]: t["this_month"] for t in prev.body_json["totals"]}, prev
    first = cursor.first_line_at
    if first is not None and views.as_utc(first) <= prev_start:
        return await views.class_totals(session, prev_start, start), None
    return None, None


async def build_body(
    session: AsyncSession,
    month: date,
    *,
    now: datetime,
    tax: CompiledTaxonomy,
    cursor: TrafficCursor,
    known_paths: frozenset[str],
    adjustments: list[dict[str, Any]],
    adjustment_note: str | None,
) -> dict[str, Any]:
    start = month_start(month)
    end = next_month(start)
    totals = await views.class_totals(session, start, end)
    last, _ = await _previous_totals(session, start, cursor)
    hours = await views.class_hour_counts(session, start, end)
    days_in_month = (end - start).days

    first_line = views.as_utc(cursor.first_line_at) if cursor.first_line_at else None
    covered_from = (
        max(start, first_line.replace(minute=0, second=0, microsecond=0)) if first_line else end
    )
    uniq = await views.uniques(session, start.date(), end.date())
    gap_day_hours = uniq.gap_days * 24
    gap_hours = int((covered_from - start).total_seconds() // 3600) + gap_day_hours
    first_hour_rows = [h for series in hours.values() for h in series]
    coverage = {
        "first_line": _iso(min(first_hour_rows)) if first_hour_rows else None,
        "last_line": _iso(max(first_hour_rows) + timedelta(hours=1)) if first_hour_rows else None,
        "gap_hours": gap_hours,
        "complete": gap_hours == 0,
    }

    daily = []
    for class_id in CLASS_ORDER:
        per_day = [0] * days_in_month
        for h, n in hours.get(class_id, {}).items():
            per_day[(h - start).days] += n
        counts: list[int | None] = [
            per_day[i] if start + timedelta(days=i + 1) > covered_from else None
            for i in range(days_in_month)
        ]
        daily.append({"class_id": class_id, "counts": counts})

    people = await views.path_counts(session, start, end, "people_pages")
    top_pages = sorted(people.items(), key=lambda kv: (-kv[1], kv[0]))[: views.TOP_N]
    # The previous month's count per page, where the record covered that month at all; None
    # (not 0) when it did not, so "new" is never claimed for a page we simply could not see.
    prev_start = month_start((start - timedelta(days=1)).date())
    prev_people: dict[str, int] | None = None
    if first_line is not None and first_line < start:
        prev_people = await views.path_counts(session, prev_start, start, "people_pages")

    answer_fams = {
        fid: f
        for fid, f in tax.families.items()
        if f["purpose"] in ("index", "on_request") and f["column"] is not None
    }
    answer_rows: list[dict[str, Any]] = []
    for fid, fam in answer_fams.items():
        per_path = await _family_paths(session, start, end, fid)
        for path, n in per_path.items():
            answer_rows.append(
                {
                    "path": _s(path),
                    "column": fam["column"],
                    "family": fid,
                    "purpose": fam["purpose"],
                    "count": n,
                }
            )
    answer_rows.sort(key=lambda r: (-r["count"], r["path"], r["family"]))

    fam_to_col = views.column_families(tax, "all")
    cells, _ = await views.crawl_cells(session, start, end, fam_to_col, tax)
    gaps = []
    for path in sorted(known_paths, key=lambda p: (-people.get(p, 0), p)):
        missing = [c for c in CRAWL_COLUMNS if c not in cells.get(path, {})]
        if missing:
            gaps.append({"path": _s(path), "columns_missing": missing})
    broken, _ = await views.broken_rows(session, start, end, frozenset(), views.TOP_N)
    for b in broken:
        b["path"] = _s(b["path"])
        b["first_seen"] = _iso(b["first_seen"])
        b["last_seen"] = _iso(b["last_seen"])

    total = sum(totals.values())
    methodology = [
        f"Taxonomy version {tax.version}.",
        *METHODOLOGY_FIXED,
    ]
    if not coverage["complete"]:
        methodology.insert(
            0,
            f"Coverage is incomplete: {gap_hours} of {days_in_month * 24} hours of this month have "
            "no server record (the record began later, or its lines were gone before they were "
            "read). Those hours are gaps, not zeros.",
        )
    if adjustment_note:
        methodology.append(adjustment_note)
    covered_days = max(uniq.covered_days, 0)
    return {
        "month": month_label(start),
        "period_start": _iso(start),
        "period_end": _iso(end),
        "timezone": "UTC",
        "closed_at": _iso(now),
        "taxonomy_version": tax.version,
        "coverage": coverage,
        "total_requests": total,
        "totals": [
            {
                "class_id": c,
                "label": CLASS_LABELS[c],
                "this_month": totals.get(c, 0),
                "last_month": None if last is None else last.get(c, 0),
                "change_pct": None if last is None else _change(totals.get(c, 0), last.get(c, 0)),
            }
            for c in CLASS_ORDER
        ],
        "uniques": {
            "people_visitor_days": uniq.visitor_days,
            "floor": uniq.floor,
            "gap_days": uniq.gap_days,
        },
        "people_visitors_daily_avg": round(uniq.visitor_days / covered_days, 1)
        if covered_days
        else 0.0,
        "beacon_pageviews": await views.beacon_pageviews(session, start, end),
        "top_pages": [
            {
                "path": _s(p),
                "count": n,
                "previous_count": None if prev_people is None else prev_people.get(p, 0),
            }
            for p, n in top_pages
        ],
        "top_answer_fetched": answer_rows[: views.TOP_N],
        "crawl_gaps": gaps[: views.TOP_N],
        "broken": broken,
        "adjustments": adjustments[: views.TOP_N],
        "methodology": [_s(m) for m in methodology][: views.TOP_N],
        "daily": daily,
    }


async def _family_paths(
    session: AsyncSession, start: datetime, end: datetime, family: str
) -> dict[str, int]:
    from sqlalchemy import func

    stmt = (
        select(TrafficHourly.path_key, func.sum(TrafficHourly.count))
        .where(
            TrafficHourly.hour >= start,
            TrafficHourly.hour < end,
            TrafficHourly.family == family,
            TrafficHourly.class_id == "ai_answer",
        )
        .group_by(TrafficHourly.path_key)
    )
    return {
        p: int(n)
        for p, n in (await session.execute(stmt)).all()
        if not p.startswith(("scanner:", "asset:"))
    }


async def _adjustments(
    session: AsyncSession, start: datetime, tax: CompiledTaxonomy, cfg: Any
) -> tuple[list[dict[str, Any]], str | None]:
    """If the previous statement was closed under another taxonomy, restate it from the raw log
    under this one and carry the difference forward. The previous statement is never touched."""
    from core.traffic.ingest import restate_range

    prev_start = month_start((start - timedelta(days=1)).date())
    prev = await session.get(TrafficStatement, prev_start.date())
    if prev is None or prev.taxonomy_version == tax.version:
        return [], None
    first_line = prev.body_json["coverage"]["first_line"]
    covered_from = datetime.fromisoformat(first_line.replace("Z", "+00:00")) if first_line else None
    restated = (
        None
        if cfg is None
        else await restate_range(session, cfg, tax, prev_start, start, covered_from)
    )
    label = month_label(prev_start)
    if restated is None:
        return [], (
            f"The taxonomy changed from {prev.taxonomy_version} to {tax.version}. {label} could "
            "not be restated: its server record is no longer on the box (not recomputable)."
        )
    old = {t["class_id"]: t["this_month"] for t in prev.body_json["totals"]}
    rows = [
        {
            "month": label,
            "taxonomy_from": prev.taxonomy_version,
            "taxonomy_to": tax.version,
            "class_id": c,
            "delta": restated.get(c, 0) - old.get(c, 0),
            "reason": _s(
                f"{label} re-read from the server record under taxonomy {tax.version} "
                f"(closed under {prev.taxonomy_version}): {CLASS_LABELS[c]} "
                f"{'+' if restated.get(c, 0) > old.get(c, 0) else ''}"
                f"{restated.get(c, 0) - old.get(c, 0)}."
            ),
        }
        for c in CLASS_ORDER
        if restated.get(c, 0) != old.get(c, 0)
    ]
    note = (
        f"The taxonomy changed from {prev.taxonomy_version} to {tax.version}. {label} restated "
        "under the new one is shown as adjustments; its statement is unchanged."
    )
    return rows, note


async def close_month(
    session: AsyncSession,
    month: date,
    *,
    now: datetime,
    tax: CompiledTaxonomy,
    cfg: Any = None,
    known_paths: frozenset[str] = frozenset(),
) -> TrafficStatement | None:
    """Close `month` if it can be closed; None if it cannot yet (or already is)."""
    start = month_start(month)
    end = next_month(start)
    if await session.get(TrafficStatement, start.date()) is not None:
        return None
    cursor = await session.get(TrafficCursor, 1)
    if (
        cursor is None
        or cursor.finalized_through is None
        or views.as_utc(cursor.finalized_through) < end
        or cursor.first_line_at is None
        or views.as_utc(cursor.first_line_at) >= end
        or now < end
    ):
        return None
    adjustments, note = await _adjustments(session, start, tax, cfg)
    body = await build_body(
        session,
        start.date(),
        now=now,
        tax=tax,
        cursor=cursor,
        known_paths=known_paths,
        adjustments=adjustments,
        adjustment_note=note,
    )
    csv_text, _rows = render_csv(body)
    values = {
        "month": start.date(),
        "closed_at": now,
        "taxonomy_version": tax.version,
        "body_json": body,
        "csv_text": csv_text,
        "csv_sha256": hashlib.sha256(csv_text.encode("utf-8")).hexdigest(),
    }
    ins = pg_insert if session.get_bind().dialect.name == "postgresql" else sqlite_insert
    result = await session.execute(
        ins(TrafficStatement).values(**values).on_conflict_do_nothing(index_elements=["month"])
    )
    if getattr(result, "rowcount", 1) == 0:
        await session.rollback()
        return await session.get(TrafficStatement, start.date())
    await record_event(
        session,
        action="analytics.statement_closed",
        actor="system",
        target_type="traffic_statement",
        target_id=month_label(start),
        detail={
            "month": month_label(start),
            "taxonomy_version": tax.version,
            "requests": body["total_requests"],
        },
        commit=False,
    )
    await session.commit()
    return await session.get(TrafficStatement, start.date())


async def close_due_months(
    session: AsyncSession, *, now: datetime, tax: CompiledTaxonomy, cfg: Any = None
) -> list[str]:
    """Close every ended, fully finalized, unstated month in order; then apply retention."""
    from core.traffic.ingest import published_paths

    cursor = await session.get(TrafficCursor, 1)
    if cursor is None or cursor.first_line_at is None or cursor.finalized_through is None:
        return []
    closed: list[str] = []
    m = month_start(views.as_utc(cursor.first_line_at).date())
    limit = min(views.as_utc(cursor.finalized_through), now)
    known: frozenset[str] | None = None
    while next_month(m) <= limit:
        if await session.get(TrafficStatement, m.date()) is None:
            known = known if known is not None else await published_paths(session)
            stmt = await close_month(
                session, m.date(), now=now, tax=tax, cfg=cfg, known_paths=known
            )
            if stmt is not None:
                closed.append(month_label(m))
        m = next_month(m)
    if closed:
        cutoff = now - RETENTION
        await session.execute(delete(TrafficHourly).where(TrafficHourly.hour < cutoff))
        await session.execute(
            delete(TrafficBrokenReferrer).where(TrafficBrokenReferrer.hour < cutoff)
        )
        await session.commit()
    return closed
