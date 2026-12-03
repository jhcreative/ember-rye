"""Tests for `core.email_verify` — the first-deploy real-send gate (BACKLOG-0094
item 2).

This module is invoked as a CLI inside the backend container by
`scripts/verify-email-send.sh`, against a REAL Resend account — this suite
proves the code path is correct (argument handling, honest exit codes, the
missing-config short-circuit) without touching the network. A real send can
only be proven with a real RESEND_API_KEY, which is Rob's/John's to run at an
actual deploy (see docs/runbooks/first-deploy.md B10a).
"""

from __future__ import annotations

import pytest

from core import email_verify
from core.email import EmailSendError


def test_missing_credentials_fails_fast_without_attempting_a_send(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class _EmptySettings:
        RESEND_API_KEY = ""
        RESEND_FROM_EMAIL = ""

    monkeypatch.setattr(email_verify, "get_settings", lambda: _EmptySettings())

    def _must_not_run(*_a, **_k):  # pragma: no cover - the point is it isn't called
        raise AssertionError("send_email was called despite missing credentials")

    monkeypatch.setattr(email_verify, "send_email", _must_not_run)

    exit_code = email_verify.main(["--to", "ops@example.test"])
    assert exit_code == 1
    assert "RESEND_API_KEY or RESEND_FROM_EMAIL is empty" in capsys.readouterr().err


def test_resend_refusal_reports_the_real_reason_and_fails(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class _RealSettings:
        RESEND_API_KEY = "re_test_key"
        RESEND_FROM_EMAIL = "noreply@example.test"

    monkeypatch.setattr(email_verify, "get_settings", lambda: _RealSettings())

    def _refuse(*_a, **_k):
        raise EmailSendError("Resend rejected the send: HTTP 403")

    monkeypatch.setattr(email_verify, "send_email", _refuse)

    exit_code = email_verify.main(["--to", "ops@example.test"])
    assert exit_code == 1
    err = capsys.readouterr().err
    assert "HTTP 403" in err
    # Never leaks the key — it isn't in EmailSendError's message and must not
    # be echoed anywhere in this CLI's own output either.
    assert "re_test_key" not in err


def test_successful_send_reports_ok_and_exits_zero(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    class _RealSettings:
        RESEND_API_KEY = "re_test_key"
        RESEND_FROM_EMAIL = "noreply@example.test"

    monkeypatch.setattr(email_verify, "get_settings", lambda: _RealSettings())

    sent: dict[str, object] = {}

    def _accept(settings, *, to, subject, html, text):
        sent["to"] = to
        sent["subject"] = subject

    monkeypatch.setattr(email_verify, "send_email", _accept)

    exit_code = email_verify.main(["--to", "ops@example.test"])
    assert exit_code == 0
    assert sent == {"to": "ops@example.test", "subject": email_verify._SUBJECT}
    assert "EMAIL VERIFY OK" in capsys.readouterr().out


def test_missing_to_argument_is_a_usage_error() -> None:
    with pytest.raises(SystemExit):
        email_verify.main([])
