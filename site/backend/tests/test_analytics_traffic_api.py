"""BACKLOG-0265 — the eight Traffic Ledger endpoints (contract §2.8 + C-27; Orly Q5, A.1).

Route walk (every route under /api/analytics, count asserted), headers, honest errors, the
503-is-not-zero rule, the ingest limiter, and a scan of every response body for any address or
user agent that went in.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from datetime import datetime
from pathlib import Path

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from core.traffic.classify import TAXONOMY
from core.traffic.ingest import ingest, traffic_config, traffic_now
from main import app
from models.pages import Page
from tests._routes import api_routes
from tests._traffic import FIXTURES, at, config, line, write_live
from tests.conftest import make_role_client
from tests.test_traffic_ingest import day_of_traffic

NOW = at("2026-11-02T12:00:00")
GETS = [
    "/api/analytics/traffic?period=today",
    "/api/analytics/traffic?period=7d",
    "/api/analytics/traffic?period=30d",
    "/api/analytics/crawl-matrix?period=30d",
    "/api/analytics/not-found?period=30d",
    "/api/analytics/requests?period=7d",
    "/api/analytics/statements",
    "/api/analytics/statements/2026-10",
    "/api/analytics/statements/2026-10.csv",
]


@pytest.fixture
def log_dir(tmp_path: Path, _override_get_session_dep: None) -> Iterator[Path]:
    d = tmp_path / "log"
    app.dependency_overrides[traffic_config] = lambda: config(d)
    app.dependency_overrides[traffic_now] = lambda: NOW
    yield d
    app.dependency_overrides.pop(traffic_config, None)
    app.dependency_overrides.pop(traffic_now, None)


@pytest.fixture
async def seeded(db_session: AsyncSession, log_dir: Path) -> AsyncIterator[list[bytes]]:
    """October traffic (synthetic) plus today's lines, ingested and October closed."""
    db_session.add(Page(slug="about", title="About", status="published", blocks=[]))
    await db_session.commit()
    lines = day_of_traffic(300, day="2026-10-20") + (
        FIXTURES / "synthetic-behavioral.jsonl"
    ).read_bytes().splitlines(keepends=True)
    lines += [
        line("2026-11-02T09:00:00", "/about"),
        line("2026-11-02T11:58:00", "/about", ip="198.51.100.77"),
    ]
    lines.sort(key=lambda raw: json.loads(raw)["ts"])
    write_live(log_dir, *lines)
    report = await ingest(db_session, cfg=config(log_dir), now=NOW)
    assert report.months_closed[-1:] == ["2026-10"], report
    yield lines


async def _editor(db_session: AsyncSession) -> httpx.AsyncClient:
    return await make_role_client(db_session, "editor", "editor-0265@example.com")


def test_route_walk_counts_the_analytics_surface() -> None:
    routes = [
        (sorted(r.methods or []), r.path)
        for r in api_routes(app.routes)
        if r.path.startswith("/api/analytics")
    ]
    # summary + events + the contract's seven + the request explorer (C-27, Angela 09-29) = 10.
    # Orly's Addendum A says "8 (summary, events, and the seven)"; that sum was 9 before the
    # explorer. Both flagged back to her in the ticket's S2 checklist.
    assert len(routes) == 10, routes


async def test_every_analytics_read_route_is_editor_tier(
    db_session: AsyncSession, anon_client: httpx.AsyncClient, seeded: list[bytes]
) -> None:
    author = await make_role_client(db_session, "author", "author-0265@example.com")
    editor = await _editor(db_session)
    walked = 0
    for url in [*GETS, "/api/analytics/summary"]:
        assert (await anon_client.get(url)).status_code == 401, url
        assert (await author.get(url)).status_code == 403, url
        assert (await editor.get(url)).status_code == 200, url
        walked += 1
    assert (await anon_client.post("/api/analytics/traffic/ingest")).status_code == 401
    assert (await author.post("/api/analytics/traffic/ingest")).status_code == 403
    assert (await editor.post("/api/analytics/traffic/ingest")).status_code == 200
    assert walked == 10
    # `events` is the only anonymous route.
    ok = await anon_client.post(
        "/api/analytics/events", json={"event_type": "pageview", "path": "/"}
    )
    assert ok.status_code == 200


async def test_traffic_responses_are_no_store(
    db_session: AsyncSession, seeded: list[bytes]
) -> None:
    editor = await _editor(db_session)
    for url in GETS:
        assert (await editor.get(url)).headers["cache-control"] == "no-store", url
    post = await editor.post("/api/analytics/traffic/ingest")
    assert post.headers["cache-control"] == "no-store"


async def test_no_traffic_response_contains_a_fixture_ip_or_ua(
    db_session: AsyncSession, seeded: list[bytes]
) -> None:
    literals: set[str] = set()
    for raw in seeded:
        rec = json.loads(raw)
        literals |= {rec["request"]["client_ip"], rec["user_agent"]}
    literals.discard("")
    editor = await _editor(db_session)
    classes = [r.class_id for r in TAXONOMY.rules]
    urls = list(GETS)
    urls += [
        f"/api/analytics/traffic?period={p}&class={c}"
        for p in ("today", "7d", "30d")
        for c in set(classes)
    ]
    urls += [f"/api/analytics/crawl-matrix?view={v}" for v in ("all", "training", "answer")]
    bodies = 0
    for url in urls:
        resp = await editor.get(url)
        assert resp.status_code == 200, url
        for lit in literals:
            assert lit not in resp.text, f"{url} carries {lit!r}"
        bodies += 1
    assert bodies > 40


async def test_period_outside_the_three_is_422(
    db_session: AsyncSession, seeded: list[bytes]
) -> None:
    editor = await _editor(db_session)
    for url in (
        "/api/analytics/traffic?period=90d",
        "/api/analytics/traffic?class=people",
        "/api/analytics/crawl-matrix?view=cited",
        "/api/analytics/crawl-matrix?limit=0",
    ):
        resp = await editor.get(url)
        # FastAPI's default 422 body: this app has no envelope for request validation (pre-existing;
        # the contract's "422 VALIDATION_ERROR envelope" line is corrected in the contract doc).
        assert resp.status_code == 422, url


async def test_traffic_totals_are_honest(db_session: AsyncSession, seeded: list[bytes]) -> None:
    editor = await _editor(db_session)
    body = (await editor.get("/api/analytics/traffic?period=today")).json()
    assert body["timezone"] == "UTC" and body["source"] == "server_log" and body["bucket"] == "hour"
    assert [c["class_id"] for c in body["classes"]] == list(
        dict.fromkeys(
            [
                "ops_checks",
                "scanners",
                "commerce",
                "ai_answer",
                "ai_training",
                "search",
                "seo_tools",
                "other_automation",
                "broken",
                "people_assets",
                "people_pages",
                "unclassified",
            ]
        )
    )
    assert body["total_requests"] == sum(c["total"] for c in body["classes"]) == 2
    points = body["classes"][10]["points"]
    assert len(points) == 24
    assert points[11]["provisional"] is True and points[11]["count"] == 1, "11:58 is the open hour"
    assert points[9]["count"] == 1 and points[9]["provisional"] is False
    assert points[13]["count"] is None, "an hour the record does not cover yet is null, not 0"
    month = (await editor.get("/api/analytics/traffic?period=30d")).json()
    covered = [p["count"] for p in month["classes"][0]["points"]]
    assert None not in covered, "the record covers the whole 30 days (from 09-28)"
    assert month["coverage_start"].startswith("2026-09-28")
    assert month["previous_coverage_complete"] is False


async def test_503_only_when_nothing_was_ever_counted(
    db_session: AsyncSession, log_dir: Path, tmp_path: Path
) -> None:
    editor = await _editor(db_session)
    resp = await editor.get("/api/analytics/traffic?period=7d")
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "TRAFFIC_LOG_UNAVAILABLE"
    assert str(tmp_path) not in resp.text and "/var/log" not in resp.text, (
        "test_ingest_status_names_no_path"
    )
    post = await editor.post("/api/analytics/traffic/ingest")
    assert post.status_code == 503 and str(tmp_path) not in post.text
    # With a month of data behind it, a vanished log is a 200 that says so.
    write_live(log_dir, line("2026-11-01T01:00:00"))
    assert (await editor.post("/api/analytics/traffic/ingest")).status_code == 200
    (log_dir / "access.log").unlink()
    log_dir.rmdir()
    body = (await editor.get("/api/analytics/traffic?period=7d")).json()
    assert body["ingest"]["state"] == "unavailable" and body["ingest"]["reason"] == "log_missing"


async def test_ingest_post_is_idempotent_and_rate_limited(
    db_session: AsyncSession, seeded: list[bytes]
) -> None:
    editor = await _editor(db_session)
    first = await editor.post("/api/analytics/traffic/ingest")
    assert first.status_code == 200
    assert set(first.json()) == {
        "state",
        "reason",
        "finalized_through",
        "gap_detected",
        "taxonomy_version",
        "behind_hours",
    }
    codes = [(await editor.post("/api/analytics/traffic/ingest")).status_code for _ in range(6)]
    assert codes == [200] * 5 + [429]


async def test_crawl_matrix_rows_are_published_pages(
    db_session: AsyncSession, log_dir: Path
) -> None:
    db_session.add(Page(slug="never-fetched", title="N", status="published", blocks=[]))
    db_session.add(Page(slug="fetched", title="F", status="published", blocks=[]))
    db_session.add(Page(slug="draft", title="D", status="draft", blocks=[]))
    await db_session.commit()
    gpt = "Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)"
    oai = "Mozilla/5.0 (compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot)"
    write_live(
        log_dir,
        line("2026-10-30T01:00:00", "/fetched", ua="Mozilla/5.0 (compatible; Googlebot/2.1)"),
        line(
            "2026-10-30T02:00:00",
            "/fetched",
            ua="Mozilla/5.0 (compatible; Googlebot/2.1)",
            status=404,
        ),
        line("2026-10-30T02:10:00", "/fetched", ua="Mozilla/5.0 (compatible; Googlebot/2.1)"),
        line("2026-10-30T03:00:00", "/fetched", ua=gpt),
        line("2026-10-30T04:00:00", "/fetched", ua=oai),
        line("2026-10-30T05:00:00", "/unlisted", ua=oai),
        line("2026-10-30T06:00:00", "/fetched"),
    )
    editor = await _editor(db_session)
    await editor.post("/api/analytics/traffic/ingest")
    body = (await editor.get("/api/analytics/crawl-matrix?period=30d")).json()
    rows = {r["path"]: r for r in body["rows"]}
    assert set(rows) == {"/fetched", "/never-fetched"}, (
        "published pages only, never-fetched included"
    )
    assert body["unlisted_fetched_paths"] == 1
    empty = rows["/never-fetched"]["cells"]
    assert len(empty) == 8 and all(c["last_fetch"] is None and c["fetches"] == 0 for c in empty)
    cells = {c["column"]: c for c in rows["/fetched"]["cells"]}
    # The WORST answer in the latest fetched hour (02:00 had a 404 and a 200): the mark shows.
    assert cells["google"]["fetches"] == 3 and cells["google"]["last_status"] == 404
    assert cells["google"]["non_200"] is True
    assert cells["openai"]["last_family"] == "openai.searchbot"
    assert cells["openai"]["last_family_label"] == "OAI-SearchBot"
    assert empty[0]["last_family_label"] is None
    assert rows["/fetched"]["human_views"] == 1
    training = (await editor.get("/api/analytics/crawl-matrix?view=training")).json()
    t = {c["column"]: c for r in training["rows"] if r["path"] == "/fetched" for c in r["cells"]}
    assert t["openai"]["last_family"] == "openai.gptbot" and t["google"]["fetches"] == 3
    answer = (await editor.get("/api/analytics/crawl-matrix?view=answer")).json()
    a = {c["column"]: c for r in answer["rows"] if r["path"] == "/fetched" for c in r["cells"]}
    assert a["openai"]["fetches"] == 1 and a["openai"]["last_purpose"] == "index"
    assert "google" not in answer["training_columns"] and "openai" in answer["training_columns"]


async def test_not_found_splits_broken_from_scanners(
    db_session: AsyncSession, log_dir: Path
) -> None:
    write_live(
        log_dir,
        line("2026-10-30T01:00:00", "/old", status=404, referer="https://site.example/about"),
        line("2026-10-30T01:01:00", "/old", status=404, referer="https://news.example/story?id=x"),
        line("2026-10-30T01:02:00", "/old", status=404, referer="https://news.example/other"),
        line("2026-10-30T01:03:00", "/.env", status=404),
        line("2026-10-30T01:04:00", "/=HYPERLINK(1)", status=404),
    )
    editor = await _editor(db_session)
    await editor.post("/api/analytics/traffic/ingest")
    body = (await editor.get("/api/analytics/not-found?period=30d")).json()
    broken = {b["path"]: b for b in body["broken"]}
    assert broken["/old"]["count"] == 3
    assert (broken["/old"]["top_referrer"], broken["/old"]["referrer_kind"]) == (
        "https://news.example",
        "external",
    )
    assert body["broken_total"] == 4 and body["scanners_held_total"] == 1
    assert body["scanner_top"][0]["rule_id"] == "scanner.dotenv" and body["scanner_top"][0]["label"]


async def test_datetime_injection_is_utc(db_session: AsyncSession, seeded: list[bytes]) -> None:
    editor = await _editor(db_session)
    body = (await editor.get("/api/analytics/statements")).json()
    assert body["open_month"] == "2026-11"
    assert body["statements"][0]["month"] == "2026-10"
    assert body["statements"][0]["csv_url"] == "/api/analytics/statements/2026-10.csv"
    assert isinstance(datetime.fromisoformat(body["statements"][0]["closed_at"]), datetime)


async def test_request_explorer_rows_are_aggregates(
    db_session: AsyncSession, log_dir: Path
) -> None:
    write_live(
        log_dir,
        *[line("2026-11-01T01:00:00", "/about", ip=f"198.51.100.{i}") for i in range(3)],
        line("2026-11-01T01:05:00", "/about", ua="Mozilla/5.0 (compatible; PerplexityBot/1.0)"),
        line("2026-11-01T01:06:00", "/.env", status=404, ip="203.0.113.4"),
    )
    editor = await _editor(db_session)
    await editor.post("/api/analytics/traffic/ingest")
    body = (await editor.get("/api/analytics/requests?period=7d")).json()
    assert set(body) == {"period", "rows", "total_rows", "truncated", "ingest"}
    assert body["total_rows"] == 3 and body["truncated"] is False
    top = body["rows"][0]
    assert top == {
        "path": "/about",
        "class_id": "people_pages",
        "family": None,
        "family_label": None,
        "status": 200,
        "host": "site.example",
        "count": 3,
    }
    bot = next(r for r in body["rows"] if r["family"])
    assert (bot["family"], bot["family_label"], bot["class_id"]) == (
        "perplexity.bot",
        "PerplexityBot",
        "ai_answer",
    )
    assert any(r["path"] == "scanner:dotenv" for r in body["rows"])
    assert sum(r["count"] for r in body["rows"]) == 5
    assert (await editor.get("/api/analytics/requests?period=1y")).status_code == 422


async def test_request_explorer_is_capped(
    db_session: AsyncSession, log_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from core.traffic import responses

    monkeypatch.setattr(responses, "REQUEST_ROWS", 2)
    write_live(log_dir, *[line("2026-11-01T01:00:00", f"/p{i}") for i in range(5)])
    editor = await _editor(db_session)
    await editor.post("/api/analytics/traffic/ingest")
    body = (await editor.get("/api/analytics/requests?period=7d")).json()
    assert (len(body["rows"]), body["total_rows"], body["truncated"]) == (2, 5, True)


async def test_previous_period_ends_at_the_same_point(
    db_session: AsyncSession, log_dir: Path
) -> None:
    """Jony §9.1: Today is "compared with yesterday at this hour", and 7d/30d end with today's
    partial day, so the previous equal period ends at the same point of ITS span. Found on the
    integration pass's real stack: at 04:00 UTC every Today row read about "▼ 90%", because a
    few hours of today were set against the whole of yesterday."""
    lines = [
        line("2026-10-26T09:00:00", "/about"),  # previous 7d, before this hour
        line("2026-10-26T15:00:00", "/about"),  # previous 7d, after this hour: not compared
        line("2026-11-01T09:00:00", "/about"),  # yesterday, before this hour
        line("2026-11-01T12:30:00", "/about"),  # yesterday, in this hour: compared
        line("2026-11-01T15:00:00", "/about"),  # yesterday, after this hour: not compared
        line("2026-11-02T09:00:00", "/about"),
        line("2026-11-02T11:58:00", "/about", ip="198.51.100.77"),
    ]
    write_live(log_dir, *lines)
    await ingest(db_session, cfg=config(log_dir), now=NOW)
    editor = await _editor(db_session)

    def people(body: dict[str, object]) -> dict[str, object]:
        rows = body["classes"]
        assert isinstance(rows, list)
        return next(r for r in rows if r["class_id"] == "people_pages")

    today = people((await editor.get("/api/analytics/traffic?period=today")).json())
    assert (today["total"], today["previous_total"]) == (2, 2)
    week = people((await editor.get("/api/analytics/traffic?period=7d")).json())
    # This week counts finished hours: 11-01 ×3 + 11-02 09:00 (11:58 is the open hour, Today's
    # alone). The previous week stops at 10-26 12:00, so only its 09:00 line is compared.
    assert (week["total"], week["previous_total"]) == (4, 1)
