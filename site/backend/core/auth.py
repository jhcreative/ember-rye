"""JWT + password handling for human authentication.

This module is one of three security-critical files in the backend (the
others being core/keys.py for API keys and core/policy.py for content-policy
enforcement). Per the pedagogical-comments standard, every public function
below carries a narrative explaining (a) what it does, (b) why this algorithm
was chosen, (c) what threat it defends against, and (d) what would break if
the defense were removed or weakened. Threat IDs reference docs/security/threat-model.md.

S1-04 shipped these as STUBS. S2-AUTH-min filled the implementations for the
single-admin login gate. ADR-0026 pulls forward the `users` table slice of
AUTH-full (real multi-user accounts + self-serve password reset) ahead of its
originally scheduled phase — the Bluehost WordPress migrations bring real
client-role end users who need self-serve reset. Refresh tokens and per-device
lockout remain deferred; this file's scope grew by exactly the `users` table
and nothing else.

----- Library choices, fixed by ADR-0001 -----

JWT encode/decode → PyJWT (NOT python-jose).
    Why: python-jose has a multi-year history of CVEs (improper signature
    verification, padding oracles, type confusion) and a slow CVE-response
    cadence. Auth is the path of most attacker pressure; we cannot afford to
    sit N months behind a fix. PyJWT is narrowly scoped (just JWT — no JWE,
    JWK, JWS), actively maintained, and aligned with the wider Python
    community. If we ever need OAuth, we add Authlib then; we don't pre-pay
    for that surface area today.

Password hashing → bcrypt directly (NOT via passlib).
    Why bcrypt: it is a deliberately slow KDF — each verify call burns
    ~50–100ms of CPU at work_factor=12. That slowness is the defense: human
    passwords are low-entropy by definition (people pick weak passwords),
    so the slow KDF is what makes offline brute-force on a leaked
    `users.password_hash` table economically infeasible.
    Why direct (not passlib): passlib is a wrapper around bcrypt with no
    functional benefit for our usage; one fewer dependency, one less
    maintenance vector. "Hand-rolled over hacked."

NEVER use bcrypt for API keys. See core/keys.py — wrong tool, T-D2 amplification.
"""

from __future__ import annotations

import re
import time
from typing import Any

import bcrypt
import jwt
from fastapi import Depends, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import get_settings
from core.db import get_session
from core.errors import AppError
from core.kdf_pool import run_kdf
from core.sessions import session_valid
from models import User

# Bound at import so ruff B008 (function call in argument default) does not fire
# on require_user's signature. FastAPI evaluates the dep on every request.
_SESSION_DEP = Depends(get_session, scope="function")

# Module-level constants — fixed by Round 4 / ADR-0001.
# Keeping them here makes the choice visible to every reader of this file.
JWT_ALGORITHM = "HS256"  # HMAC-SHA256, symmetric secret. Sufficient for single-tenant token issuer.
# 25 min (John, 2026-08-04 — "lets extend session by 10 minutes"). Was 15.
#
# THIS IS A SECURITY-RELEVANT NUMBER, not a comfort setting: it is the window in which a stolen
# session cookie is usable, which is the whole point of the T-S1 mitigation it was chosen for.
# Raising it by two thirds widens that window by the same proportion.
#
# It is raised anyway because the 15-minute window was failing its other job. An editor mid-pass
# was being logged out between one edit and the next, and the gated tabs did not all say so —
# the Commerce and Site tabs rendered as if signed in and only a module panel admitted the 401
# (fixed the same day). A session length that makes the product feel broken gets worked around,
# and a worked-around control protects nothing.
#
# John's call, taken with the security review he named as the gate: "just do it, we'll have full
# security review before merging this." Orly owns the final number and BP-6 owns the merge.
JWT_EXPIRY_SECONDS = 25 * 60
BCRYPT_WORK_FACTOR = 12  # OWASP cheat-sheet baseline; revisited on cadence.

SESSION_COOKIE_NAME = "tailor_session"

# ---- Role tiers (ADR-0027) -------------------------------------------------
#
# The four-tier hierarchy's role SETS, named once and consumed by every gate that
# needs them: the `require_*` dependencies below, and `core/content_privilege.py`
# (SEC-01 — the raw-code-buffer gate). Before SEC-01 these sets were inline tuples
# in each dependency; a second consumer made that a DRY violation with teeth (PQ-4)
# — two copies of "who is editor-tier" can drift, and a drift in a security set is
# a privilege bug that no type checker catches.
#
# These are CONTENT/PRIVILEGE sets, not an ordered ladder: `/ops`-exclusivity and
# user management deliberately do NOT follow the superset rule (see ADR-0027's
# table). Do not collapse them into a single ranking.
ROLES_AGENCY_TIER = frozenset({"agency"})
ROLES_ACCOUNT_MANAGER_TIER = frozenset({"agency", "admin"})
ROLES_EDITOR_TIER = frozenset({"agency", "admin", "editor"})

# Companion cookie (ADR-0018 / FORMS-01): a READABLE (non-HttpOnly) sibling
# carrying ONLY the session's expiry as epoch-millis — never the token. The
# client's sliding-session machine reads it to know where it is in the cycle
# (the HttpOnly session cookie is unreadable by design, C-7). A timestamp has no
# security value, so exposing it to JS is safe; the JWT stays HttpOnly.
SESSION_EXPIRES_COOKIE_NAME = "tailor_session_expires"

# Bcrypt's plaintext upper bound. Bytes beyond this are silently truncated by the
# algorithm — we reject up front to avoid the truncation surprise (and the trivial
# DoS of a 10 MB "password" body). Documented in hash_password / verify_password.
MAX_PASSWORD_BYTES = 72

# The strength floor for a NEWLY CHOSEN password, in characters (NIST SP 800-63B
# §5.1.1.1). It lives HERE, as one named constant, because it was previously
# written as a bare `8` in `schemas/auth.py` and again as a bare `8` in the React
# reset form, with nothing to notice if the two drifted (BACKLOG-0001). The client
# mirror is `app/lib/password-policy.ts`, and `scaffold/tests/password-policy.test.js`
# fails the build if the two numbers stop agreeing.
#
# Note what this floor is NOT: it is not a strength guarantee. 800-63B pairs a low
# floor with breach screening (core/password_screening.py) precisely because length
# alone says nothing: the breached password the screening tests use (`_BREACHED` in
# tests/test_password_screening.py) clears this bar by five characters.
MIN_PASSWORD_LENGTH = 8

# The COMPOSITION classes a newly chosen password must contain (John, 2026-08-08).
#
# A DELIBERATE DEPARTURE FROM NIST SP 800-63B, recorded rather than quietly taken. That
# standard — cited three lines above as the reason the floor is 8 — says in the same
# section that verifiers "SHOULD NOT impose other composition rules", on the evidence that
# they push people toward predictable shapes (`Password1!` satisfies all four of these and
# is in every breach corpus ever published). John's call, for a product whose operators are
# small-business owners meeting an expectation set by every other admin they use.
#
# WHAT MAKES IT DEFENSIBLE HERE: composition is an ADDITIONAL hurdle, never a substitute.
# Breach screening still runs and still refuses `Password1!`, so the failure mode the
# standard warns about — a rule that manufactures guessable passwords — is caught by the
# control that actually measures guessability. Order matters and is asserted by test:
# composition is checked BEFORE the network call to the breach corpus, because a password
# that cannot pass at all should not cost a round trip.
#
# ONE DEFINITION, both sides. `app/lib/password-policy.ts` mirrors these four classes and
# `scaffold/tests/password-policy.test.js` fails the build if the two lists diverge —
# the same mechanism BACKLOG-0001 built for the length floor, extended to composition.
PASSWORD_CLASSES: tuple[tuple[str, str], ...] = (
    ("upper", r"[A-Z]"),
    ("lower", r"[a-z]"),
    ("digit", r"[0-9]"),
    # Everything that is not a letter, a digit, or whitespace. Defined by EXCLUSION on
    # purpose: an allow-list of punctuation would refuse the one symbol a person's keyboard
    # makes easiest, which is how a rule teaches someone to pick a worse password.
    ("symbol", r"[^A-Za-z0-9\s]"),
)


def missing_password_classes(plaintext: str) -> list[str]:
    """Which of PASSWORD_CLASSES the plaintext does NOT contain, in declared order.

    Returns the names, not a bool, so the caller can tell the person WHICH rule they
    missed. "Invalid password" sends someone back to guess at a rule they cannot see —
    the same defect PASSWORD_TOO_LONG was created to fix (DOD-5, PQ-5).

    Whitespace is neither required nor forbidden: a space is a legitimate character in a
    passphrase and is simply not one of the four classes.
    """
    return [name for name, pattern in PASSWORD_CLASSES if not re.search(pattern, plaintext)]


# A pre-computed bcrypt hash of an unguessable string, used by verify_password to
# burn the same KDF cost on the unknown-email path that the known-email path
# burns. See verify_password's pedagogical comment for why this is mandatory.
# It is computed once at module load — bcrypt KDF is the cost we want to amortize
# elsewhere, not on every wrong-email login attempt.
_DUMMY_HASH = bcrypt.hashpw(b"unused-but-real-shape", bcrypt.gensalt(BCRYPT_WORK_FACTOR))


def encode_jwt(claims: dict[str, Any], secret: str) -> str:
    """Sign a JWT with HMAC-SHA256.

    What this does: produces a signed JWT carrying the given claims, with `exp`
    set to JWT_EXPIRY_SECONDS from now and `iat` set to now. The signature is
    what proves the token came from us; without it, anyone could forge a claim
    that they're an `agency` role.

    Why this exists / what threat it preserves: T-S1 (stolen JWT cookie) and
    T-E1 (RBAC bypass). The token's signed claims are the only thing standing
    between an unauth visitor and `/ops` access — if the signature is bypassed,
    T-E1 falls.

    What would break if removed/weakened: using `none` as the algorithm (the
    classic JWT vulnerability) would let an attacker forge tokens with arbitrary
    claims. Using a short or shared secret would let an offline attacker brute
    a valid signature. JWT_ALGORITHM is hardcoded here — never accept the
    algorithm from the token header on decode (the python-jose CVE story).

    Non-obvious constraints: `secret` must be the same instance-bound JWT_SECRET
    that was used to issue the token. Rotating it invalidates all in-flight
    sessions, which is the intended behavior — rotation is a security action.

    Caller responsibility: pass `sub` (subject) in `claims`. We add `iat` and
    `exp` here so the expiry rule lives in one place.
    """
    now = int(time.time())
    payload: dict[str, Any] = {
        **claims,
        "iat": now,
        "exp": now + JWT_EXPIRY_SECONDS,
    }
    return jwt.encode(payload, secret, algorithm=JWT_ALGORITHM)


def decode_jwt(token: str, secret: str) -> dict[str, Any]:
    """Verify and decode a JWT.

    What this does: validates signature with the given secret, validates `exp`
    has not passed, and returns the claims dict. Raises `jwt.PyJWTError` (or
    a subclass) on any failure — the caller maps that to a 401.

    Why this exists / what threat it preserves: T-S1 (stolen JWT cookie). The
    signature check is the cookie's authenticity proof. The `exp` check is the
    15-minute window that bounds a stolen-cookie compromise.

    What would break if removed/weakened: skipping signature validation
    accepts any forged token. Skipping `exp` validation makes stolen tokens
    immortal — a single XSS or malware exfil becomes permanent account access.

    Non-obvious constraints: PyJWT requires the algorithm to be passed
    explicitly to `jwt.decode(...)` via `algorithms=[JWT_ALGORITHM]`. NEVER
    read the algorithm from the token header — that's the python-jose
    vulnerability class (alg=none, alg confusion). The `algorithms` parameter
    is the allowlist; anything else is rejected. PyJWT also defaults to
    requiring `exp` to be present and not-yet-passed when a value is supplied,
    which is what we want.
    """
    decoded: dict[str, Any] = jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
    return decoded


def hash_password(plaintext: str) -> str:
    """bcrypt-hash a password for storage in users.password_hash (or .env, for AUTH-min).

    What this does: generates a fresh salt and hashes `plaintext` with bcrypt
    at BCRYPT_WORK_FACTOR. Returns the encoded `$2b$...` string that includes
    salt + cost + hash.

    Why this exists / what threat it preserves: defense-in-depth against a
    `users` table leak. If the database is ever exfiltrated, the slow KDF
    (50–100ms per guess at cost 12) makes offline brute force economically
    infeasible against any password that isn't on a top-1000 list. For
    AUTH-min the hash lives in `.env` instead of a DB row, but the same
    guarantee holds — a leaked .env file is a leaked hash, not a leaked
    plaintext, and the slow KDF still costs the attacker.

    What would break if removed/weakened: storing plaintext or fast-hashed
    passwords (md5, sha1, sha256 alone) means a stolen DB equals stolen
    accounts. A too-low work factor (e.g., 4) makes GPU brute force cheap.

    Non-obvious constraints: bcrypt has a 72-byte plaintext limit — bytes
    beyond that are silently truncated. We reject up front to avoid the
    truncation surprise. Per-call cost grows exponentially with work factor;
    tune via benchmark on the production CPU, not the dev laptop.
    """
    encoded = plaintext.encode("utf-8")
    if len(encoded) > MAX_PASSWORD_BYTES:
        raise ValueError(f"password exceeds bcrypt's {MAX_PASSWORD_BYTES}-byte limit")
    return bcrypt.hashpw(encoded, bcrypt.gensalt(BCRYPT_WORK_FACTOR)).decode("ascii")


def verify_password(plaintext: str, password_hash: str) -> bool:
    """Constant-time-ish bcrypt verify of a login password.

    What this does: bcrypt re-hashes `plaintext` with the salt+cost embedded
    in `password_hash` and compares. Returns True on match. The comparison
    bcrypt itself performs is constant-time over the digest length; the
    timing of the function as a whole is dominated by the KDF cost, which
    is what kills the timing side-channel.

    Why this exists / what threat it preserves: T-I5 (email enumeration via
    timing). bcrypt verify timing is dominated by the KDF cost, not by the
    comparison, so success and failure take roughly equal time. Combined with
    the identical INVALID_CREDENTIALS error code on both unknown-email and
    wrong-password paths, an attacker cannot distinguish "no such user" from
    "wrong password" — closing the enumeration channel.

    What would break if removed/weakened: an early-exit string compare leaks
    timing; a different error code per failure mode leaks user existence. Both
    are documented bug classes that have shipped in the wild many times.

    Non-obvious constraints: when an unknown email is submitted, the login
    endpoint must STILL run a bcrypt verify against a dummy hash. Otherwise
    the no-user path returns instantly (no KDF cost) and the user-exists path
    takes 50ms — blowing the timing-side-channel defense wide open. See
    `verify_admin_credentials` below — that's where the dummy-verify lives,
    and it's the function the login route calls.
    """
    encoded = plaintext.encode("utf-8")
    # This DOES truncate to MAX_PASSWORD_BYTES, and the comment that used to sit
    # here said the opposite — that truncating "would defeat itself" and that an
    # over-long password "cannot match" (corrected 2026-08-06, BACKLOG-0001). The
    # slice was always there; only the prose was wrong, which is the more dangerous
    # half to leave standing, because the next reader trusts it.
    #
    # Truncating here is correct, and harmless, for one reason: `hash_password`
    # REFUSES a plaintext over 72 bytes, so no hash on file was ever made from a
    # longer input. The slice therefore only bounds what we feed the KDF — it
    # cannot make a wrong password match a right one. It also caps the KDF's work
    # on a hostile 10 MB "password" body, which is why it is a slice and not a
    # rejection: a login must not leak, via a distinct error, that the submitted
    # value was merely too long (T-I5 — every login failure looks the same).
    #
    # The residual: a password of EXACTLY 72 bytes also authenticates with any
    # longer string sharing that prefix. Reachable only by a user whose password is
    # at the byte ceiling, and it grants nothing to an attacker who does not
    # already know those 72 bytes. Logged rather than fixed — rejecting instead
    # would reopen the enumeration channel described above.
    try:
        return bool(bcrypt.checkpw(encoded[:MAX_PASSWORD_BYTES], password_hash.encode("ascii")))
    except (ValueError, TypeError):
        # Malformed hash on the right side. Treat as "not a match" — the
        # admin's .env has a bad value, log it via an exception monitoring
        # path (caller's job) but do not 500 to the attacker.
        return False


async def verify_password_async(plaintext: str, password_hash: str) -> bool:
    """`verify_password`, run on the bcrypt pool so the event loop keeps serving (BACKLOG-0529).

    The form every request handler uses. Same contract as the sync function it wraps: True on a
    match, False on a mismatch or a malformed hash, the 72-byte slice unchanged. The await lasts the
    KDF plus any wait for one of the `BCRYPT_CONCURRENCY` workers (`core/kdf_pool.py`), so equal
    work still takes equal time on the unknown-user and known-user paths (T-I5). Raises AppError
    RATE_LIMITED (429) when `BCRYPT_MAX_PENDING` jobs are already pending.

    A caller holding a DB session ends its transaction BEFORE awaiting this (BACKLOG-0243's "end
    the read before you wait"): a request parked here must not pin a pooled connection.
    """
    return await run_kdf(verify_password, plaintext, password_hash)


async def hash_password_async(plaintext: str) -> str:
    """`hash_password`, run on the bcrypt pool (BACKLOG-0529).

    Raises the same ValueError as `hash_password` over 72 bytes, and AppError RATE_LIMITED (429)
    when the queue is full, as `verify_password_async` does.
    """
    return await run_kdf(hash_password, plaintext)


async def authenticate_user(email: str, password: str, session: AsyncSession) -> User | None:
    """Single-call check used by the login route (ADR-0026 — replaces
    `verify_admin_credentials` now that real accounts exist in `users`).

    What this does: looks up `User` by lowercased email and, iff found, runs a
    bcrypt verify of `password` against its `password_hash`. Returns the `User`
    on success, `None` on any failure (unknown email OR wrong password — the
    caller must not distinguish the two in its response, T-I5).

    Why this exists in this module (not the route): the dummy-verify trick is
    a security primitive, not a route concern. If a future caller adds another
    login endpoint, they should reuse this — not re-derive the dummy-verify
    pattern (and forget half of it). Hand-rolled-over-hacked keeps the rule in
    one place.

    Timing-side-channel defense (T-I5), unchanged from AUTH-min: we ALWAYS run
    a bcrypt verify, even when no user matches the email. An unknown-email
    query that returned instantly (no KDF cost) while a known-email query took
    ~50–100ms would let an attacker distinguish the two by timing alone — the
    classic enumeration side-channel. `_DUMMY_HASH` exists purely to burn that
    same cost on the unknown-email path.

    Commits the caller's session before the bcrypt wait (BACKLOG-0529, BACKLOG-0243's "end the
    read before you wait"). The KDF can queue behind others on the bcrypt pool, and an open
    transaction would pin a pooled DB connection for that whole wait: ~15 queued logins would
    hold the pool while every DB-backed page timed out. The commit ends the lookup's read; nothing
    is pending at that point. It relies on `expire_on_commit=False` (core/db.py), which keeps the
    returned `User` loaded; a caller must not hand this function a session with writes it does
    not mean to commit. It may also raise AppError RATE_LIMITED (429) when the bcrypt queue is
    full; that refusal is the same for every email (T-I5).

    Email comparison: case-insensitive, lowercased on both sides. No RFC-5321
    normalization beyond that — consistent with the AUTH-min precedent, and
    `User.email` is stored lowercased at creation (see `core.bootstrap`).

    ADR-0027: `password_hash` can be NULL — an `inactive` account (provisioned
    by an admin/agency, not yet activated via password-reset) has no password
    to check against. Treated EXACTLY like "no matching user": same dummy-hash
    timing burn, same `None` return, same uniform `INVALID_CREDENTIALS` at the
    route. Never a distinct error — "this account exists but has no password
    yet" is itself an enumeration leak (T-I5). The only sanctioned path into
    such an account is the self-serve reset flow, not a hint on the login form.
    """
    email_norm = email.strip().lower()
    result = await session.execute(select(User).where(User.email == email_norm))
    user = result.scalar_one_or_none()
    stored_hash = user.password_hash if user is not None else None
    # End the read before you wait (BACKLOG-0243, 0529). The KDF may queue behind others on the
    # bcrypt pool; a transaction left open here would pin a pooled connection for that whole wait,
    # and ~15 queued logins would hold the pool while every page timed out. Commit, not rollback:
    # a rollback expires `user`, while commit under the app's `expire_on_commit=False`
    # (core/db.py) keeps it loaded for the caller. Nothing has been written at this point; the
    # caller's next statement opens a fresh transaction.
    await session.commit()

    if stored_hash is None:
        # No row, or a row with no password set yet — burn the same KDF cost
        # either way (T-I5). Do NOT branch on which case this is beyond here. Both
        # branches await the same pool (BACKLOG-0529), so both queue the same way.
        await verify_password_async(password, _DUMMY_HASH.decode("ascii"))
        return None

    if not await verify_password_async(password, stored_hash):
        return None
    return user


def set_session_cookie(response: Response, jwt_token: str, *, secure: bool | None = None) -> None:
    """Attach the auth cookie with the security flags T-S1 / T-S4 require.

    What this does: sets `Set-Cookie` on `response` with the issued JWT, plus
    the four flags that make a session cookie safe in a browser context.

    Why this exists / what threat it preserves:
      - `httponly=True` → JS cannot read the cookie (T-S1, kills XSS exfil).
      - `secure=True` → cookie sent only over TLS (T-S1, prevents clear-text leak).
      - `samesite="strict"` → browser refuses to send cookie cross-origin
        (T-S4, kills CSRF as a vector).
      - `max_age=JWT_EXPIRY_SECONDS` → browser deletes the cookie at expiry
        (defense-in-depth against the `exp` check).

    What would break if removed/weakened: dropping httponly turns any XSS
    into a session theft. Dropping secure leaks the cookie on any HTTP
    redirect or downgrade. Dropping samesite re-opens CSRF. These flags are
    not optional.

    Non-obvious constraints: `secure=True` will silently fail to set the
    cookie when serving over HTTP in dev — the dev environment must run TLS
    or this defense is invisible during local testing. The `secure` parameter
    is exposed so the test suite can flip it off; production code never does.
    Document in the runbook.

    SameSite=Strict (not Lax) is deliberate. /workbench and /ops are internal
    admin surfaces — never linked from third parties — so the slightly worse
    UX on cross-site navigation is irrelevant, and Strict gives the strongest
    CSRF defense (T-S4 in the threat model). Round-trip with Orly if a future
    requirement makes Strict untenable.
    """
    # Default the Secure flag from settings (True in prod; local HTTP dev sets it
    # False so the browser will actually store the cookie). An explicit arg (the
    # test suite) still wins.
    if secure is None:
        secure = get_settings().SESSION_COOKIE_SECURE
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=jwt_token,
        max_age=JWT_EXPIRY_SECONDS,
        path="/",
        secure=secure,
        httponly=True,
        samesite="strict",
    )
    # Readable companion — expiry as epoch-millis, for the client clock. NOT
    # HttpOnly (the client must read it); same security flags otherwise. It
    # carries no token, so JS-readability is harmless (C-7 holds).
    expires_ms = int((time.time() + JWT_EXPIRY_SECONDS) * 1000)
    response.set_cookie(
        key=SESSION_EXPIRES_COOKIE_NAME,
        value=str(expires_ms),
        max_age=JWT_EXPIRY_SECONDS,
        path="/",
        secure=secure,
        httponly=False,
        samesite="strict",
    )


def clear_session_cookie(response: Response, *, secure: bool | None = None) -> None:
    """Tell the browser to drop the session cookie.

    What this does: sets `Set-Cookie` with the same name + path + security
    flags as the live cookie, but with an empty value and Max-Age=0 — the
    standard "delete cookie" idiom.

    Why this matters: a logout that doesn't carry the same security flags
    won't match the original cookie in some browser implementations (the
    cookie keying considers attributes), and the cookie sticks around. Also
    matching httponly+secure+samesite avoids CSP / browser warnings.

    No-op friendly: idempotent — works whether the caller had a cookie or
    not. The browser silently discards a delete instruction for a cookie it
    doesn't have.
    """
    # Match the live cookie's Secure flag (settings-driven) so the delete keys
    # to the same cookie and actually sticks.
    if secure is None:
        secure = get_settings().SESSION_COOKIE_SECURE
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value="",
        max_age=0,
        path="/",
        secure=secure,
        httponly=True,
        samesite="strict",
    )
    # Clear the readable companion too (matching attributes so the delete sticks).
    response.set_cookie(
        key=SESSION_EXPIRES_COOKIE_NAME,
        value="",
        max_age=0,
        path="/",
        secure=secure,
        httponly=False,
        samesite="strict",
    )


async def require_user(
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> dict[str, Any]:
    """FastAPI dependency — verify the session cookie AND its rotation state, or 401.

    RENAMED from `require_admin` (ADR-0026): this dependency gates no role; it
    checks for a valid current session, so the old name overclaimed. It does
    READ the role: the claims it returns carry the role the account holds now,
    not the one minted into the token (BACKLOG-0218, below). Role gates wrap it:
    `require_editor`, `require_account_manager` and `require_agency` (ADR-0027),
    plus the per-object checks in `routers/users.py` and `routers/pages.py`.
    Every call site that needs "authenticated, any role" uses this directly.

    Use:
        @router.get("/api/workbench/whatever")
        async def editor_endpoint(claims: dict = Depends(require_user)):
            ...

    What this does: pulls `tailor_session` from the request cookies, verifies the
    JWT against JWT_SECRET, THEN confirms the token's `jti` is that user's current
    session token (stateful rotation, ADR-0018). On any failure — no cookie,
    expired, tampered, wrong secret, malformed, OR a structurally-valid but
    SUPERSEDED token (rotated out by a later login/renew) — raises
    AppError("UNAUTHENTICATED", 401) with the registry's canonical message and no
    further information. The 401 is uniform across every mode so an attacker
    probing the gate learns nothing about WHICH check failed (T-I5/T-S1).

    Why the jti check exists / what it defends: T-S1 (stolen JWT cookie). A
    captured cookie verifies cryptographically until its 15-min `exp`; the jti
    check makes it die the instant the legitimate user renews — the rotated-out
    jti is no longer `current_jti`, so this gate rejects it. Without the check,
    "renew rotates the cookie" would be cosmetic (both old and new tokens would
    pass). See core/sessions.py for the store + the grace window.

    Why async + a DB session now (was stateless): the rotation guarantee is
    inherently stateful — "old cookie dies on renew" requires server-side
    knowledge of which jti is current. One indexed PK lookup per authenticated
    request — cheap regardless of how many users exist (ADR-0018).

    What would break if removed/weakened: dropping the jti check reopens
    indefinite stolen-cookie validity within `exp`; treating a missing cookie as
    anonymous-allowed turns a protected route public. We raise (not return
    Optional) so a route that forgets the dependency simply isn't an attack path.
    """
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        # No `message` override — registry default keeps the envelope identical
        # to the failure raises below. T-I5/T-S1 require the modes indistinguishable.
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)
    settings = get_settings()
    try:
        claims = decode_jwt(token, settings.JWT_SECRET)
    except jwt.PyJWTError as exc:
        # Uniform 401 — never surface "expired" vs "bad signature". `from exc`
        # keeps the chained exception in server logs; the client sees only the
        # canonical body.
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED) from exc
    # Stateful rotation gate. A token without a `jti`, or whose jti is not this
    # user's current session token (nor its predecessor within the grace
    # window), is rejected with the SAME uniform 401 — a superseded cookie is
    # indistinguishable from a forged one to the caller.
    sub = claims.get("sub")
    jti = claims.get("jti")
    if (
        not isinstance(sub, str)
        or not isinstance(jti, str)
        or not await session_valid(session, sub, jti, settings.SESSION_RENEW_GRACE_SECONDS)
    ):
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)
    # ABSOLUTE SESSION LIFETIME (Orly, merge gate 2026-08-04). `sst` — session start
    # time — is stamped at LOGIN and copied UNCHANGED through every rotation, so it
    # measures the whole session rather than the current token.
    #
    # What it defends, and why the other controls do not: `exp` bounds ONE token, and
    # renew mints a fresh one for anybody holding a currently-valid cookie. So a stolen
    # cookie was renewable forever — the thief simply keeps renewing, and because
    # rotation demotes the old jti, each renewal LOGS THE REAL USER OUT rather than
    # alerting anyone.
    # The jti gate does not help here either: after the thief renews, the attacker's
    # jti IS the current one. Nothing in the sliding design has an upper bound; this is
    # that bound.
    #
    # ENFORCED ON EVERY REQUEST, not only at renew. Checking it at renew alone would
    # leave the last-issued token good for a further full window past the ceiling, and
    # would mean the ceiling depends on the client bothering to call renew.
    #
    # A TOKEN WITH NO `sst` IS REJECTED. It can only be a cookie issued before this
    # control existed, and treating "claim absent" as "no limit" is exactly the
    # fail-open that makes a control decorative. The cost is one re-login at deploy.
    # Uniform 401 like every other failure here — the caller learns nothing about
    # WHICH check failed (T-I5/T-S1).
    sst = claims.get("sst")
    if not isinstance(sst, int) or isinstance(sst, bool):
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)
    if int(time.time()) - sst >= settings.SESSION_ABSOLUTE_MAX_SECONDS:
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)
    # THE ACCOUNT MUST STILL EXIST, AND ITS ROLE IS READ FROM IT (BACKLOG-0218, Orly O-4 / T-1).
    #
    # What this does: one indexed lookup (`users.email` is UNIQUE) for the session's
    # subject. No row → the same uniform 401 as every check above. A row → the claims
    # this dependency returns carry the role the ACCOUNT holds now, not the role the
    # token was minted with.
    #
    # Why: the `role` claim is a snapshot taken at login, and `renew` used to copy it
    # forward unchanged. So a deleted account kept a working session, and a demoted one
    # kept its OLD privileges, for up to SESSION_ABSOLUTE_MAX_SECONDS (12 h) — the
    # removal an operator believed was immediate was not. Since 0216 an `author` can put
    # bytes into storage, so "a removed author keeps uploading until tonight" was real.
    #
    # What it defends against: an operator removing or demoting a person (they left; a
    # credential leaked) while that person's cookie is live. Deleting the account also
    # deletes its `user_sessions` row (routers/users.py) — this lookup is the second,
    # independent wall: it holds for a row removed any other way (SQL, a restore), and it
    # is what makes a DEMOTION take effect, because nothing else rewrites a live token.
    #
    # Every role gate (`require_editor`, `require_agency`, the per-field content
    # privilege, page ownership) reads `claims["role"]` from THIS return value, so fixing
    # it here fixes all of them — and `renew` re-issues whatever role this returns, so a
    # renewed cookie can never carry a role the account no longer has.
    current_role = (
        await session.execute(select(User.role).where(User.email == sub))
    ).scalar_one_or_none()
    if current_role is None:
        raise AppError("UNAUTHENTICATED", status=status.HTTP_401_UNAUTHORIZED)
    return {**claims, "role": current_role}


_REQUIRE_USER_DEP = Depends(require_user)  # bound at import — avoids ruff B008


async def require_agency(claims: dict[str, Any] = _REQUIRE_USER_DEP) -> dict[str, Any]:
    """FastAPI dependency — `require_user`, then 403 unless `role == "agency"`.

    What it checks today: `require_user` has proved a valid current session
    and replaced the token's `role` with the role the account holds NOW
    (BACKLOG-0218), so a demoted operator fails here on their next request,
    not at their next login. Then: strictly `role == "agency"`
    (`ROLES_AGENCY_TIER`), nobody else.

    Kept DELIBERATELY NARROW (ADR-0027): this is the JHC-operator-only tier.
    Do not reach for this when you mean "any content-editing role"
    (`require_editor`, below) or "any role that can manage other accounts"
    (`require_account_manager`, below). No route mounts it today: creating an
    `admin` account is agency-only through a per-object check inside
    `routers/users.py` (the route itself takes `require_account_manager`). It is
    here for the first `/ops`-only surface, and the tests hold its contract.

    Why 403, not 401: `require_user` already proved the caller is authenticated
    (a real, current session). A 403 here says "I know who you are; you may not
    do this" — the standard authenticated-but-forbidden distinction. Do not
    collapse this into the uniform 401 — that uniformity exists specifically for
    identity-probing (T-I5); role-gating an already-identified user is a
    different, non-enumerable signal (the caller already knows their own role).
    """
    role = claims.get("role")
    if role not in ROLES_AGENCY_TIER:
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)
    return claims


async def require_editor(claims: dict[str, Any] = _REQUIRE_USER_DEP) -> dict[str, Any]:
    """FastAPI dependency — `require_user`, then 403 unless role is agency/admin/editor.

    ADR-0027: the content/shared-asset-write tier. `agency`, `admin`, and
    `editor` all get full CRUD on every page and every shared asset (media,
    tags, site settings) — `author` does NOT, which is exactly why this
    dependency exists as distinct from `require_agency`: before this ADR,
    "can write content" and "is the agency operator" were the same set of one
    role; now they're not, and conflating them would either lock `editor` out
    of content work or accidentally hand `author` the same power.

    `routers/pages.py` is the ONE router that does NOT use this dependency for
    its write routes — `author` can write their OWN pages, so pages needs
    `require_user` plus a per-object ownership check, not a route-wide role
    gate that excludes `author` entirely. Every other content/shared-asset
    router (`media.py`, `tags.py`, `site_settings.py`, `integrations.py`) uses
    this dependency exactly where it used to use `require_agency`.

    SEC-01 addendum: `routers/pages.py` staying on `require_user` is still correct
    for the page ROW, but it is NOT correct for the page's raw-code buffers
    (`html`/`js`/`scss`) — those are editor-tier-or-above content that happened to
    ride the same request. That split is enforced per-FIELD by
    `core/content_privilege.py`, not by swapping this dependency onto the router.
    """
    role = claims.get("role")
    if role not in ROLES_EDITOR_TIER:
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)
    return claims


async def require_account_manager(claims: dict[str, Any] = _REQUIRE_USER_DEP) -> dict[str, Any]:
    """FastAPI dependency — `require_user`, then 403 unless role is agency/admin.

    ADR-0027: gates `POST`/`DELETE /api/users` (`routers/users.py`). `agency`
    and `admin` may manage accounts; `editor` and `author` may not, regardless
    of how much content access they have — user management is a distinct
    privilege from content access in this hierarchy, not a superset implied
    by "editor is trusted with everything." Passing this gate proves the
    caller MAY manage *some* accounts — it does NOT prove they may manage
    the SPECIFIC target account in a given request (an `admin` still cannot
    touch another `admin` or the `agency` account, and nobody can delete
    themselves through this path) — those are per-object checks inside
    `routers/users.py`, the same pattern `require_editor`/pages ownership uses.
    """
    role = claims.get("role")
    if role not in ROLES_ACCOUNT_MANAGER_TIER:
        raise AppError("FORBIDDEN", status=status.HTTP_403_FORBIDDEN)
    return claims


async def authenticated_claims_or_none(
    request: Request, session: AsyncSession
) -> dict[str, Any] | None:
    """Non-raising sibling of `require_user` — used by the *public* read routes.

    RENAMED from `authenticated_email_or_none` (ADR-0027): now returns the full
    claims dict (`sub` + `role`, not just `sub`) — `routers/pages.py`'s list
    route needs `role` too, to scope an `author`'s page list to their own rows.
    Every other call site that only cared about `sub` reads `claims["sub"]`
    exactly as before.

    Returns the JWT claims if the request carries a valid, CURRENT session
    cookie, else None. It NEVER raises — a missing, expired, tampered, OR
    superseded cookie resolves to None (an anonymous visitor).

    Why it exists: the page read endpoints are public, but an authenticated
    user must see `draft` pages (the editor lists/edits them through the
    same GET routes). Those routes need "is this an authenticated user, and
    if so what role?" WITHOUT becoming authenticated-only — `require_user`
    can't serve that (it 401s anon callers, breaking the public site). This
    is the read-side counterpart: it decides draft visibility (and, for
    `author`, list scoping), nothing more. NEVER use it to gate a write —
    writes stay on `require_user`/`require_editor`/`require_account_manager`.

    Why it takes `session` as a plain arg (not Depends): the call sites already
    hold a session (they read pages), and passing it keeps this a helper, not a
    dependency. ANONYMOUS visitors short-circuit on the missing-cookie check
    BELOW any DB work — the public path pays no session-store query (perf: the
    common case is no cookie at all).
    """
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    settings = get_settings()
    try:
        claims = decode_jwt(token, settings.JWT_SECRET)
    except jwt.PyJWTError:
        return None
    sub = claims.get("sub")
    jti = claims.get("jti")
    if not isinstance(sub, str) or not isinstance(jti, str):
        return None
    if not await session_valid(session, sub, jti, settings.SESSION_RENEW_GRACE_SECONDS):
        return None
    return claims
