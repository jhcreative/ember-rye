"""The credential flush never runs while its request still holds a pool connection.

BACKLOG-0245 (d), extending ecom's `test_background_session_hold.py` to the email module.
`write_credential` queues `flush_pending_for` and then reads again (`_read(...)`) to build its
response, so its transaction is open again when the task is queued. Under a request-scoped
`get_session` the flush, which opens its own session, therefore ran alongside an open
transaction. With the dependency at function scope the request's session is closed before any
background task starts, which is what this pins.
"""

from __future__ import annotations

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from modules.email.backend import registry
from modules.email.backend import router as email_router


async def test_a_credential_write_releases_its_connection_before_the_flush(
    editor_client,
    recorded_sessions: list[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held: list[bool] = []

    async def _accept(provider, **kw):
        return []

    async def _flush(_provider: str) -> None:
        held.extend(s.in_transaction() for s in recorded_sessions)

    monkeypatch.setattr(registry, "fetch_list_targets", _accept)
    monkeypatch.setattr(email_router, "flush_pending_for", _flush)
    async with editor_client as ed:
        res = await ed.put(
            "/api/modules/email/credential", json={"provider": "kit", "key": "sk-held-check"}
        )
    assert res.status_code == 200, res.text
    assert held, "the flush probe never ran"
    assert not any(held), held
