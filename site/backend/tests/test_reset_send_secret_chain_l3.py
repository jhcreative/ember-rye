"""Orly L-3 (v1.0.2 DOD-3): a Resend key never reaches a log through the exception CHAIN.

0314 made `EmailSendError`'s own message class-name only. But `raise … from exc` kept h11's
`LocalProtocolError` as `__cause__`, and the password-reset route's `_log.exception` renders the
whole chain — including `Illegal header value b'Bearer <the key>\\r'`. The scrubber matches the
registered key literally, and a key with a trailing CR (a CRLF `.env`) is shown in that repr as
`\\r`, so the registered value never matched and the key was logged in clear.

Driven through the REAL httpx path against a loopback listener (the 0314 fixture), and through the
real route, with the record factory installed: what a handler would write is what is asserted.
"""

from __future__ import annotations

import io
import logging

import httpx
import pytest

from core import email as core_email
from core import log_scrub
from core.config import Settings
from core.email import EmailSendError
from tests import test_email_send_secret_0314 as secret_0314
from tests._test_admin import TEST_ADMIN_EMAIL
from tests.test_email_send_secret_0314 import _settings

local_endpoint = secret_0314.local_endpoint  # 0314's loopback listener, as a fixture here too
CR_KEY = "re_live_L3chainKey0314\r"
BARE = CR_KEY.strip()


def _written_by(logger_name: str) -> tuple[io.StringIO, logging.Handler]:
    out = io.StringIO()
    handler = logging.StreamHandler(out)
    handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    logging.getLogger(logger_name).addHandler(handler)
    return out, handler


def test_the_send_error_carries_no_chained_transport_exception(local_endpoint: str) -> None:
    with pytest.raises(EmailSendError) as caught:
        core_email.send_email(
            _settings(CR_KEY), to="b@example.test", subject="s", html="<p>h</p>", text="t"
        )
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__ is True


def test_a_key_registered_with_a_trailing_cr_is_scrubbed_without_it() -> None:
    log_scrub.register_environment({"RESEND_API_KEY": CR_KEY})
    log_scrub.install()
    assert BARE not in log_scrub.scrub(f"Illegal header value b'Bearer {BARE}\\r'")


async def test_a_failed_reset_send_never_logs_the_key(
    anon_client: httpx.AsyncClient,
    local_endpoint: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log_scrub.register_environment({"RESEND_API_KEY": CR_KEY})
    log_scrub.install()
    real = core_email.send_email

    def _send_with_the_cr_key(settings: Settings, **kw: str) -> None:
        real(_settings(CR_KEY), **kw)

    monkeypatch.setattr("routers.auth.send_email", _send_with_the_cr_key)
    out, handler = _written_by("routers.auth")
    try:
        async with anon_client as client:
            res = await client.post(
                "/api/auth/password-reset", json={"email": TEST_ADMIN_EMAIL}
            )
    finally:
        logging.getLogger("routers.auth").removeHandler(handler)
    assert res.status_code == 200, res.text
    written = out.getvalue()
    assert "password-reset email failed to send" in written, "the failure IS logged"
    assert BARE not in written
    assert "Illegal header" not in written
