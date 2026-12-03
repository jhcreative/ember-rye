"""BACKLOG-0265 S5 — monthly close, statements, CSV (Jen §S5; Orly S5 checklist).

Injected clock throughout (no freezegun, none added). Boundaries are UTC (Angela's ruling 1).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.filenames import safe_filename_slug
from core.traffic.classify import TAXONOMY, TAXONOMY_PATH, compile_taxonomy, validate_taxonomy
from core.traffic.close import close_due_months
from core.traffic.csv_render import render_csv
from core.traffic.ingest import ingest, traffic_config, traffic_now
from main import app
from models.audit_log import AuditLog
from models.site_settings import SiteSettings
from models.traffic import TrafficStatement
from tests._routes import api_routes
from tests._traffic import at, config, line, write_live
from tests.conftest import make_role_client
from tests.test_traffic_ingest import day_of_traffic


async def _statements(session: AsyncSession) -> list[TrafficStatement]:
    return list(
        (await session.execute(select(TrafficStatement).order_by(TrafficStatement.month))).scalars()
    )


async def _october(session: AsyncSession, log_dir: Path) -> None:
    write_live(
        log_dir,
        *day_of_traffic(200, day="2026-10-01"),
        *day_of_traffic(200, day="2026-10-31"),
        line("2026-11-01T00:01:00", "/about"),
    )


async def test_close_fires_on_first_ingest_on_or_after_the_first(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await _october(db_session, tmp_path)
    r = await ingest(db_session, cfg=config(tmp_path), now=at("2026-10-31T23:59:00"))
    assert r.months_closed == [] and await _statements(db_session) == []
    plus_one = datetime(2026, 11, 1, 0, 30, tzinfo=timezone(timedelta(hours=1)))  # = 10-31 23:30Z
    r = await ingest(db_session, cfg=config(tmp_path), now=plus_one)
    assert r.months_closed == []
    r = await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-01T00:05:00"))
    assert r.months_closed == ["2026-10"]
    (stmt,) = await _statements(db_session)
    assert stmt.taxonomy_version == TAXONOMY.version and stmt.closed_at is not None
    body = stmt.body_json
    assert body["total_requests"] == 400 == sum(t["this_month"] for t in body["totals"])
    assert body["coverage"]["complete"] is True and body["timezone"] == "UTC"


async def test_close_is_idempotent(db_session: AsyncSession, tmp_path: Path) -> None:
    await _october(db_session, tmp_path)
    await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-01T01:00:00"))
    (stmt,) = await _statements(db_session)
    digest = hashlib.sha256(json.dumps(stmt.body_json, sort_keys=True).encode()).hexdigest()
    again = await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-02T01:00:00"))
    assert again.months_closed == []
    (same,) = await _statements(db_session)
    assert hashlib.sha256(json.dumps(same.body_json, sort_keys=True).encode()).hexdigest() == digest


async def test_gap_months_close_in_order(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path, line("2026-10-10T01:00:00"), line("2026-11-10T01:00:00"))
    r = await ingest(db_session, cfg=config(tmp_path), now=at("2026-12-03T00:00:00"))
    assert r.months_closed == ["2026-10", "2026-11"]
    oct_, nov = await _statements(db_session)
    assert nov.body_json["totals"][0]["last_month"] is not None, "November compares with October"
    assert nov.body_json["top_pages"][0]["previous_count"] == 1
    assert oct_.body_json["top_pages"][0]["previous_count"] is None, "September was not covered"
    assert oct_.body_json["coverage"]["complete"] is False, "the record began on 10-10: stated"
    assert oct_.body_json["methodology"][0].startswith("Coverage is incomplete")


async def test_statement_close_is_audited(db_session: AsyncSession, tmp_path: Path) -> None:
    await _october(db_session, tmp_path)
    await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-01T01:00:00"))
    rows = list(
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "analytics.statement_closed")
            )
        ).scalars()
    )
    assert len(rows) == 1 and rows[0].actor == "system"
    assert set(rows[0].detail or {}) <= {"month", "taxonomy_version", "requests"}


async def test_closed_statement_is_immutable(db_session: AsyncSession, tmp_path: Path) -> None:
    """A taxonomy bump restates October FORWARD, as November's adjustments; October is untouched."""
    gpt = "Mozilla/5.0 (compatible; GPTBot/1.4)"
    write_live(
        tmp_path,
        *[line(f"2026-10-10T0{h}:00:00", "/", ua=gpt) for h in range(5)],
        line("2026-11-10T01:00:00"),
    )
    await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-01T01:00:00"))
    (october,) = await _statements(db_session)
    before = (october.csv_sha256, json.dumps(october.body_json, sort_keys=True))
    raw = json.loads(TAXONOMY_PATH.read_text())
    raw["version"] = "2026.12.01-test"
    for rule in raw["rules"]:  # GPTBot moves from training to "other automation"
        if rule["id"] == "ai_training.families":
            rule["match"]["ua_families"].remove("openai.gptbot")
        if rule["id"] == "automation.families":
            rule["match"]["ua_families"].append("openai.gptbot")
    bumped = compile_taxonomy(validate_taxonomy(raw))
    await ingest(db_session, cfg=config(tmp_path), now=at("2026-12-01T01:00:00"), tax=bumped)
    october2, november = await _statements(db_session)
    assert (october2.csv_sha256, json.dumps(october2.body_json, sort_keys=True)) == before
    adj = {a["class_id"]: a["delta"] for a in november.body_json["adjustments"]}
    assert adj == {"ai_training": -5, "other_automation": 5}
    assert all(a["reason"].startswith("2026-10 re-read") for a in november.body_json["adjustments"])
    # last_month is October AS CLOSED; the page applies the adjustment itself (S5).
    training = next(t for t in november.body_json["totals"] if t["class_id"] == "ai_training")
    assert training["last_month"] == 5
    assert any("restated" in m for m in november.body_json["methodology"])


def test_no_write_route_exists_for_statements() -> None:
    routes = [r for r in api_routes(app.routes) if r.path.startswith("/api/analytics/statements")]
    assert len(routes) == 3
    assert {m for r in routes for m in (r.methods or set())} == {"GET"}


async def test_statement_body_is_bounded(db_session: AsyncSession, tmp_path: Path) -> None:
    lines = [
        line("2026-10-05T01:00:00", f"/p{i}" + "x" * 300, status=404, ip=f"198.51.100.{i % 250}")
        for i in range(60)
    ]
    lines += [line("2026-10-05T02:00:00", f"/page{i}") for i in range(60)]
    write_live(tmp_path, *lines)
    await ingest(db_session, cfg=config(tmp_path), now=at("2026-11-01T01:00:00"))
    (stmt,) = await _statements(db_session)
    body = stmt.body_json
    walked = 0
    for key in (
        "top_pages",
        "top_answer_fetched",
        "crawl_gaps",
        "broken",
        "adjustments",
        "methodology",
    ):
        assert len(body[key]) <= 25, key
        walked += 1
    assert len(body["broken"]) == 25 and len(body["top_pages"]) == 25

    def strings(v: Any) -> Iterator[str]:
        if isinstance(v, str):
            yield v
        elif isinstance(v, dict):
            for x in v.values():
                yield from strings(x)
        elif isinstance(v, list):
            for x in v:
                yield from strings(x)

    assert all(len(s) <= 256 for s in strings(body)) and walked == 6


def test_statement_csv_escapes_formula_cells() -> None:
    body: dict[str, Any] = {
        "coverage": {"first_line": None, "last_line": None, "gap_hours": 0, "complete": True},
        "timezone": "UTC",
        "total_requests": 1,
        "totals": [
            {
                "class_id": "broken",
                "label": "Broken",
                "this_month": 1,
                "last_month": 3,
                "change_pct": -66.7,
            }
        ],
        "uniques": {"people_visitor_days": 0, "floor": False, "gap_days": 0},
        "beacon_pageviews": 0,
        "top_pages": [],
        "top_answer_fetched": [],
        "crawl_gaps": [],
        "adjustments": [],
        "methodology": [],
        "broken": [
            {"path": p, "count": 1, "top_referrer": None}
            for p in ['=HYPERLINK("x")', "+1", "-1+1", "@SUM(1)", "\tx", "\rx", "/safe"]
        ],
    }
    text, _ = render_csv(body)
    rows = list(csv.reader(io.StringIO(text, newline="")))
    paths = [r[3] for r in rows if r[0] == "broken_404"]
    assert len(paths) == 7
    for p in paths:
        assert p == "/safe" or p.startswith("'"), p
    cls = next(r for r in rows if r[0] == "class")
    assert cls[6] == "-66.7", "a negative change is an unquoted number"
    assert '"-66.7"' not in text and "'-66.7" not in text
    assert text.endswith("\r\n") and not text.startswith("﻿")


@pytest.fixture
def api(tmp_path: Path, _override_get_session_dep: None) -> Iterator[Path]:
    d = tmp_path / "log"
    app.dependency_overrides[traffic_config] = lambda: config(d)
    app.dependency_overrides[traffic_now] = lambda: at("2026-11-08T12:00:00")
    yield d
    app.dependency_overrides.pop(traffic_config, None)
    app.dependency_overrides.pop(traffic_now, None)


async def _closed_october(session: AsyncSession, log_dir: Path) -> httpx.AsyncClient:
    session.add(SiteSettings(id=1, site_title="日本茶 Café"))
    await session.commit()
    write_live(
        log_dir,
        line("2026-10-05T01:00:00", '/=HYPERLINK("http://evil","x")', status=404),
        line("2026-10-06T01:00:00", "/about"),
    )
    await ingest(session, cfg=config(log_dir), now=at("2026-11-01T01:00:00"))
    return await make_role_client(session, "editor", "csv-0265@example.com")


async def test_statement_csv_is_byte_identical_on_refetch(
    db_session: AsyncSession, api: Path
) -> None:
    editor = await _closed_october(db_session, api)
    a = await editor.get("/api/analytics/statements/2026-10.csv")
    b = await editor.get("/api/analytics/statements/2026-10.csv")
    assert a.status_code == 200 and a.content == b.content and len(a.content) > 200
    (stmt,) = await _statements(db_session)
    assert hashlib.sha256(a.content).hexdigest() == stmt.csv_sha256
    cells = [c for row in csv.reader(io.StringIO(a.text, newline="")) for c in row]
    assert any("HYPERLINK" in c for c in cells), "the hostile path is in the file"
    for c in cells:  # no text cell may start a formula; numbers may be negative
        if c[:1] in ("=", "+", "@", "\t", "\r") or (
            c[:1] == "-" and not re.fullmatch(r"-[\d.]+", c)
        ):
            raise AssertionError(f"formula-leading cell {c!r}")


async def test_statement_csv_headers(db_session: AsyncSession, api: Path) -> None:
    editor = await _closed_october(db_session, api)
    r = await editor.get("/api/analytics/statements/2026-10.csv")
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert r.headers["cache-control"] == "no-store"
    m = re.fullmatch(r'attachment; filename="([^"]+)"', r.headers["content-disposition"])
    assert m and re.fullmatch(r"[a-z0-9-]+-traffic-\d{4}-\d{2}\.csv", m.group(1)), r.headers
    assert m.group(1) == "caf-traffic-2026-10.csv"


def test_safe_slug_is_ascii_only() -> None:
    assert safe_filename_slug("日本茶 Café") == "caf"
    assert safe_filename_slug("日本茶") == "site"
    assert safe_filename_slug('A "quoted"\r\nTitle') == "a-quoted-title"


async def test_statement_month_param_is_validated(db_session: AsyncSession, api: Path) -> None:
    editor = await _closed_october(db_session, api)
    for bad in ("2026-13", "2026-1", "..%2f", "2026-10%00", "2026-00"):
        for suffix in ("", ".csv"):
            r = await editor.get(f"/api/analytics/statements/{bad}{suffix}")
            # 307 is Starlette's slash redirect for a decoded `../`: not a 500, nothing reflected.
            assert r.status_code in (307, 404, 422), (bad, suffix, r.status_code)
            assert bad not in r.headers.get("content-disposition", "")
    assert (await editor.get("/api/analytics/statements/2026-11")).status_code == 409
    assert (await editor.get("/api/analytics/statements/2026-11.csv")).json()["error"][
        "code"
    ] == "STATEMENT_NOT_CLOSED"
    missing = await editor.get("/api/analytics/statements/2025-01")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "STATEMENT_NOT_FOUND"
    ok = await editor.get("/api/analytics/statements/2026-10")
    assert ok.status_code == 200 and ok.json()["month"] == "2026-10" and ok.json()["daily"]


async def test_statement_csv_download_is_audited(db_session: AsyncSession, api: Path) -> None:
    editor = await _closed_october(db_session, api)
    await editor.get("/api/analytics/statements/2026-10.csv")
    await editor.get("/api/analytics/statements/2026-10")  # a view: not audited
    rows = list(
        (
            await db_session.execute(
                select(AuditLog).where(AuditLog.action == "analytics.statement_csv")
            )
        ).scalars()
    )
    assert len(rows) == 1
    assert rows[0].actor == "csv-0265@example.com" and rows[0].target_id == "2026-10"
    assert set(rows[0].detail or {}) <= {"month", "rows", "bytes"}
    views = (
        await db_session.execute(
            select(func.count())
            .select_from(AuditLog)
            .where(
                AuditLog.action.like("analytics.%"),
                AuditLog.action != "analytics.statement_csv",
                AuditLog.action != "analytics.statement_closed",
            )
        )
    ).scalar_one()
    assert views == 0


async def test_retention_runs_at_close_only(db_session: AsyncSession, tmp_path: Path) -> None:
    write_live(tmp_path, line("2026-10-05T01:00:00"))
    assert await close_due_months(db_session, now=at("2026-10-20T00:00:00"), tax=TAXONOMY) == []
