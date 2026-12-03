"""BACKLOG-0314 — `core.email.send_email` never carries the API key into a message.

httpx (h11) refuses an illegal header value by QUOTING it: a key pasted into `.env` with a
stray newline or trailing space raises `Illegal header value b'Bearer <the key>'`. That text
used to be wrapped verbatim into `EmailSendError`, stored as an order's `receipt_error`,
shown in the Workbench and logged. These tests drive the REAL httpx path against a local
listener (no Resend, no network beyond loopback) so the error is the one production raises.
"""

from __future__ import annotations

import socket
import threading
from collections.abc import Iterator
from types import SimpleNamespace
from typing import cast

import httpx
import pytest

from core import email as core_email
from core.config import Settings
from core.email import (
    EmailNotConfiguredError,
    EmailSendError,
    email_transport_configured,
    send_email,
)

LEAKY_KEY = "re_live_AbC123\nxyz"


@pytest.fixture
def local_endpoint(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """A loopback socket that accepts and says nothing — far enough for h11 to validate the
    request headers, which is where the key gets quoted."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(8)
    held: list[socket.socket] = []

    def _accept() -> None:
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            held.append(conn)

    threading.Thread(target=_accept, daemon=True).start()
    url = f"http://127.0.0.1:{server.getsockname()[1]}/emails"
    monkeypatch.setattr(core_email, "_RESEND_ENDPOINT", url)
    monkeypatch.setattr(core_email, "_SEND_TIMEOUT_SECONDS", 2.0)
    yield url
    for conn in held:
        conn.close()
    server.close()


def _settings(key: str, sender: str = "noreply@example.test") -> Settings:
    return cast(Settings, SimpleNamespace(RESEND_API_KEY=key, RESEND_FROM_EMAIL=sender))


def _assert_carries_no_key(message: str, key: str) -> None:
    for fragment in key.split():
        assert fragment not in message, f"key fragment {fragment!r} leaked into {message!r}"
    assert "Bearer" not in message
    assert "Authorization" not in message


@pytest.mark.parametrize("key", [LEAKY_KEY, "re_live_AbC123 "])
def test_a_malformed_key_never_reaches_the_raised_message(local_endpoint: str, key: str) -> None:
    """AC-2 (red-first): the key's characters are not in the raised message."""
    with pytest.raises(EmailSendError) as caught:
        send_email(_settings(key), to="buyer@example.test", subject="s", html="<p>h</p>", text="t")
    _assert_carries_no_key(str(caught.value), key)


@pytest.mark.parametrize(
    "key,sender",
    [("", "noreply@example.test"), ("re_test_key", ""), ("   ", "noreply@example.test"), ("", "")],
)
def test_an_empty_key_or_sender_refuses_before_any_request(
    monkeypatch: pytest.MonkeyPatch, key: str, sender: str
) -> None:
    """AC-1: no HTTP request is attempted, and the refusal is its own type with fixed text."""

    def _must_not_run(*_a: object, **_k: object) -> None:  # pragma: no cover - the point
        raise AssertionError("httpx.post was called with no transport configured")

    monkeypatch.setattr(httpx, "post", _must_not_run)
    with pytest.raises(EmailNotConfiguredError) as caught:
        send_email(_settings(key, sender), to="b@example.test", subject="s", html="h", text="t")
    assert str(caught.value) == "Email sending is not configured"
    assert isinstance(caught.value, EmailSendError)  # every existing `except` still catches it


def test_transport_configured_needs_both_values() -> None:
    assert email_transport_configured(_settings("re_x", "a@b.test"))
    assert not email_transport_configured(_settings("", "a@b.test"))
    assert not email_transport_configured(_settings("re_x", " "))
