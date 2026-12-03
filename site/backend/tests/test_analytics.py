"""GA-06 — the cookieless visitor counter: /api/analytics/events + /api/analytics/summary.

Per-AC coverage (GA-00 epic):
  session minting + echo-back   — AC-GA-06.06 (server mints on first call, echoes back
                                  what the client sends thereafter)
  oversized path/session_id     — AC-GA-06.05 (413, not a silent truncation)
  dedicated rate-limit tier     — AC-GA-06.04 (`analytics_limiter`, not `general_limiter`)
  summary reflects written data — feeds the Commerce tab's visitor count
  summary auth gate             — this router's own decision (editor-tier, not public;
                                  see routers/analytics.py's module docstring for why)

`document.cookie`/web-storage claims (AC-GA-06.01) and the in-app-route-change
continuity claim (AC-GA-06.06's cross-route half) are rendered-behavior assertions that
need a real browser (PP-14) — out of scope for this backend-only suite.
"""

from __future__ import annotations

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.analytics_events import register_module_event
from core.rate_limit import analytics_limiter
from models.analytics_event import AnalyticsEvent
from schemas.analytics import MAX_PATH_LEN, MAX_SESSION_ID_LEN

# ---- write + session minting -----------------------------------------------


async def test_first_pageview_mints_a_session_id(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": "/about"}
        )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert isinstance(body["session_id"], str)
    assert body["session_id"]  # non-empty


async def test_null_session_id_also_mints(anon_client: httpx.AsyncClient) -> None:
    """Explicit `null` behaves the same as omitting the field entirely."""
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events",
            json={"event_type": "pageview", "path": "/about", "session_id": None},
        )
    assert resp.status_code == 200, resp.text
    assert resp.json()["session_id"]


async def test_session_id_echoes_back_on_a_second_call(anon_client: httpx.AsyncClient) -> None:
    """The client holds the minted id in memory and echoes it on the next beacon of the
    same visit — the server returns it verbatim, unchanged (AC-GA-06.06)."""
    async with anon_client as client:
        first = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": "/"}
        )
        assert first.status_code == 200, first.text
        minted = first.json()["session_id"]

        second = await client.post(
            "/api/analytics/events",
            json={"event_type": "pageview", "path": "/about", "session_id": minted},
        )
    assert second.status_code == 200, second.text
    assert second.json()["session_id"] == minted


async def test_a_hard_reload_gets_a_fresh_session_id(anon_client: httpx.AsyncClient) -> None:
    """No client storage means a new visit (no session_id sent) always mints fresh — the
    accepted "ephemeral" tradeoff, not a bug."""
    async with anon_client as client:
        first = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": "/"}
        )
        second = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": "/"}
        )
    assert first.json()["session_id"] != second.json()["session_id"]


async def test_unknown_event_type_is_422(anon_client: httpx.AsyncClient) -> None:
    """Only 'pageview' is accepted by this story; click/session_start are BACKLOG-0107."""
    async with anon_client as client:
        resp = await client.post("/api/analytics/events", json={"event_type": "click", "path": "/"})
    assert resp.status_code == 422


async def test_empty_path_is_422(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": ""}
        )
    assert resp.status_code == 422


async def test_unknown_field_is_422(anon_client: httpx.AsyncClient) -> None:
    """`extra='forbid'` — this codebase's standard write-schema posture."""
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events",
            json={"event_type": "pageview", "path": "/", "meta": {"x": 1}},
        )
    assert resp.status_code == 422


# ---- oversized payload (AC-GA-06.05) ---------------------------------------


async def test_oversized_path_is_413_not_stored(
    anon_client: httpx.AsyncClient, admin_client: httpx.AsyncClient
) -> None:
    huge_path = "/" + ("a" * MAX_PATH_LEN)
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": huge_path}
        )
    assert resp.status_code == 413, resp.text
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

    # Not silently truncated and stored (PQ-5) — the summary count stays at zero.
    async with admin_client as client:
        summary = await client.get("/api/analytics/summary")
    assert summary.json()["total_pageviews"] == 0


async def test_oversized_session_id_is_413(anon_client: httpx.AsyncClient) -> None:
    huge_session_id = "s" * (MAX_SESSION_ID_LEN + 1)
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events",
            json={"event_type": "pageview", "path": "/", "session_id": huge_session_id},
        )
    assert resp.status_code == 413, resp.text
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


async def test_path_exactly_at_the_cap_is_accepted(anon_client: httpx.AsyncClient) -> None:
    """The boundary itself is not oversized — only strictly over the cap is rejected."""
    path_at_cap = "/" + ("a" * (MAX_PATH_LEN - 1))
    assert len(path_at_cap) == MAX_PATH_LEN
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events", json={"event_type": "pageview", "path": path_at_cap}
        )
    assert resp.status_code == 200, resp.text


# ---- rate limiting (AC-GA-06.04) -------------------------------------------


async def test_write_endpoint_is_rate_limited_past_its_budget(
    anon_client: httpx.AsyncClient,
) -> None:
    """A burst from one client cannot inflate the count unboundedly — proven by actually
    tripping the limiter, not reasoned about (same idiom as
    test_portability_download.py's export-budget test)."""
    codes = []
    async with anon_client as client:
        for _ in range(analytics_limiter._max_requests + 1):  # budget is the assertion
            resp = await client.post(
                "/api/analytics/events", json={"event_type": "pageview", "path": "/"}
            )
            codes.append(resp.status_code)
    assert 429 in codes, f"the limiter never engaged: {codes}"


# ---- summary read + its auth gate ------------------------------------------


async def test_summary_reflects_written_events(
    anon_client: httpx.AsyncClient, admin_client: httpx.AsyncClient
) -> None:
    async with anon_client as client:
        for path in ("/", "/about", "/contact"):
            resp = await client.post(
                "/api/analytics/events", json={"event_type": "pageview", "path": path}
            )
            assert resp.status_code == 200, resp.text

    async with admin_client as client:
        summary = await client.get("/api/analytics/summary")
    assert summary.status_code == 200, summary.text
    assert summary.json()["total_pageviews"] == 3


async def test_summary_starts_at_zero(admin_client: httpx.AsyncClient) -> None:
    async with admin_client as client:
        resp = await client.get("/api/analytics/summary")
    assert resp.status_code == 200
    assert resp.json()["total_pageviews"] == 0


async def test_summary_requires_editor_auth(anon_client: httpx.AsyncClient) -> None:
    """The auth-gating decision (routers/analytics.py's module docstring): the visitor
    count feeds an admin-only surface (the Commerce tab) with no public consumer, unlike
    `GET /api/site-settings`, so it is NOT publicly readable."""
    async with anon_client as client:
        resp = await client.get("/api/analytics/summary")
    assert resp.status_code == 401


# ---- BACKLOG-0283b: page_leave and module-declared events (ADR-0107) ---------------------


async def test_page_leave_is_stored_with_its_seconds(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async with anon_client as client:
        resp = await client.post(
            "/api/analytics/events",
            json={"event_type": "page_leave", "path": "/shop", "meta": {"seconds": 42}},
        )
    assert resp.status_code == 200, resp.text
    rows = (await db_session.execute(select(AnalyticsEvent))).scalars().all()
    assert [(r.event_type, r.path, r.meta) for r in rows] == [
        ("page_leave", "/shop", {"seconds": 42})
    ]


@pytest.mark.parametrize(
    "meta",
    [
        None,  # page_leave must say how long
        {"seconds": 1801},  # past the 30-minute cap
        {"seconds": -1},
        {"seconds": True},  # a bool is not a number of seconds
        {"seconds": "42"},
        {"seconds": 42, "scroll": 90},  # an undeclared key is refused, not dropped
    ],
)
async def test_page_leave_meta_is_bounded(
    anon_client: httpx.AsyncClient, meta: dict[str, object] | None
) -> None:
    body: dict[str, object] = {"event_type": "page_leave", "path": "/"}
    if meta is not None:
        body["meta"] = meta
    async with anon_client as client:
        resp = await client.post("/api/analytics/events", json=body)
    assert resp.status_code == 422, resp.text


async def test_a_module_event_is_refused_until_a_module_declares_it(
    anon_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    body = {"event_type": "testmod.poke", "path": "/shop/x", "meta": {"slug": "x"}}
    async with anon_client as client:
        refused = await client.post("/api/analytics/events", json=body)
        assert refused.status_code == 422
        register_module_event("testmod", "poke", {"slug": "slug"})
        accepted = await client.post("/api/analytics/events", json=body)
        bad_slug = await client.post(
            "/api/analytics/events", json={**body, "meta": {"slug": "Not a slug!"}}
        )
    assert accepted.status_code == 200, accepted.text
    assert bad_slug.status_code == 422
    rows = (await db_session.execute(select(AnalyticsEvent))).scalars().all()
    assert [(r.event_type, r.meta) for r in rows] == [("testmod.poke", {"slug": "x"})]


def test_a_module_cannot_redeclare_an_event_with_different_meta() -> None:
    register_module_event("testmod", "twice", {})
    register_module_event("testmod", "twice", {})  # a re-import: fine
    with pytest.raises(ValueError):
        register_module_event("testmod", "twice", {"slug": "slug"})
