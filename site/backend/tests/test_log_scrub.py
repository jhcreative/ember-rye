"""No log line can carry a configured secret (BACKLOG-0242; threat model T-I2, T-I11).

Each test logs through a NON-propagating logger with its own handler, because that is where a
root-logger `Filter` would have been blind (uvicorn's loggers are exactly this shape). What the
handler actually WROTE is asserted, not what the code intended.
"""

from __future__ import annotations

import io
import logging
import uuid

import pytest

from core import log_scrub
from core.log_scrub import REDACTED

TXN_KEY = "SECRET-TRANSACTION-KEY-7f3c9a"
JWT = "jwt-signing-secret-" + "a" * 40
DB_PW = "dbpassword0123456789abcdef"


@pytest.fixture
def written() -> tuple[logging.Logger, io.StringIO]:
    log_scrub.register_environment(
        {
            "AUTHNET_TRANSACTION_KEY": TXN_KEY,
            "JWT_SECRET": JWT,
            "DATABASE_URL": f"postgresql+asyncpg://site_user_app:{DB_PW}@postgres:5432/site",
            "AUTHNET_ENV": "sandbox",
        }
    )
    log_scrub.install()
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    logger = logging.getLogger(f"scrub-test-{uuid.uuid4().hex}")
    logger.propagate = False
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    return logger, stream


def test_a_secret_in_the_message_or_its_args_is_redacted(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, out = written
    logger.info(f"charging with key {TXN_KEY}")
    logger.warning("signing with %s and %s", JWT, "ok")
    text = out.getvalue()
    assert TXN_KEY not in text
    assert JWT not in text
    assert text.count(REDACTED) == 2
    assert "ok" in text, "the rest of the line survives"


def test_a_secret_inside_an_exception_is_redacted_from_the_traceback(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, out = written
    try:
        raise RuntimeError(f"provider echoed our request: transactionKey={TXN_KEY}")
    except RuntimeError:
        logger.exception("payment call failed")
    text = out.getvalue()
    assert "RuntimeError" in text, "the traceback itself is kept"
    assert TXN_KEY not in text


def test_a_database_url_and_an_authorization_header_are_redacted_by_shape(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, out = written
    logger.error("connect failed: postgresql://owner:never-registered-pw@db:5432/x")
    logger.error("upstream said: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig")
    text = out.getvalue()
    assert "never-registered-pw" not in text
    assert "eyJhbGciOiJIUzI1NiJ9" not in text
    assert "postgresql://owner:" in text and "Authorization: Bearer" in text


def test_the_database_password_is_registered_from_the_url(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, out = written
    logger.info("pool reconnect with %s", DB_PW)
    assert DB_PW not in out.getvalue()


def test_a_secret_registered_at_runtime_is_redacted_from_then_on(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    """The ESP credential lives in the database; the keystore registers it when sealed/unsealed."""
    logger, out = written
    esp_key = f"kit-api-secret-{uuid.uuid4().hex}"
    log_scrub.register_secret(esp_key)
    logger.info("kit said 401 for key %s", esp_key)
    assert esp_key not in out.getvalue()


def test_short_or_non_secret_values_are_left_alone(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, out = written
    logger.info("environment is sandbox")
    assert "sandbox" in out.getvalue(), "AUTHNET_ENV is not secret-named and must not be redacted"


def test_uvicorn_access_lines_still_format_and_are_scrubbed(
    written: tuple[logging.Logger, io.StringIO], capsys: pytest.CaptureFixture[str]
) -> None:
    """v0.9.96 cold review: the scrubber set `record.args = None`, and uvicorn's AccessFormatter
    unpacks `(client_addr, method, full_path, http_version, status_code) = recordcopy.args`, so
    every request raised inside logging (stderr "--- Logging error ---") and its access line was
    lost. Emitted here through uvicorn's REAL formatter, with a secret in the query string."""
    from uvicorn.logging import AccessFormatter

    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(
        AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False)
    )
    access = logging.getLogger(f"uvicorn.access.scrub-test-{uuid.uuid4().hex}")
    access.propagate = False
    access.addHandler(handler)
    access.setLevel(logging.INFO)

    access.info(
        '%s - "%s %s HTTP/%s" %d',
        "203.0.113.9:51234",
        "GET",
        f"/api/x?token={TXN_KEY}",
        "1.1",
        200,
    )

    out = stream.getvalue()
    assert "Logging error" not in capsys.readouterr().err
    assert out.count("\n") == 1, out
    assert TXN_KEY not in out
    assert REDACTED in out
    assert '203.0.113.9:51234 - "GET /api/x?token=' in out
    assert out.rstrip().endswith("200 OK")


def test_a_non_string_arg_keeps_its_type_so_numeric_formats_still_work(
    written: tuple[logging.Logger, io.StringIO],
) -> None:
    logger, stream = written
    logger.info("paid %d cents with key %s", 1500, TXN_KEY)
    out = stream.getvalue()
    assert "paid 1500 cents with key" in out
    assert TXN_KEY not in out
