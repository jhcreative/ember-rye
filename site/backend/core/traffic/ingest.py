"""Ingest: the raw access log → finalized hourly aggregates, one hour per transaction (§2.5–2.6).

THE ONLY MODULE THAT OPENS THE LOG DIRECTORY BY NAME (Orly O-4; `cursor.py` reads what it is
handed). The directory comes from `TRAFFIC_LOG_DIR` via `TrafficConfig`, and nothing read here
leaves this package except class counts.

WHAT IS PERSISTED, AND WHEN (Orly O-7, contract C-8).
- Only FINALIZED hours: an hour is finalized once a line stamped at least five minutes past its
  end has been read, or the wall clock is past that. Its rows, its referrer rows and the cursor
  advance to the first byte of the next hour are ONE transaction, so a crash replays the whole
  hour or none of it. That is why the upsert may be additive.
- The open hour is aggregated in memory and returned; it is never written.
- An "hour" is the log's own order: a line's hour is the latest hour seen so far in the stream
  (a running maximum). Caddy stamps `ts` at log time, so disorder is sub-millisecond (0.002 s
  worst on the 09-28 fixture, never across an hour). The running maximum makes the grouping a
  pure function of the byte stream, which is what makes it identical however runs are split.

UNIQUES WITHOUT AN IDENTIFIER (Orly O-1, H-1). A day's People clients are an in-memory `set`,
rebuilt by re-reading that day's lines from `day_start_*` on every run, capped at
UNIQUES_CAP (over it the count is a floor, "at least"). Only the COUNT is written. No hash, no
salt, no address is ever stored, so a stolen backup has nothing to reverse.

BOUNDED WORK (Orly M-4, O-6, O-13). One ingest at a time: an in-process lock, plus
`pg_try_advisory_lock` on Postgres so two workers never parse twice. A caller that finds it held
gets the current status at once and never queues holding a pooled connection. Each request reads
at most `byte_budget` new bytes (checked at hour boundaries, so hours stay whole), then says
"catching up" with a true `finalized_through`. The daily catch-up (`python -m
core.traffic.ingest --catch-up`, one crontab line) runs unbounded and is a no-op when current.
"""

from __future__ import annotations

import argparse
import asyncio
import os
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from core.traffic.classify import TAXONOMY, CompiledTaxonomy, parse_ops_nets
from core.traffic.cursor import (
    LogFile,
    LogUnavailable,
    Position,
    find,
    iter_lines,
    list_log_files,
)
from core.traffic.hours import HourAggregate, aggregate_hour
from core.traffic.parse import LogLine, canonical_path, normalize_host, parse_line
from models.pages import Page
from models.redirects import Redirect
from models.traffic import TrafficBrokenReferrer, TrafficCursor, TrafficDaily, TrafficHourly

GRACE = timedelta(minutes=5)
HOUR = timedelta(hours=1)
DEFAULT_BYTE_BUDGET = 64 * 2**20
UNIQUES_CAP = 250_000
_ADVISORY_KEY = 0x0265_7AFF_0001
_LOCAL_LOCK = asyncio.Lock()

State = Literal["current", "catching_up", "unavailable"]
Reason = Literal["log_missing", "log_unreadable", "no_data_yet"]


@dataclass(frozen=True, slots=True)
class TrafficConfig:
    log_dir: Path
    hosts: frozenset[str]
    ops_nets: tuple[Any, ...]


def traffic_config() -> TrafficConfig:
    """From settings. The only reader of TRAFFIC_LOG_DIR outside core/config.py (O-4)."""
    from core.config import get_settings

    s = get_settings()
    domain = normalize_host(s.DOMAIN)
    hosts = {domain, f"www.{domain}"} if domain else set()
    hosts |= {normalize_host(h) for h in s.TRAFFIC_HOST_ALIASES.replace(",", " ").split()}
    return TrafficConfig(
        log_dir=Path(s.TRAFFIC_LOG_DIR),
        hosts=frozenset(hosts),
        ops_nets=parse_ops_nets(s.TAILOR_OPS_IPS),
    )


def traffic_now() -> datetime:
    """The clock, as a dependency: tests inject one (no freezegun in the tree, none added)."""
    return datetime.now(UTC)


@dataclass(frozen=True, slots=True)
class OpenHour:
    """Computed in memory, NEVER persisted (O-7)."""

    hour: datetime
    counts: dict[str, int]


@dataclass(frozen=True, slots=True)
class IngestReport:
    state: State
    reason: Reason | None
    finalized_through: datetime | None
    bytes_read: int
    lines_rejected: int
    lines_oversize: int
    gap_detected: bool
    open_hours: tuple[OpenHour, ...]
    months_closed: list[str]
    taxonomy_version: str
    hours_committed: int = 0

    @property
    def open_hour(self) -> OpenHour | None:
        return self.open_hours[-1] if self.open_hours else None


def _aware(t: datetime | None) -> datetime | None:
    """SQLite returns naive datetimes for timezone-aware columns; everything here is UTC."""
    if t is None:
        return None
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def floor_hour(t: datetime) -> datetime:
    return t.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def finalized_boundary(latest: datetime) -> datetime:
    """Every hour that ENDS at or before this instant is finalized."""
    return floor_hour(latest - GRACE)


async def published_paths(session: AsyncSession) -> frozenset[str]:
    """Published page paths (the sitemap's set) plus redirect sources: always admitted (§2.2)."""
    pages = list((await session.execute(select(Page).where(Page.status == "published"))).scalars())
    by_id = {p.id: p for p in pages}
    paths: set[str] = set()
    for p in pages:
        if p.is_home:
            paths.add("/")
        elif p.parent_id is None:
            paths.add(canonical_path(f"/{p.slug}"))
        elif p.parent_id in by_id:
            paths.add(canonical_path(f"/{by_id[p.parent_id].slug}/{p.slug}"))
    redirects = (await session.execute(select(Redirect.old_path))).scalars()
    paths |= {canonical_path(r) for r in redirects}
    return frozenset(paths)


async def load_cursor(session: AsyncSession) -> TrafficCursor | None:
    return (
        await session.execute(select(TrafficCursor).where(TrafficCursor.id == 1))
    ).scalar_one_or_none()


# ---- the stream, as whole effective hours ------------------------------------------------------


@dataclass(slots=True)
class _Group:
    hour: datetime
    start: Position
    end: Position
    replay: bool
    lines: list[LogLine] = field(default_factory=list)
    rejected: int = 0
    oversize: int = 0
    nbytes: int = 0


class _Scan:
    """Walk the stream from `begin`, yielding whole effective hours. Lines before `start` are a
    REPLAY (read again for the day's uniques only). New bytes are budgeted at hour boundaries."""

    def __init__(
        self,
        files: list[LogFile],
        begin: Position,
        start: Position,
        budget: int | None,
        skip_before: datetime | None,
    ) -> None:
        self.files, self.begin, self.start = files, begin, start
        self.budget, self.skip_before = budget, skip_before
        self.max_ts: datetime | None = None
        self.new_bytes = 0
        self.stopped_by_budget = False
        self.first_ts: datetime | None = None

    def _is_replay(self, pos: Position) -> bool:
        return (pos.index, pos.offset) < (self.start.index, self.start.offset)

    def groups(self) -> Iterator[_Group]:
        current: _Group | None = None
        running: datetime | None = None
        orphan_rejects = 0
        orphan_oversize = 0
        orphan_start: Position | None = None
        for raw in iter_lines(self.files, self.begin):
            replay = self._is_replay(raw.start)
            line = None if raw.oversize else parse_line(raw.data)
            if line is None:
                if replay:
                    continue
                if current is not None and not current.replay:
                    current.rejected += int(not raw.oversize)
                    current.oversize += int(raw.oversize)
                    current.end = raw.end
                    current.nbytes += raw.nbytes
                else:
                    orphan_rejects += int(not raw.oversize)
                    orphan_oversize += int(raw.oversize)
                    orphan_start = orphan_start or raw.start
                self.new_bytes += raw.nbytes
                continue
            hour = floor_hour(line.ts)
            eff = hour if running is None or hour > running else running
            if not replay and self.skip_before is not None and eff < self.skip_before:
                continue  # after a gap: an hour already finalized is never added to again
            running = eff
            if not replay:
                self.max_ts = (
                    line.ts if self.max_ts is None or line.ts > self.max_ts else self.max_ts
                )
                self.first_ts = self.first_ts or line.ts
            if current is None or eff > current.hour or current.replay != replay:
                if current is not None:
                    if (
                        not replay
                        and self.budget is not None
                        and self.new_bytes >= self.budget
                        and not current.replay
                    ):
                        self.stopped_by_budget = True
                        yield current
                        return
                    yield current
                current = _Group(hour=eff, start=raw.start, end=raw.end, replay=replay)
                if not replay and orphan_start is not None:
                    current.start = orphan_start
                    current.rejected, current.oversize = orphan_rejects, orphan_oversize
                    orphan_rejects = orphan_oversize = 0
                    orphan_start = None
            current.lines.append(line)
            current.end = raw.end
            current.nbytes += raw.nbytes
            if not replay:
                self.new_bytes += raw.nbytes
        if current is not None:
            yield current


# ---- writes -----------------------------------------------------------------------------------


def _insert(session: AsyncSession) -> Any:
    return pg_insert if session.get_bind().dialect.name == "postgresql" else sqlite_insert


async def _write_hour(session: AsyncSession, agg: HourAggregate) -> None:
    ins = _insert(session)
    rows = [
        {
            "hour": agg.hour,
            "class_id": k[0],
            "family": k[1],
            "path_key": k[2],
            "host": k[3],
            "status": k[4],
            "count": v[0],
            "bytes_out": v[1],
        }
        for k, v in sorted(agg.rows.items())
    ]
    for i in range(0, len(rows), 500):
        stmt = ins(TrafficHourly).values(rows[i : i + 500])
        stmt = stmt.on_conflict_do_update(
            index_elements=["hour", "class_id", "family", "path_key", "host", "status"],
            set_={
                "count": TrafficHourly.count + stmt.excluded.count,
                "bytes_out": TrafficHourly.bytes_out + stmt.excluded.bytes_out,
            },
        )
        await session.execute(stmt)
    refs = [
        {"hour": agg.hour, "path_key": p, "referrer_key": r, "count": n}
        for (p, r), n in sorted(agg.referrers.items())
    ]
    for i in range(0, len(refs), 500):
        rstmt = ins(TrafficBrokenReferrer).values(refs[i : i + 500])
        rstmt = rstmt.on_conflict_do_update(
            index_elements=["hour", "path_key", "referrer_key"],
            set_={"count": TrafficBrokenReferrer.count + rstmt.excluded.count},
        )
        await session.execute(rstmt)


async def _write_day(
    session: AsyncSession, day: date, *, uniques: int, floor: bool, complete: bool, gap: bool
) -> None:
    row = await session.get(TrafficDaily, day)
    if row is None:
        session.add(
            TrafficDaily(
                day=day, people_uniques=uniques, uniques_floor=floor, complete=complete, gap=gap
            )
        )
        return
    if row.complete:
        row.gap = row.gap or gap  # a finalized day's count is never rewritten; a gap may be noted
        return
    row.people_uniques, row.uniques_floor = uniques, floor
    row.complete, row.gap = complete, gap or row.gap


# ---- the run ----------------------------------------------------------------------------------


def _report(
    state: State,
    reason: Reason | None,
    cursor: TrafficCursor | None,
    tax: CompiledTaxonomy,
    **kw: Any,
) -> IngestReport:
    return IngestReport(
        state=state,
        reason=reason,
        finalized_through=kw.pop(
            "finalized_through", _aware(cursor.finalized_through) if cursor else None
        ),
        bytes_read=kw.pop("bytes_read", 0),
        lines_rejected=kw.pop("lines_rejected", 0),
        lines_oversize=kw.pop("lines_oversize", 0),
        gap_detected=kw.pop("gap_detected", False),
        open_hours=kw.pop("open_hours", ()),
        months_closed=kw.pop("months_closed", []),
        taxonomy_version=tax.version,
        hours_committed=kw.pop("hours_committed", 0),
    )


def _open_hours(aggs: list[HourAggregate]) -> tuple[OpenHour, ...]:
    return tuple(OpenHour(hour=a.hour, counts=dict(a.class_counts)) for a in aggs)


async def _run(
    session: AsyncSession,
    cfg: TrafficConfig,
    tax: CompiledTaxonomy,
    now: datetime,
    byte_budget: int | None,
) -> IngestReport:
    from core.traffic.close import close_due_months

    cursor = await load_cursor(session)
    try:
        files, pending = list_log_files(cfg.log_dir)
    except LogUnavailable as exc:
        reason: Reason = "log_missing" if exc.reason == "log_missing" else "log_unreadable"
        return _report("unavailable", reason, cursor, tax)

    known = await published_paths(session)
    gap = False
    skip_before: datetime | None = None
    replay_from: Position | None = None
    day_floor = False
    if cursor is None or cursor.file_head_sha256 is None:
        start = Position(0, 0)
    else:
        idx = find(files, cursor.file_head_sha256)
        if idx is None:
            if pending or not files:
                return _report("catching_up" if files or pending else "current", None, cursor, tax)
            gap, start, skip_before = True, Position(0, 0), _aware(cursor.finalized_through)
        elif not files[idx].gz and files[idx].path.stat().st_size < cursor.offset:
            gap, start, skip_before = True, Position(idx, 0), _aware(cursor.finalized_through)
        else:
            start = Position(idx, cursor.offset)
        ds = find(files, cursor.day_start_head_sha256)
        if (
            not gap
            and ds is not None
            and (ds, cursor.day_start_offset) <= (start.index, start.offset)
        ):
            replay_from = Position(ds, cursor.day_start_offset)
        elif not gap and cursor.day_start_head_sha256 is not None:
            day_floor = True  # the day's first lines aged out: its uniques are "at least"
    if not files:
        return _report("current", "no_data_yet" if cursor is None else None, cursor, tax)

    scan = _Scan(files, replay_from or start, start, byte_budget, skip_before)
    day_sets: dict[date, set[str]] = {}
    pending_aggs: list[tuple[_Group, HourAggregate]] = []
    committed = 0
    rejected = oversize = 0
    finalized_through = _aware(cursor.finalized_through) if cursor else None
    finalized_before = finalized_through  # the gap, if any, starts here
    cur = cursor or TrafficCursor(id=1, offset=0, day_start_offset=0)
    if cursor is None:
        session.add(cur)
        await session.flush()
    if gap:
        cur.gaps = (cur.gaps or 0) + 1

    def uniques_of(day: date) -> tuple[int, bool]:
        s = day_sets.get(day, set())
        return min(len(s), UNIQUES_CAP), len(s) >= UNIQUES_CAP or day_floor

    async def settle_days(
        upto: datetime,
        after_group: Position | None,
        group_start: Position | None,
        group_hour: datetime | None,
    ) -> None:
        """A day is complete once finalized_through reaches its end. Every day whose end falls in
        (previous finalized_through, upto] is written complete, once, and its set discarded."""
        prev = _aware(cur.finalized_through)
        if prev is None:
            if group_hour is None:
                return
            prev = group_hour
        d = prev.date()
        while True:
            end = datetime.combine(d + timedelta(days=1), datetime.min.time(), UTC)
            if end > upto:
                break
            if end > prev:
                u, fl = uniques_of(d)
                await _write_day(session, d, uniques=u, floor=fl, complete=True, gap=False)
                day_sets.pop(d, None)
                # The next day starts at this group's first line when the group is in a later
                # day, else just after it; with no group, at the cursor.
                pos = after_group
                if group_start is not None and group_hour is not None and group_hour >= end:
                    pos = group_start
                if pos is not None:
                    f = files[pos.index]
                    cur.day_start_inode, cur.day_start_head_sha256 = f.inode, f.head
                    cur.day_start_offset = pos.offset
                else:
                    cur.day_start_inode = cur.file_inode
                    cur.day_start_head_sha256 = cur.file_head_sha256
                    cur.day_start_offset = cur.offset
            d += timedelta(days=1)

    async def commit_group(group: _Group, agg: HourAggregate) -> None:
        nonlocal committed, rejected, oversize, finalized_through
        await _write_hour(session, agg)
        if cur.day_start_head_sha256 is None:  # the very first hour ever read starts the day
            head = files[group.start.index]
            cur.day_start_inode, cur.day_start_head_sha256 = head.inode, head.head
            cur.day_start_offset = group.start.offset
        end = group.hour + HOUR
        await settle_days(end, group.end, group.start, group.hour)
        f = files[group.end.index]
        cur.file_inode, cur.file_head_sha256, cur.offset = f.inode, f.head, group.end.offset
        cur.lines_total = (cur.lines_total or 0) + agg.lines + group.rejected + group.oversize
        cur.lines_rejected = (cur.lines_rejected or 0) + group.rejected
        cur.lines_oversize = (cur.lines_oversize or 0) + group.oversize
        first = min(line.ts for line in group.lines)
        last = max(line.ts for line in group.lines)
        known_first, known_last = _aware(cur.first_line_at), _aware(cur.last_line_at)
        cur.first_line_at = min(known_first, first) if known_first else first
        cur.last_line_at = max(known_last, last) if known_last else last
        finalized_through = max(finalized_through, end) if finalized_through else end
        cur.finalized_through = finalized_through
        cur.taxonomy_version = tax.version
        cur.updated_at = now
        await session.commit()
        committed += 1
        rejected += group.rejected
        oversize += group.oversize

    def boundary() -> datetime:
        latest = now if scan.max_ts is None or now >= scan.max_ts else scan.max_ts
        return finalized_boundary(latest)

    for group in scan.groups():
        agg = aggregate_hour(
            group.hour, group.lines, tax, ops_nets=cfg.ops_nets, hosts=cfg.hosts, known_paths=known
        )
        day_sets.setdefault(group.hour.date(), set()).update(agg.people_clients)
        if group.replay:
            continue
        pending_aggs.append((group, agg))
        while len(pending_aggs) > 1 and pending_aggs[0][0].hour + HOUR <= boundary():
            g, a = pending_aggs.pop(0)
            await commit_group(g, a)

    # The stream ended (EOF) or the budget stopped it at an hour boundary.
    edge = boundary()
    while pending_aggs and pending_aggs[0][0].hour + HOUR <= edge:
        g, a = pending_aggs.pop(0)
        await commit_group(g, a)
    open_aggs = [a for _, a in pending_aggs]

    if not scan.stopped_by_budget and cur.first_line_at is not None:
        # Read to the end: every hour before the edge is finalized, whether it had lines or not.
        fin_now = _aware(cur.finalized_through)
        if fin_now is None or edge > fin_now:
            await settle_days(edge, None, None, None)
            cur.finalized_through = edge
            finalized_through = edge
        today = (open_aggs[0].hour if open_aggs else edge).date()
        u, fl = uniques_of(today)
        row = await session.get(TrafficDaily, today)
        if (row is None and u) or (
            row is not None
            and not row.complete
            and (row.people_uniques, row.uniques_floor) != (u, fl)
        ):
            await _write_day(session, today, uniques=u, floor=fl, complete=False, gap=False)
    if gap:
        await _mark_gap_days(session, finalized_before, scan.first_ts)
    if session.dirty or session.new:
        cur.updated_at = now
        cur.taxonomy_version = cur.taxonomy_version or tax.version
        await session.commit()

    months = await close_due_months(session, now=now, tax=tax, cfg=cfg)
    state: State
    if scan.stopped_by_budget or pending:
        state = "catching_up"
    else:
        state = "current"
    reason_out: Reason | None = "no_data_yet" if cur.first_line_at is None else None
    return _report(
        state,
        reason_out,
        cur,
        tax,
        finalized_through=_aware(cur.finalized_through),
        bytes_read=scan.new_bytes,
        lines_rejected=rejected,
        lines_oversize=oversize,
        gap_detected=gap,
        open_hours=() if scan.stopped_by_budget else _open_hours(open_aggs),
        months_closed=months,
        hours_committed=committed,
    )


async def _mark_gap_days(
    session: AsyncSession, fin: datetime | None, first_new: datetime | None
) -> None:
    """The days between what was last finalized and the first line still on disk: a gap,
    shown as one and never as zero (Q3)."""
    if fin is None:
        return
    d = fin.date()
    last = (first_new or fin).date()
    while d <= last:
        await _write_day(session, d, uniques=0, floor=True, complete=True, gap=True)
        d += timedelta(days=1)


async def _busy(session: AsyncSession, tax: CompiledTaxonomy) -> IngestReport:
    return _report("catching_up", None, await load_cursor(session), tax)


async def ingest(
    session: AsyncSession,
    *,
    cfg: TrafficConfig,
    now: datetime,
    tax: CompiledTaxonomy = TAXONOMY,
    byte_budget: int | None = DEFAULT_BYTE_BUDGET,
) -> IngestReport:
    """One single-flight pass. A caller that finds a pass running is answered at once (O-13)."""
    if _LOCAL_LOCK.locked():
        return await _busy(session, tax)
    async with _LOCAL_LOCK:
        engine = session.bind
        if session.get_bind().dialect.name != "postgresql" or not isinstance(engine, AsyncEngine):
            return await _run(session, cfg, tax, now, byte_budget)
        # A session-level advisory lock on a connection of its own: the pass commits once per
        # hour, so the session's own connection may change between transactions.
        async with engine.connect() as lock_conn:
            got = await lock_conn.scalar(
                text("SELECT pg_try_advisory_lock(:k)"), {"k": _ADVISORY_KEY}
            )
            await lock_conn.commit()
            if not got:
                return await _busy(session, tax)
            try:
                return await _run(session, cfg, tax, now, byte_budget)
            finally:
                await lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": _ADVISORY_KEY})
                await lock_conn.commit()


# ---- read-only: status and the open hour, for the GETs ----------------------------------------


async def status(
    session: AsyncSession, cfg: TrafficConfig, now: datetime
) -> tuple[State, Reason | None, TrafficCursor | None]:
    cursor = await load_cursor(session)
    try:
        files, pending = list_log_files(cfg.log_dir)
    except LogUnavailable as exc:
        return (
            "unavailable",
            ("log_missing" if exc.reason == "log_missing" else "log_unreadable"),
            cursor,
        )
    if cursor is None or cursor.first_line_at is None:
        return ("current" if not files else "catching_up"), "no_data_yet", cursor
    fin = _aware(cursor.finalized_through)
    behind = fin is None or fin < finalized_boundary(now)
    return ("catching_up" if behind or pending else "current"), None, cursor


async def read_open_hours(
    session: AsyncSession, cfg: TrafficConfig, now: datetime, tax: CompiledTaxonomy = TAXONOMY
) -> tuple[OpenHour, ...]:
    """Today's open hour(s), from the cursor to EOF, in memory: a READ, so the GET stays safe.
    Called only when the state is `current` (Orly A.2-1). Nothing is written."""
    cursor = await load_cursor(session)
    if cursor is None or cursor.file_head_sha256 is None:
        return ()
    try:
        files, _ = list_log_files(cfg.log_dir)
    except LogUnavailable:
        return ()
    idx = find(files, cursor.file_head_sha256)
    if idx is None:
        return ()
    start = Position(idx, cursor.offset)
    scan = _Scan(files, start, start, DEFAULT_BYTE_BUDGET, None)
    known = await published_paths(session)
    out: list[OpenHour] = []
    for group in scan.groups():
        agg = aggregate_hour(
            group.hour, group.lines, tax, ops_nets=cfg.ops_nets, hosts=cfg.hosts, known_paths=known
        )
        out.append(OpenHour(hour=agg.hour, counts=dict(Counter(agg.class_counts))))
    return tuple(out)


async def restate_range(
    session: AsyncSession,
    cfg: TrafficConfig,
    tax: CompiledTaxonomy,
    start: datetime,
    end: datetime,
    covered_from: datetime | None = None,
) -> Counter[str] | None:
    """Class counts for [start, end) re-read from the raw log under `tax`, or None when the log
    no longer holds everything the original statement counted (aged out: "not recomputable").
    `covered_from` is where that statement's own record began. Read-only."""
    try:
        files, _ = list_log_files(cfg.log_dir)
    except LogUnavailable:
        return None
    if not files:
        return None
    known = await published_paths(session)
    scan = _Scan(files, Position(0, 0), Position(0, 0), None, None)
    counts: Counter[str] = Counter()
    first: datetime | None = None
    for group in scan.groups():
        first = first or group.hour
        if group.hour >= end:
            break
        if group.hour < start:
            continue
        agg = aggregate_hour(
            group.hour, group.lines, tax, ops_nets=cfg.ops_nets, hosts=cfg.hosts, known_paths=known
        )
        counts.update(agg.class_counts)
    must_start = max(start, floor_hour(covered_from)) if covered_from else start
    if first is None or first > must_start:
        return None
    return counts


# ---- the daily catch-up ------------------------------------------------------------------------


async def _catch_up() -> int:
    from core.db import async_session_factory

    async with async_session_factory() as session:
        report = await ingest(
            session, cfg=traffic_config(), now=datetime.now(UTC), byte_budget=None
        )
    # Counts and state only: never a path, an address or a line.
    print(
        f"traffic ingest: state={report.state} reason={report.reason} "
        f"finalized_through={report.finalized_through} hours={report.hours_committed} "
        f"rejected={report.lines_rejected} oversize={report.lines_oversize} "
        f"gap={report.gap_detected} closed={','.join(report.months_closed) or '-'}"
    )
    return 0 if report.state != "unavailable" else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Traffic Ledger ingest (BACKLOG-0265).")
    parser.add_argument(
        "--catch-up", action="store_true", help="unbounded pass; no-op when current"
    )
    args = parser.parse_args(argv)
    if not args.catch_up:
        parser.error("only --catch-up is supported")
    os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    return asyncio.run(_catch_up())


if __name__ == "__main__":
    raise SystemExit(main())
