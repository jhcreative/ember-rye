"""Shared admin test credentials — single source of truth for the AUTH-min hash.

Why this module exists (the trap it closes):

  `core.config.get_settings()` is `@lru_cache(maxsize=1)` and `main.py` calls
  it at module load — so the value of `ADMIN_PASSWORD_HASH` that wins is
  whatever is in `os.environ` at the moment `main` is first imported.

  The first test file pytest collects that imports `main` (transitively or
  directly) snapshots the env into the cached Settings. Any later
  `os.environ["ADMIN_PASSWORD_HASH"] = ...` write — even from a sibling
  test module's top-level code — is invisible to the running app.

  Before this module: `conftest.py` set a bcrypt-shaped placeholder via
  `setdefault`, conftest imported `main`, Settings cached the placeholder.
  Then `test_auth_min.py` (collected next) generated a real hash and assigned
  it to `os.environ` — too late. The login route compared the user-supplied
  password against the cached placeholder; bcrypt rejected; 401 instead of 200.

  Fix: generate the real bcrypt hash here, at this module's import time, and
  have BOTH `conftest.py` and `test_auth_min.py` import these constants. Then
  conftest's `setdefault` writes the real hash into `os.environ` before
  `main` is ever imported, and the cache snapshots the right value the first
  and only time.

The leading underscore in the filename keeps pytest's default discovery
(`test_*.py`) from collecting this as a test module.

Cost factor 4 keeps test setup snappy. Production uses 12 — see
`core/auth.BCRYPT_WORK_FACTOR`. The cost factor here is intentionally
decoupled from production: this hash exists only so the route can verify
a known plaintext during tests, not to defend against an attacker.
"""

from __future__ import annotations

import bcrypt

TEST_ADMIN_EMAIL = "admin@example.test"
TEST_ADMIN_PASSWORD = "correct-horse-battery-staple"
TEST_ADMIN_HASH = bcrypt.hashpw(
    TEST_ADMIN_PASSWORD.encode("utf-8"), bcrypt.gensalt(4)
).decode("ascii")
TEST_JWT_SECRET = "test-secret-at-least-32-characters-long-x"
