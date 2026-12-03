"""Tests for UPM-05 — full-text search input contract + reserved slug.

The FTS *result* path (websearch_to_tsquery / @@ / ts_headline over the tsvector)
is Postgres-only and is verified against a live Postgres — it cannot run on the
SQLite test DB. What IS unit-tested here is everything that resolves *before* a
FTS query executes:

  - missing `q`            → 422 (required query param; FastAPI validates first)
  - blank / whitespace `q` → 200 [] (short-circuits before the query)
  - limit/offset bounds    → 422 (Query(ge/le) validates before the body runs)
  - reserved `search` slug → a page cannot be created at /search (AC-UPM05.05)

A non-blank `q` with valid bounds is deliberately NOT exercised here — it would
hit the Postgres-only query. See the implementation note in routers/search.py.
"""

from __future__ import annotations

import httpx
import pytest

pytestmark = pytest.mark.usefixtures("seed_home")


async def test_search_missing_q_is_422(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/search")
    assert resp.status_code == 422


async def test_search_blank_q_returns_empty(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/search", params={"q": ""})
    assert resp.status_code == 200
    assert resp.json() == []


async def test_search_whitespace_q_returns_empty(anon_client: httpx.AsyncClient) -> None:
    async with anon_client as client:
        resp = await client.get("/api/search", params={"q": "   "})
    assert resp.status_code == 200
    assert resp.json() == []


@pytest.mark.parametrize(
    "params", [{"q": "x", "limit": 0}, {"q": "x", "limit": 51}, {"q": "x", "offset": -1}]
)
async def test_search_bad_bounds_422(
    anon_client: httpx.AsyncClient, params: dict[str, str | int]
) -> None:
    # limit/offset are validated by FastAPI before the route body runs, so no
    # Postgres-only FTS query is reached even though q is non-blank.
    async with anon_client as client:
        resp = await client.get("/api/search", params=params)
    assert resp.status_code == 422


async def test_search_q_over_max_length_422(anon_client: httpx.AsyncClient) -> None:
    """Orly S1 (UPM-05) — q is capped at 200 chars; over-long → 422 before any FTS."""
    async with anon_client as client:
        resp = await client.get("/api/search", params={"q": "x" * 201})
    assert resp.status_code == 422


async def test_search_slug_is_reserved(admin_client: httpx.AsyncClient) -> None:
    """AC-UPM05.05 — a top-level page cannot be created at the search route."""
    async with admin_client as client:
        resp = await client.post("/api/pages", json={"slug": "search", "title": "Nope"})
    assert resp.status_code == 422
