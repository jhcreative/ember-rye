"""Secrets never reach a log line (BACKLOG-0242; threat model T-I2, T-I11).

WHAT THIS DEFENDS AGAINST. Nothing here logs a secret on purpose. But one careless
`logger.exception(...)` around a provider call, a traceback whose frame repr carries a
connection string, or a processor error that echoes our own request back would put a live
payment key, the JWT signing secret or the database password into the container logs, and
from there into anything that ships them. Until this module, "payment keys are never logged"
was true only because the code had been reviewed. This makes it a control.

HOW. Every `LogRecord` in the process, from any logger (uvicorn's included, which do not
propagate to root, so a root-logger `Filter` would miss them), is built by the record factory.
Wrapping the factory scrubs each record once, at birth, before any handler sees it:

- the formatted message (the format string merged with its args, so a secret passed as an
  argument is caught as well as one baked into the string),
- the rendered exception text and stack text. The traceback is rendered here, scrubbed, stored
  as `exc_text`, and `exc_info` is dropped, so no handler can re-render the raw exception later.

WHAT COUNTS AS A SECRET: by VALUE, not by guessing at shapes (AC-1). At install, the value of
every environment variable whose NAME says it is a secret (`KEY`, `SECRET`, `PASSWORD`, `TOKEN`,
`HASH`, `HEARTBEAT_URL`), plus the password inside every `*DATABASE_URL`. At runtime, anything
passed to `register_secret`, which the email keystore does for every ESP credential it seals or
unseals (those live in the database, not the environment). Two SHAPES are also scrubbed, because
their values are never known in advance: an `Authorization:` header's credential and the password
in any postgres URL.

Values shorter than `_MIN_SECRET` are ignored: redacting a 4-character value would rewrite
ordinary words in every log line, and a real secret is never that short.
"""

from __future__ import annotations

import logging
import os
import re
import threading
from typing import Any
from urllib.parse import urlsplit

REDACTED = "[REDACTED]"
_MIN_SECRET = 8
_SECRET_NAME = re.compile(r"(KEY|SECRET|PASSWORD|TOKEN|HASH|HEARTBEAT_URL)", re.IGNORECASE)
_AUTH_HEADER = re.compile(
    r"(?i)(authorization[\"']?\s*[:=]\s*[\"']?(?:bearer|basic|token)\s+)[^\s\"',]+"
)
_PG_PASSWORD = re.compile(r"(postgres(?:ql)?(?:\+\w+)?://[^:/@\s]+:)[^@\s]+(@)")

_lock = threading.Lock()
_secrets: set[str] = set()
_pattern: re.Pattern[str] | None = None
_installed = False


def register_secret(value: str | None) -> None:
    """Add a value that must never appear in a log line. Idempotent; ignores short values."""
    global _pattern
    if not value or len(value) < _MIN_SECRET:
        return
    with _lock:
        if value in _secrets:
            return
        _secrets.add(value)
        # Longest first, so a secret that contains another is redacted whole.
        ordered = sorted(_secrets, key=len, reverse=True)
        _pattern = re.compile("|".join(re.escape(s) for s in ordered))


def scrub(text: str) -> str:
    """Return `text` with every registered secret and every known secret shape redacted."""
    pattern = _pattern
    if pattern is not None:
        text = pattern.sub(REDACTED, text)
    text = _AUTH_HEADER.sub(rf"\g<1>{REDACTED}", text)
    return _PG_PASSWORD.sub(rf"\g<1>{REDACTED}\g<2>", text)


def register_environment(environ: dict[str, str] | None = None) -> None:
    """Register every secret-named environment value, and every database URL's password."""
    env = dict(os.environ) if environ is None else environ
    for name, value in env.items():
        if name.endswith("DATABASE_URL"):
            register_secret(urlsplit(value).password)
        elif _SECRET_NAME.search(name):
            register_secret(value)
            # A key read from a CRLF `.env` ends in "\r". Anything that prints it as a repr
            # (h11's "Illegal header value b'…\\r'") shows "\\r", which the raw value never
            # matches; the stripped value does (Orly L-3).
            register_secret(value.strip())


def _scrub_arg(value: object) -> object:
    # A string is scrubbed. A number, None or bool can carry no secret and must keep its type
    # (`%d` formats it). Anything else is scrubbed through its str() only when that str carries
    # a secret, since replacing it with a string is the only way to keep the secret out.
    if isinstance(value, str):
        return scrub(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    try:
        text = str(value)
    except Exception:  # an object whose __str__ raises must not crash logging
        return value
    cleaned = scrub(text)
    return value if cleaned == text else cleaned


def _scrub_record(record: logging.LogRecord) -> None:
    # The message and its args are scrubbed IN PLACE, keeping args' shape. Collapsing the record
    # to a pre-formatted message (args = None) broke every formatter that reads args itself:
    # uvicorn's AccessFormatter unpacks `(client_addr, method, full_path, http_version,
    # status_code) = recordcopy.args`, so each request logged "--- Logging error ---" and lost its
    # access line (v0.9.96 cold review). A secret split ACROSS msg and an arg is not a shape any
    # call site uses; each part is scrubbed on its own.
    if isinstance(record.msg, str):
        record.msg = scrub(record.msg)
    args = record.args
    if isinstance(args, tuple):
        record.args = tuple(_scrub_arg(a) for a in args)
    elif isinstance(args, dict):
        record.args = {k: _scrub_arg(v) for k, v in args.items()}
    if record.exc_info:
        if not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        record.exc_info = None
    if record.exc_text:
        record.exc_text = scrub(record.exc_text)
    if record.stack_info:
        record.stack_info = scrub(record.stack_info)


def install() -> None:
    """Wrap the process's LogRecord factory and register the environment's secrets. Idempotent."""
    global _installed
    register_environment()
    with _lock:
        if _installed:
            return
        _installed = True
    base = logging.getLogRecordFactory()

    def factory(*args: Any, **kwargs: Any) -> logging.LogRecord:
        record = base(*args, **kwargs)
        _scrub_record(record)
        return record

    logging.setLogRecordFactory(factory)
