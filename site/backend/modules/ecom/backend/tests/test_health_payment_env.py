"""BACKLOG-0167 — `/api/health` names the gateway mode (AC-0167.1–3, .6).

RUN CONTEXT: a vendored `--module email --module ecom` instance (see conftest). The
router's import registered `payment_env` on core's health registry; these read it through
the endpoint, one test per state the ticket names, because the states are the risk: the
wrong word here is a tool charging a live gateway that believed it was in a sandbox.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient

CORE_KEYS = {"status", "version", "commit_sha", "version_source"}


async def _health(anon_client: AsyncClient) -> dict[str, object]:
    response = await anon_client.get("/api/health")
    assert response.status_code == 200
    body: dict[str, object] = response.json()
    return body


async def test_sandbox_is_reported_as_sandbox(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-0167.1."""
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    assert (await _health(anon_client))["payment_env"] == "sandbox"


async def test_production_is_reported_as_production(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-0167.2 — the word a refuse-unless-sandbox consumer refuses on."""
    monkeypatch.setenv("AUTHNET_ENV", "production")
    assert (await _health(anon_client))["payment_env"] == "production"


@pytest.mark.parametrize("value", [None, "", "  ", "staging", "Production"])
async def test_unset_or_unrecognised_is_absent_not_defaulted(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    """AC-0167.3 — absent, never `null`, never the effective default.

    `authnet._api_url` would charge sandbox for an unset variable; health deliberately
    does NOT say so, because absence makes every consumer refuse and that is what an
    unset gateway mode on an instance a tool is about to act on should produce.
    `"Production"` is in the table because `_api_url` rejects it at charge time — a
    mode the charge path will not accept is not a mode health may report.
    """
    if value is None:
        monkeypatch.delenv("AUTHNET_ENV", raising=False)
    else:
        monkeypatch.setenv("AUTHNET_ENV", value)
    body = await _health(anon_client)
    assert "payment_env" not in body
    assert body["status"] == "ok"


async def test_health_carries_the_mode_word_and_nothing_else_of_the_gateway(
    anon_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-0167.6 — the key set is pinned EXACTLY with a full credential set in the
    environment, so a credential arriving on the public liveness probe cannot pass."""
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "SECRET-TRANSACTION-KEY")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")
    body = await _health(anon_client)
    assert set(body) == CORE_KEYS | {"payment_env"}
    assert "SECRET" not in (await anon_client.get("/api/health")).text
    assert "test-login" not in (await anon_client.get("/api/health")).text
