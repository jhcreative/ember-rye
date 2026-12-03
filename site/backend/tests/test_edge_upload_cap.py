"""BACKLOG-0030 — the app's upload cap cannot be configured past the edge's body cap.

The template-side half (Caddyfile's `max_size` == EDGE_REQUEST_BODY_MAX_BYTES) lives in
scaffold/tests/edge-caps.test.js; this is the env-override half, which no template test can see.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from core.config import (
    EDGE_REQUEST_BODY_MAX_BYTES,
    UPLOAD_ENVELOPE_HEADROOM_BYTES,
    Settings,
)

_REQUIRED = {
    "DATABASE_URL": "postgresql+asyncpg://u:p@localhost:5432/db",
    "JWT_SECRET": "x" * 40,
    "ADMIN_EMAIL": "ops@example.test",
    "ADMIN_PASSWORD_HASH": "$2b$12$" + "a" * 53,
}


def _settings(**over: str) -> Settings:
    # model_validate runs every field constraint and reads no environment and no .env file,
    # so the machine running the suite cannot change the answer.
    return Settings.model_validate({**_REQUIRED, **over})


def test_default_upload_cap_leaves_the_envelope_headroom_under_the_edge() -> None:
    s = _settings()
    assert s.MAX_UPLOAD_BYTES + UPLOAD_ENVELOPE_HEADROOM_BYTES <= EDGE_REQUEST_BODY_MAX_BYTES


def test_an_override_past_the_edge_refuses_to_start() -> None:
    # 12 MiB — the mistake the coupling invites: reading Caddy's "12MB" as 12 x 2^20.
    with pytest.raises(ValidationError, match="MAX_UPLOAD_BYTES"):
        _settings(MAX_UPLOAD_BYTES=str(12 * 1024 * 1024))


def test_the_largest_override_the_edge_can_carry_is_accepted() -> None:
    top = EDGE_REQUEST_BODY_MAX_BYTES - UPLOAD_ENVELOPE_HEADROOM_BYTES
    assert _settings(MAX_UPLOAD_BYTES=str(top)).MAX_UPLOAD_BYTES == top
    with pytest.raises(ValidationError):
        _settings(MAX_UPLOAD_BYTES=str(top + 1))
