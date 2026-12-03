"""Framework 404/405 land on the app error envelope — 0.9.9 review, Orly L-4.

The app raises AppError for every application error, so those already return
`{"error": {"code", "message"}}`. The gap this pins is the ONE path the app
doesn't raise itself: a framework-generated 404 (unmatched route) and 405 (wrong
method), which Starlette answers by default with `{"detail": ...}` — the single
response shape that used to escape the envelope and disclose the framework.

Self-contained like test_health.py: no DB and no session override, because an
unmatched route and a method-not-allowed are resolved by the router before any
handler or dependency runs. httpx.ASGITransport, no real network.
"""

from __future__ import annotations

import os

# Required settings must be present BEFORE main is imported (main.py calls
# get_settings() at module load — the AC-04.04 fail-fast contract).
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "test-secret-at-least-32-characters-long-x")
os.environ.setdefault("ADMIN_EMAIL", "admin@example.test")
os.environ.setdefault("ADMIN_PASSWORD_HASH", "$2b$12$" + "placeholder" * 5)
os.environ.setdefault("COMMIT_SHA", "test-sha")

import httpx
import pytest

from main import app


def _anon() -> httpx.AsyncClient:
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


@pytest.mark.asyncio
async def test_unmatched_route_returns_envelope_not_detail() -> None:
    async with _anon() as client:
        response = await client.get("/api/definitely-not-a-route")

    assert response.status_code == 404
    body = response.json()
    # The whole point: envelope, not Starlette's `{"detail": "Not Found"}`.
    assert "detail" not in body
    assert body == {"error": {"code": "NOT_FOUND", "message": "Resource not found."}}


@pytest.mark.asyncio
async def test_wrong_method_returns_envelope_405() -> None:
    # /api/health is GET-only; DELETE resolves the route but not the method → 405.
    async with _anon() as client:
        response = await client.delete("/api/health")

    assert response.status_code == 405
    body = response.json()
    assert "detail" not in body
    assert body["error"]["code"] == "METHOD_NOT_ALLOWED"
