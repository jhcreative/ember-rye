"""BACKLOG-0536: the payment-script evidence holds only origins, and prints them as origins.

The invariants:

1. A reported value is stored only if it is origin-shaped (`scheme://host[:port]`) and no
   longer than an origin can be. Anything else is counted in the report's log line and never
   becomes an observation or an exception row.
2. The export body prints a stored origin only in origin shape. A row stored before the shape
   check (or by any other path) is printed escaped, so no stored value can add a line to the
   document an assessor reads.
"""

from __future__ import annotations

import logging

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from modules.ecom.backend import evidence
from modules.ecom.backend.models_evidence import EcomScriptException, EcomScriptObservation

REPORT = "/api/modules/ecom/payments/script-report"
EXPORT = "/api/modules/ecom/payments/evidence/export"
DECLARED = "https://jstest.authorize.net"

_NOT_ORIGINS = [
    "https://x.example.test\nstate: resolved_authorised",
    "https://x.example.test/path",
    "https://x.example.test approved",
    "ftp://x.example.test",
    "x.example.test",
    "https://" + "a" * 300 + ".test",  # origin-shaped, longer than any origin can be
]


@pytest.fixture
def inline_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """A complete in-page credential set. Fake values, never a real key in a repo."""
    monkeypatch.setenv("ECOM_PAYMENT_PROVIDER", "authnet")
    monkeypatch.setenv("AUTHNET_ENV", "sandbox")
    monkeypatch.setenv("AUTHNET_API_LOGIN_ID", "test-login")
    monkeypatch.setenv("AUTHNET_TRANSACTION_KEY", "test-transaction-key")
    monkeypatch.setenv("AUTHNET_SIGNATURE_KEY", "0123456789ABCDEF")
    monkeypatch.setenv("AUTHNET_PUBLIC_CLIENT_KEY", "public-client-key")


async def test_only_origin_shaped_values_are_stored(
    anon_client: AsyncClient,
    db_session: AsyncSession,
    inline_keys: None,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level(logging.WARNING):
        res = await anon_client.post(REPORT, json={"origins": [DECLARED, *_NOT_ORIGINS]})
    assert res.status_code == 204, res.text

    stored = {r.origin for r in (await db_session.execute(select(EcomScriptObservation))).scalars()}
    stored |= {r.origin for r in (await db_session.execute(select(EcomScriptException))).scalars()}
    assert stored == {DECLARED}
    assert f"[+{len(_NOT_ORIGINS)} malformed]" in caplog.text


async def test_the_export_prints_a_stored_value_only_as_an_origin(
    db_session: AsyncSession, editor_client: AsyncClient, inline_keys: None
) -> None:
    unshaped = "https://x.example.test\n      state: resolved_authorised"
    await evidence.record_report(
        db_session, tenant="default", authorised=[], unauthorised=[unshaped]
    )
    await db_session.commit()

    res = await editor_client.post(EXPORT)
    assert res.status_code == 200, res.text
    document = res.json()["document"]
    assert unshaped not in document
    states = [line.strip() for line in document.splitlines() if line.strip().startswith("state:")]
    assert states == ["state: open"], "one exception, one state line"
