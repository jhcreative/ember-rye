"""BACKLOG-0265 S2 — cardinality and hostile input (Orly M-3, O-5, O-14; Jen §S2 limits)."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from core.traffic.classify import TAXONOMY
from core.traffic.close import close_due_months
from core.traffic.hours import PATH_KEY_CAP, REFERRER_CAP
from core.traffic.ingest import ingest
from core.traffic.parse import bounded_key, canonical_path, referrer_key
from models.traffic import TrafficBrokenReferrer, TrafficCursor, TrafficHourly
from tests._traffic import at, config, line, write_live

LATER = at("2026-10-09T00:00:00")


async def _rows(
    session: AsyncSession, col: InstrumentedAttribute[str] = TrafficHourly.path_key
) -> list[str]:
    return list((await session.execute(select(col).distinct())).scalars())


async def test_path_key_cardinality_is_capped(db_session: AsyncSession, tmp_path: Path) -> None:
    """100k distinct 404s and 100k distinct /<rand>/ 301s in one hour, from many browsers →
    ≤ PATH_KEY_CAP free-text keys that hour, the rest in `(other)`, every request counted."""
    t0 = at("2026-10-05T10:00:00")
    lines = []
    for i in range(100_000):
        t = t0 + timedelta(microseconds=i * 30_000)
        ip = f"198.51.{(i // 250) % 256}.{i % 250}"
        lines.append(line(t, f"/missing/{i}", status=404, ip=ip))
        lines.append(line(t, f"/r{i}/", status=301, ip=ip))
    write_live(tmp_path, *lines)
    await ingest(db_session, cfg=config(tmp_path), now=LATER, byte_budget=None)
    keys = await _rows(db_session)
    free = [k for k in keys if k != "(other)" and not k.startswith(("scanner:", "asset:"))]
    assert len(free) <= PATH_KEY_CAP
    assert "(other)" in keys
    rows = (await db_session.execute(select(func.count()).select_from(TrafficHourly))).scalar_one()
    assert rows <= PATH_KEY_CAP + 4
    total = (await db_session.execute(select(func.sum(TrafficHourly.count)))).scalar_one()
    assert total == 200_000


async def test_scanners_collapse_to_pattern_ids(db_session: AsyncSession, tmp_path: Path) -> None:
    t0 = at("2026-10-05T10:00:00")
    probes = [
        line(t0 + timedelta(seconds=i), f"/x{i}/.env.{i}", status=404, ip="203.0.113.9")
        for i in range(300)
    ]
    burst = [
        line(t0 + timedelta(seconds=i), f"/nope-{i}", status=404, ip="203.0.113.10")
        for i in range(300)
    ]
    write_live(tmp_path, *probes, *burst)
    await ingest(db_session, cfg=config(tmp_path), now=LATER)
    assert sorted(await _rows(db_session)) == ["scanner:behavioral", "scanner:dotenv"]


async def test_path_key_is_query_free_and_truncated(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    long = "/" + "é" * 400
    write_live(
        tmp_path,
        line("2026-10-05T01:00:00", "/a?token=x&b=x"),
        line("2026-10-05T01:00:01", long),
        line("2026-10-05T01:00:02", "/ctl\x01//double"),
    )
    await ingest(db_session, cfg=config(tmp_path), now=LATER)
    keys = await _rows(db_session)
    assert keys, "rows must exist"
    for k in keys:
        assert "?" not in k and len(k.encode()) <= 256 and "\x01" not in k and "//" not in k
    assert canonical_path(long) != canonical_path(long + "x"), "two long paths stay two keys"
    assert bounded_key("a" * 300).endswith(bounded_key("a" * 300)[-8:])


async def test_unknown_host_collapses_to_other(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(
        tmp_path,
        line("2026-10-05T01:00:00", host="evil.example"),
        line("2026-10-05T01:00:01", host="SITE.EXAMPLE:443"),
    )
    await ingest(db_session, cfg=config(tmp_path), now=LATER)
    assert sorted(await _rows(db_session, TrafficHourly.host)) == ["(other)", "site.example"]


def test_cross_origin_referrer_is_stored_as_origin_only() -> None:
    hosts = frozenset({"site.example"})
    assert (
        referrer_key("https://mail.example.com/inbox/42?id=x", "/p", hosts)
        == "https://mail.example.com"
    )
    assert referrer_key("https://site.example/blog/post?x=x", "/p", hosts) == "/blog/post"
    assert referrer_key("https://site.example/p", "/p", hosts) == "", "self is not a referrer"
    assert referrer_key("https://198.51.100.7:8080/x", "/p", hosts) == "(address)", "never an IP"
    assert referrer_key("javascript:alert(1)", "/p", hosts) == ""
    assert referrer_key(None, "/p", hosts) == ""


async def test_broken_referrers_are_capped(db_session: AsyncSession, tmp_path: Path) -> None:
    t0 = at("2026-10-05T10:00:00")
    lines = [
        line(
            t0 + timedelta(seconds=i),
            "/gone",
            status=404,
            ip=f"198.51.100.{i % 200}",
            referer=f"https://ref{i}.example/",
        )
        for i in range(60)
    ]
    write_live(tmp_path, *lines)
    await ingest(db_session, cfg=config(tmp_path), now=LATER)
    refs = await _rows(db_session, TrafficBrokenReferrer.referrer_key)
    assert len([r for r in refs if r != "(other)"]) == REFERRER_CAP and "(other)" in refs
    total = (await db_session.execute(select(func.sum(TrafficBrokenReferrer.count)))).scalar_one()
    assert total == 60


async def test_traffic_hourly_retention_is_bounded(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    write_live(tmp_path, line("2026-06-01T01:00:00"), line("2026-10-02T01:00:00"))
    now = at("2026-10-05T00:00:00")
    await ingest(db_session, cfg=config(tmp_path), now=now)
    cur = await db_session.get(TrafficCursor, 1)
    assert cur is not None
    await close_due_months(db_session, now=now, tax=TAXONOMY)
    hours = list((await db_session.execute(select(TrafficHourly.hour))).scalars())
    assert hours and all(
        h.replace(tzinfo=None) >= (now - timedelta(days=90)).replace(tzinfo=None) for h in hours
    )
