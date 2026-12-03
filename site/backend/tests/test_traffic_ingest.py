"""BACKLOG-0265 S2 — ingest mechanics: cursor, rolls, closed hours, uniques, bounds (Jen §S2).

Every test asserts a count against a pinned expectation or an equality between two runs, never
"the call succeeded". Temp directories and an injected clock throughout; synthetic data only.
"""

from __future__ import annotations

import asyncio
import json
import os
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic import ingest as ingest_mod
from core.traffic.classify import TAXONOMY, behavioral_scanners
from core.traffic.ingest import IngestReport, floor_hour, ingest
from core.traffic.parse import client_key, parse_line
from models.traffic import TrafficBrokenReferrer, TrafficCursor, TrafficDaily, TrafficHourly
from tests._traffic import CHROME, FIXTURES, OMIT, Seeded, at, config, line, roll, write_live

LATER = at("2026-10-09T00:00:00")


async def _ingest(session: AsyncSession, log_dir: Path, now: datetime, **kw: Any) -> IngestReport:
    return await ingest(session, cfg=config(log_dir), now=now, **kw)


async def hourly(session: AsyncSession) -> list[tuple[Any, ...]]:
    rows = await session.execute(
        select(
            TrafficHourly.hour,
            TrafficHourly.class_id,
            TrafficHourly.family,
            TrafficHourly.path_key,
            TrafficHourly.host,
            TrafficHourly.status,
            TrafficHourly.count,
            TrafficHourly.bytes_out,
        )
    )
    return sorted(tuple(r) for r in rows.all())


async def total(session: AsyncSession) -> int:
    return int(
        (
            await session.execute(select(func.coalesce(func.sum(TrafficHourly.count), 0)))
        ).scalar_one()
    )


async def daily(session: AsyncSession) -> dict[Any, tuple[int, bool, bool, bool]]:
    rows = (await session.execute(select(TrafficDaily))).scalars()
    return {r.day: (r.people_uniques, r.uniques_floor, r.complete, r.gap) for r in rows}


async def wipe(session: AsyncSession) -> None:
    for model in (TrafficHourly, TrafficBrokenReferrer, TrafficDaily, TrafficCursor):
        await session.execute(delete(model))
    await session.commit()


def day_of_traffic(n: int = 300, seed: int = 7, day: str = "2026-10-05") -> list[bytes]:
    """A synthetic day: people, bots, a scanner burst, 404s, spread over 24 hours, in ts order."""
    rng = Seeded(seed)
    start = at(f"{day}T00:00:00")
    out = []
    for i in range(n):
        t = start + timedelta(seconds=int(i * 86400 / n) + rng.randrange(0, 60))
        kind = rng.random()
        if kind < 0.5:
            out.append(
                (
                    t,
                    line(
                        t,
                        rng.choice(["/", "/about", "/shop", "/assets/app.js"]),
                        ip=f"198.51.100.{rng.randrange(1, 60)}",
                    ),
                )
            )
        elif kind < 0.7:
            out.append(
                (t, line(t, "/", ua="Mozilla/5.0 (compatible; Googlebot/2.1)", ip="203.0.113.5"))
            )
        elif kind < 0.85:
            out.append((t, line(t, f"/missing-{rng.randrange(40)}", status=404, ip="203.0.113.66")))
        else:
            out.append(
                (
                    t,
                    line(
                        t,
                        "/gone",
                        status=404,
                        ip=f"198.51.100.{rng.randrange(60, 90)}",
                        referer="https://site.example/about",
                    ),
                )
            )
    out.sort(key=lambda p: p[0])
    return [b for _, b in out]


async def test_every_class_sums_to_the_raw_count(db_session: AsyncSession, tmp_path: Path) -> None:
    lines = day_of_traffic(500)
    write_live(tmp_path, *lines)
    report = await _ingest(db_session, tmp_path, LATER)
    assert report.state == "current"
    assert await total(db_session) == 500
    cur = await db_session.get(TrafficCursor, 1)
    assert cur is not None and cur.lines_total == 500 and cur.lines_rejected == 0


async def test_ingest_twice_is_idempotent(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path, *day_of_traffic(200))
    await _ingest(db_session, tmp_path, LATER)
    first = await hourly(db_session), await daily(db_session)
    assert first[0], "the walk must have written something"
    again = await _ingest(db_session, tmp_path, LATER)
    assert (await hourly(db_session), await daily(db_session)) == first
    assert again.bytes_read == 0 and again.hours_committed == 0


async def test_catch_up_is_a_noop_when_current(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path, *day_of_traffic(50))
    await _ingest(db_session, tmp_path, LATER)
    cur = await db_session.get(TrafficCursor, 1)
    assert cur is not None
    stamp = cur.updated_at
    await _ingest(db_session, tmp_path, LATER, byte_budget=None)
    await db_session.refresh(cur)
    assert cur.updated_at == stamp, "a current cursor must cause no write at all"


async def test_cursor_survives_a_log_roll(db_session: AsyncSession, tmp_path: Path) -> None:
    """I-2: N lines read, 3 appended, roll (rename → gzip to a new inode → remove), M new.
    Exactly N + 3 + M, the 3 read from INSIDE the .gz by decompressed offset, none twice."""
    first = [line(f"2026-10-05T0{h}:10:00", "/", ip="198.51.100.1") for h in range(0, 6)]
    write_live(tmp_path, *first)
    await _ingest(db_session, tmp_path, at("2026-10-05T05:30:00"))
    assert await total(db_session) == 5, "hour 05 is open, so 5 of 6 are finalized"
    write_live(tmp_path, *[line("2026-10-05T06:20:00", f"/p{i}") for i in range(3)])
    gz = roll(tmp_path, "2026-10-05T06-30-00.000")
    assert not (tmp_path / "access-2026-10-05T06-30-00.000.log").exists() and gz.exists()
    later = [line(f"2026-10-05T{h:02d}:05:00", "/after") for h in range(7, 10)]
    write_live(tmp_path, *later)
    report = await _ingest(db_session, tmp_path, LATER)
    assert report.state == "current"
    assert await total(db_session) == 6 + 3 + 3


async def test_mid_gzip_roll_is_catching_up_not_zero(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    write_live(tmp_path, *[line(f"2026-10-05T0{h}:10:00") for h in range(3)])
    await _ingest(db_session, tmp_path, at("2026-10-05T02:30:00"))
    os.rename(tmp_path / "access.log", tmp_path / "access-2026-10-05T02-40-00.000.log")
    (tmp_path / "access.log").touch()
    report = await _ingest(db_session, tmp_path, LATER)
    assert report.state == "catching_up" and not report.gap_detected
    assert await total(db_session) == 2


async def test_partial_last_line_is_not_consumed(db_session: AsyncSession, tmp_path: Path) -> None:
    whole = line("2026-10-05T01:00:00", "/a")
    partial = line("2026-10-05T01:10:00", "/b")
    write_live(tmp_path, whole, partial[:40])
    await _ingest(db_session, tmp_path, LATER)
    assert await total(db_session) == 1
    write_live(tmp_path, partial[40:], line("2026-10-05T03:00:00", "/c"))
    await _ingest(db_session, tmp_path, LATER)
    assert await total(db_session) == 3


async def test_overlong_or_malformed_line_is_skipped_and_counted(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    big = line("2026-10-05T01:05:00", "/x", ua="a" * (65 * 1024))
    write_live(
        tmp_path,
        line("2026-10-05T01:00:00"),
        big,
        b"not json at all\n",
        line("2026-10-05T01:20:00"),
    )
    report = await _ingest(db_session, tmp_path, LATER)
    assert (report.lines_rejected, report.lines_oversize) == (1, 1)
    cur = await db_session.get(TrafficCursor, 1)
    assert cur is not None and cur.lines_total == 4
    assert await total(db_session) == cur.lines_total - cur.lines_rejected - cur.lines_oversize


async def test_forged_newline_in_ua_is_one_record(db_session: AsyncSession, tmp_path: Path) -> None:
    """I-1: Caddy's JSON encoder escapes attacker bytes, so a newline in a UA is one record."""
    forged = 'x\n{"level":"info","ts":1,"request":{}}'
    write_live(tmp_path, line("2026-10-05T01:00:00", ua=forged))
    assert (tmp_path / "access.log").read_bytes().count(b"\n") == 1
    await _ingest(db_session, tmp_path, LATER)
    assert await total(db_session) == 1


async def test_ingest_reads_only_regular_access_files(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    logs = tmp_path / "logs"
    write_live(logs, line("2026-10-05T01:00:00"))
    elsewhere = tmp_path / "secret.log"
    elsewhere.write_bytes(line("2026-10-05T01:00:00") * 50)
    os.symlink(elsewhere, logs / "access-2026-01-01T00-00-00.000.log.gz")
    (logs / "other.log").write_bytes(line("2026-10-05T01:00:00") * 20)
    await _ingest(db_session, logs, LATER)
    assert await total(db_session) == 1


async def test_log_missing_and_unreadable_are_states_not_zero(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    missing = await _ingest(db_session, tmp_path / "nope", LATER)
    assert (missing.state, missing.reason) == ("unavailable", "log_missing")
    locked = tmp_path / "locked"
    write_live(locked, line("2026-10-05T01:00:00"))
    os.chmod(locked, 0o000)
    try:
        # Not run as root: root reads through any mode, and this assertion would say so loudly.
        unreadable = await _ingest(db_session, locked, LATER)
        assert (unreadable.state, unreadable.reason) == ("unavailable", "log_unreadable")
    finally:
        os.chmod(locked, 0o700)


async def test_open_hour_is_never_persisted(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(
        tmp_path,
        line("2026-10-05T09:10:00"),
        line("2026-10-05T10:02:00", "/a"),
        line("2026-10-05T10:40:00", "/b"),
    )
    report = await _ingest(db_session, tmp_path, at("2026-10-05T10:45:00"))
    hours = {r[0] for r in await hourly(db_session)}
    assert all(h.replace(tzinfo=None) < datetime(2026, 10, 5, 10) for h in hours), hours
    assert report.open_hour is not None
    assert floor_hour(report.open_hour.hour) == at("2026-10-05T10:00:00")
    assert sum(report.open_hour.counts.values()) == 2


async def test_grace_keeps_an_hour_open_five_minutes(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    write_live(tmp_path, line("2026-10-05T09:59:00"))
    await _ingest(db_session, tmp_path, at("2026-10-05T10:04:59"))
    assert await total(db_session) == 0
    await _ingest(db_session, tmp_path, at("2026-10-05T10:05:00"))
    assert await total(db_session) == 1


def _synthetic() -> list[bytes]:
    return (FIXTURES / "synthetic-behavioral.jsonl").read_bytes().splitlines(keepends=True)


def test_behavioral_rule_matches_synthetic_expectations() -> None:
    expect = json.loads((FIXTURES / "synthetic-behavioral.expect.json").read_text())
    lines = [parse_line(raw) for raw in _synthetic()]
    assert all(lines) and len(lines) == 55
    by_hour: dict[datetime, list[Any]] = defaultdict(list)
    for ln in lines:
        assert ln is not None
        by_hour[floor_hour(ln.ts)].append(ln)
    flagged: set[str] = set()
    for hour_lines in by_hour.values():
        flagged |= behavioral_scanners(hour_lines, threshold=TAXONOMY.threshold)
    walked = 0
    for group, spec in expect.items():
        keys = {client_key(ip) for ip in spec["clients"]}
        assert bool(keys & flagged) is spec["flagged_scanner"], group
        walked += 1
    assert walked == 7


def test_behavioral_key_is_ipv6_slash_64() -> None:
    assert (
        client_key("2001:db8:0:a::1") == client_key("2001:db8:0:a:ffff::9") == "2001:db8:0:a::/64"
    )
    assert client_key("2001:db8:0:b0::1") != client_key("2001:db8:0:b1::1")
    assert client_key("198.51.100.7") == "198.51.100.7"


async def test_behavioral_rule_is_invariant_to_ingest_split(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """O-7: one pass vs 20 random cursor splits → identical traffic_hourly and referrers."""
    lines = day_of_traffic(400, seed=11) + _synthetic()
    lines.sort(key=lambda raw: json.loads(raw)["ts"])
    one = tmp_path / "one"
    write_live(one, *lines)
    await _ingest(db_session, one, LATER)
    reference = await hourly(db_session), await daily(db_session)
    assert any(r[3] == "scanner:behavioral" for r in reference[0]), "the scanner burst must be seen"
    await wipe(db_session)

    split = tmp_path / "split"
    rng = Seeded(20)
    cuts = sorted(rng.sample(range(1, len(lines)), 20)) + [len(lines)]
    done = 0
    for cut in cuts:
        write_live(split, *lines[done:cut])
        done = cut
        ts = datetime.fromtimestamp(json.loads(lines[cut - 1])["ts"]).astimezone()
        await _ingest(db_session, split, ts if cut < len(lines) else LATER)
    assert (await hourly(db_session), await daily(db_session)) == reference


async def test_uniques_are_recomputed_identically_across_restart(
    db_session: AsyncSession, tmp_path: Path, _session_factory: Any
) -> None:
    lines = day_of_traffic(300, seed=3)
    write_live(tmp_path / "a", *lines)
    await _ingest(db_session, tmp_path / "a", LATER)
    one_pass = await daily(db_session)
    await wipe(db_session)
    half = len(lines) // 2
    write_live(tmp_path / "b", *lines[:half])
    mid = datetime.fromtimestamp(json.loads(lines[half - 1])["ts"]).astimezone()
    await _ingest(db_session, tmp_path / "b", mid)
    async with _session_factory() as fresh:  # a fresh process: nothing carried but the cursor
        write_live(tmp_path / "b", *lines[half:])
        await _ingest(fresh, tmp_path / "b", LATER)
        assert await daily(fresh) == one_pass
    d = one_pass[at("2026-10-05T00:00:00").date()]
    assert d[0] > 0 and d[2] is True


async def test_uniques_counted_for_people_classes_only(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    flood = [
        line("2026-10-05T01:00:00", "/", ua=f"curl/{i}", ip=f"203.0.113.{i}") for i in range(50)
    ]
    people = [line("2026-10-05T02:00:00", "/", ip=f"198.51.100.{i}") for i in range(4)]
    write_live(tmp_path, *flood, *people)
    await _ingest(db_session, tmp_path, LATER)
    assert (await daily(db_session))[at("2026-10-05T00:00:00").date()][0] == 4


async def test_uniques_set_is_capped_and_reported_as_floor(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ingest_mod, "UNIQUES_CAP", 5)
    write_live(
        tmp_path, *[line("2026-10-05T02:00:00", "/", ip=f"198.51.100.{i}") for i in range(9)]
    )
    await _ingest(db_session, tmp_path, LATER)
    assert (await daily(db_session))[at("2026-10-05T00:00:00").date()][:2] == (5, True)


async def test_late_ingest_of_a_closed_day_counts_correctly(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """O-1 / Q3: a day first ingested long after it ended gets the same uniques."""
    lines = day_of_traffic(200, seed=5)
    write_live(tmp_path / "same", *lines)
    for h in (*range(1, 25, 3), 25):  # ingested through the day, and once after it ended
        await _ingest(db_session, tmp_path / "same", at("2026-10-05T00:00:00") + timedelta(hours=h))
    same_day = await daily(db_session)
    await wipe(db_session)
    write_live(tmp_path / "late", *lines)
    await _ingest(db_session, tmp_path / "late", at("2026-12-20T00:00:00"), byte_budget=None)
    late = await daily(db_session)
    day = at("2026-10-05T00:00:00").date()
    assert late[day] == same_day[day] and late[day][2] is True


async def test_day_unread_past_retention_is_a_gap_not_zero(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    write_live(tmp_path, *[line(f"2026-10-05T{h:02d}:00:00") for h in range(3)])
    await _ingest(db_session, tmp_path, at("2026-10-05T02:30:00"))
    # The file holding the cursor ages out unread; newer lines are on disk.
    (tmp_path / "access.log").unlink()
    write_live(tmp_path, line("2026-10-09T10:00:00"))
    report = await _ingest(db_session, tmp_path, LATER + timedelta(days=1))
    assert report.gap_detected
    days = await daily(db_session)
    for d in ("2026-10-06", "2026-10-07", "2026-10-08"):
        assert days[at(f"{d}T00:00:00").date()][3] is True, d


async def test_ingest_respects_its_byte_budget_and_says_so(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    lines = day_of_traffic(400, seed=9)
    write_live(tmp_path / "one", *lines)
    await _ingest(db_session, tmp_path / "one", LATER)
    reference = await hourly(db_session)
    await wipe(db_session)
    write_live(tmp_path / "b", *lines)
    runs, report = 0, None
    while True:
        runs += 1
        report = await _ingest(db_session, tmp_path / "b", LATER, byte_budget=4096)
        if report.state == "current":
            break
        assert report.state == "catching_up" and report.finalized_through is not None
        assert not report.open_hours
        assert runs < 200
    assert runs > 3, "the budget must actually have bitten"
    assert await hourly(db_session) == reference


async def test_ingest_is_single_flight(
    db_session: AsyncSession, tmp_path: Path, _session_factory: Any
) -> None:
    """O-6 / A.1: concurrent callers do not queue; exactly one parses."""
    write_live(tmp_path, *day_of_traffic(300))
    sessions = [_session_factory() for _ in range(10)]
    try:
        reports = await asyncio.gather(*(_ingest(s, tmp_path, LATER) for s in sessions))
    finally:
        for s in sessions:
            await s.close()
    parsed = [r for r in reports if r.hours_committed or r.bytes_read]
    assert len(parsed) == 1
    assert all(r.state == "catching_up" for r in reports if r not in parsed)
    assert await total(db_session) == 300


async def test_concurrent_ingest_returns_without_waiting(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    write_live(tmp_path, line("2026-10-05T01:00:00"))
    async with ingest_mod._LOCAL_LOCK:
        report = await asyncio.wait_for(_ingest(db_session, tmp_path, LATER), timeout=1.0)
    assert report.state == "catching_up" and report.hours_committed == 0


async def test_absent_ua_is_counted_like_empty(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(
        tmp_path,
        line("2026-10-05T01:00:00", ua=OMIT, referer=OMIT),
        line("2026-10-05T01:01:00", ua="", referer=""),
    )
    await _ingest(db_session, tmp_path, LATER)
    rows = await hourly(db_session)
    assert [(r[1], r[6]) for r in rows] == [("other_automation", 2)]


async def test_first_run_on_a_chrome_only_log(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path, line("2026-10-05T01:00:00", ua=CHROME))
    report = await _ingest(db_session, tmp_path, LATER)
    assert report.state == "current" and await total(db_session) == 1
