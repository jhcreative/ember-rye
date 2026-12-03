"""Two cheap test follow-ups from Orly's S2-AUTH-min review.

These are the two ~10-minute additions Orly named in the review's "Test
coverage gaps" section. Both pin structural invariants that the AUTH-min
shipped on. Drift on either re-introduces a bug Orly closed at sign-off.

  1. `_DUMMY_HASH` work-factor — must equal BCRYPT_WORK_FACTOR.
     Reason: the timing-side-channel defense (T-I5) lives in the bcrypt
     KDF cost. If a future change drops the dummy hash to cost 4 to "speed
     up tests" (Orly: "it has happened in the wild"), the no-such-email
     path returns ~10× faster than the bad-password path and the timing
     channel reopens. Reading the cost factor out of the encoded hash
     prefix is a one-liner; no statistical timing assertion needed.

  2. `set_session_cookie` Secure flag — production code path emits
     `Secure;` on the Set-Cookie header.
     Reason: the existing route-level test fixture patches `secure=True`
     off because httpx's transport is HTTP, so the production-secure path
     is not exercised by the existing tests. We assert it directly here
     against the unpatched function — a unit test, not an end-to-end one.

Refs: docs/security/reviews/S2-AUTH-min-review.md (Test coverage gaps).
"""

from __future__ import annotations

import os

# AUTH-min has env-fail-fast at module load (main.py invokes get_settings()
# at import time). The cheap pinning tests below import only `core.auth` —
# they do NOT import `main` — so the env-var setup the other test files
# need is not required here. Keeping the env-setup minimal documents that
# fact (these tests don't need an app to test the security primitive).
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "test-secret-at-least-32-characters-long-x")
os.environ.setdefault("ADMIN_EMAIL", "admin@example.test")
os.environ.setdefault("ADMIN_PASSWORD_HASH", "$2b$12$" + "placeholder" * 5)

from fastapi import Response

from core.auth import (
    _DUMMY_HASH,
    BCRYPT_WORK_FACTOR,
    SESSION_COOKIE_NAME,
    set_session_cookie,
)

# ---- Orly follow-up #1 — _DUMMY_HASH cost factor ---------------------------


def test_dummy_hash_uses_configured_work_factor() -> None:
    """T-I5 pin — the dummy-verify path must burn the same KDF cost as the real path.

    bcrypt's encoded hash format is `$2b$<cost>$<22-byte-salt><31-byte-digest>`.
    Splitting on `$` produces ['', '2b', '<cost>', '<salt+digest>']. We read
    index 2 to get the cost factor. If a future change generates _DUMMY_HASH
    at a different cost than BCRYPT_WORK_FACTOR, the no-such-email login
    path will be measurably faster than the bad-password path — reopening
    the email-enumeration timing channel that the dummy hash exists to close.

    This is a structural invariant test, not a statistical timing test:
    statistical timing tests in CI are flaky (Orly explicitly does not want
    them). The structural assertion is the right level — fail-loud on drift,
    no flakiness.
    """
    parts = _DUMMY_HASH.split(b"$")
    # ['', '2b', '<cost>', '<rest>'] — bcrypt's standard layout.
    assert len(parts) == 4, f"unexpected bcrypt encoding shape: {_DUMMY_HASH!r}"
    cost = int(parts[2])
    assert cost == BCRYPT_WORK_FACTOR, (
        f"_DUMMY_HASH cost={cost} but BCRYPT_WORK_FACTOR={BCRYPT_WORK_FACTOR} — "
        "T-I5 timing-channel defense is broken."
    )


# ---- Orly follow-up #2 — set_session_cookie emits Secure; in production ----


def test_set_session_cookie_emits_secure_flag_in_production_path() -> None:
    """Direct unit test on the production code path of set_session_cookie.

    The httpx integration tests patch `secure=True` off because the test
    transport is HTTP. That patch has been hiding the production code path
    from test coverage. Here we call the unpatched function directly and
    inspect the `Set-Cookie` header it emits.

    What we assert: the header contains `Secure;` (case-insensitive). What
    we don't assert: full cookie attribute parse — Starlette's cookie
    serializer is a dependency we trust to put the right separators around
    the right tokens. The test fails if and only if `secure=True` does not
    cause `Secure` to be written.
    """
    response = Response()
    set_session_cookie(response, "test-jwt-value", secure=True)

    set_cookie_headers = response.headers.getlist("set-cookie")
    matching = [h for h in set_cookie_headers if h.startswith(f"{SESSION_COOKIE_NAME}=")]
    assert matching, "set_session_cookie did not emit a Set-Cookie header"
    # Case-insensitive on the attribute name. RFC 6265 lets `Secure` be any case;
    # in practice browsers and Starlette emit it title-case, but we don't pin that.
    assert "secure" in matching[0].lower(), (
        f"Secure flag missing from production-path Set-Cookie: {matching[0]!r}"
    )


def test_set_session_cookie_omits_secure_flag_when_disabled() -> None:
    """Negative companion — when `secure=False`, the flag is absent.

    Pins the parameter's behavior so a future "always Secure regardless of
    arg" refactor (well-intentioned but breaks the http-test transport) is
    caught explicitly rather than via mysterious cookie-jar misbehavior in
    the integration tests.
    """
    response = Response()
    set_session_cookie(response, "test-jwt-value", secure=False)

    set_cookie_headers = response.headers.getlist("set-cookie")
    matching = [h for h in set_cookie_headers if h.startswith(f"{SESSION_COOKIE_NAME}=")]
    assert matching, "set_session_cookie did not emit a Set-Cookie header"
    assert "secure" not in matching[0].lower(), (
        f"Secure flag present despite secure=False: {matching[0]!r}"
    )
