"""Auth endpoints — /api/auth/{login,renew,logout,password-reset,password-reset/accept}.

AUTH-min scope (S2-AUTH-min) + ADR-0018 sliding-session rotation:
  - POST /api/auth/login:  verify email+password against the users table
    (ADR-0026), ESTABLISH a session (new jti in the store), set a signed-JWT
    HttpOnly cookie carrying that jti + the user's role.
  - POST /api/auth/renew:  for a currently-valid session, ROTATE the cookie (new
    jti; old one dies) and extend it 25 min. Returns the new expires_at.
  - POST /api/auth/logout: clear the cookie AND delete the server-side session
    row (real invalidation now, not just cookie-drop). Idempotent.

ADR-0026 (multi-user auth, self-serve password reset) added:
  - POST /api/auth/password-reset: self-serve reset request. ALWAYS returns the
    same body regardless of whether the email matches an account (T-I5-family).
  - POST /api/auth/password-reset/accept: consumes the emailed token, sets the
    new password, invalidates the account's existing session.

Out of scope still: per-device sessions (sid), a user-invite/creation endpoint
(only the bootstrap admin and password-reset touch `users` today — see
core/bootstrap.py), route-level enforcement of the `client` role.

The route bodies stay thin: schema-validated input → security primitive in
core/auth.py / core/password_reset.py + session store in core/sessions.py →
response.
"""

from __future__ import annotations

import logging
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.audit import PASSWORD_RESET_EMAIL_FAILED_ACTION, record_event
from core.auth import (
    JWT_EXPIRY_SECONDS,
    SESSION_COOKIE_NAME,
    authenticate_user,
    clear_session_cookie,
    decode_jwt,
    encode_jwt,
    hash_password_async,
    missing_password_classes,
    require_user,
    set_session_cookie,
)
from core.config import Settings, get_settings, public_base_url
from core.db import async_session_factory as async_session_factory
from core.db import get_session
from core.email import EmailSendError, send_email
from core.errors import AppError
from core.password_reset import (
    check_password_reset,
    claim_password_reset,
    create_password_reset,
)
from core.password_screening import ScreenOutcome, screen_password
from core.rate_key import rate_key
from core.rate_limit import (
    login_limiter,
    password_reset_account_limiter,
    password_reset_limiter,
)
from core.request_context import client_ip, request_id_of
from core.sessions import end_session, rotate_session, start_session
from emails.password_reset import render_html, render_text
from models import User
from schemas.auth import (
    AuthErrorResponse,
    LoginRequest,
    LoginResponse,
    PasswordResetAcceptRequest,
    PasswordResetAcceptResponse,
    PasswordResetRequest,
    PasswordResetResponse,
    RenewResponse,
    WhoAmI,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

_log = logging.getLogger(__name__)

# Bound at import so ruff's B008 (function call in argument default) does not
# fire on the route signatures. FastAPI evaluates the deps on every request.
_SETTINGS_DEP = Depends(get_settings)
_SESSION_DEP = Depends(get_session, scope="function")
_USER_DEP = Depends(require_user)

# OpenAPI fragments for uniform error responses — defined once, referenced from
# the routes that produce them. Tufte's data-ink applied to API docs.
_LOGIN_401_DOC = {
    "model": AuthErrorResponse,
    "description": (
        "Email or password did not match. Response shape and timing are "
        "identical for both failure modes (T-I5)."
    ),
}

_RENEW_401_DOC = {
    "model": AuthErrorResponse,
    "description": "No valid current session (missing/expired/superseded cookie).",
}

_RATE_LIMITED_DOC = {
    "model": AuthErrorResponse,
    "description": "Too many requests from this source recently.",
}
_RESET_UNAVAILABLE_DOC = {
    "model": AuthErrorResponse,
    "description": (
        "RESET_UNAVAILABLE — this instance has no public origin (APP_BASE_URL or ORIGIN) to "
        "build a reset link on. Same for every email: checked before the account lookup."
    ),
}

_RESET_TOKEN_INVALID_DOC = {
    "model": AuthErrorResponse,
    "description": (
        "Token is malformed, unknown, expired, or already used — uniform "
        "response across all four (T-I5-family; see core.password_reset)."
    ),
}

_PASSWORD_REJECTED_DOC = {
    "model": AuthErrorResponse,
    "description": (
        "The token was good but the password was not: PASSWORD_TOO_SIMPLE (missing one "
        "of the four required character classes, core.auth.PASSWORD_CLASSES), "
        "PASSWORD_BREACHED (found in a known breach corpus, core.password_screening) or "
        "PASSWORD_TOO_LONG (over bcrypt's 72-byte limit). Distinct codes so the UI can "
        "say which, and the reset token remains usable — the caller may retry with the "
        "same link."
    ),
}


def _expires_at() -> datetime:
    """The UTC instant the freshly-issued token expires — matches the JWT `exp`.

    A timestamp for the client's sliding-session clock (ADR-0018), never the
    token. Computed alongside the encode so both reflect now + 25 min.
    """
    return datetime.now(UTC) + timedelta(seconds=JWT_EXPIRY_SECONDS)


@router.post(
    "/login",
    response_model=LoginResponse,
    responses={401: _LOGIN_401_DOC, 429: _RATE_LIMITED_DOC},
    summary="Log in with an account email + password.",
)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    settings: Settings = _SETTINGS_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> LoginResponse:
    """Authenticate against the `users` table (ADR-0026), then establish a session.

    Success: 200 with `{"status":"ok","expires_at":...}` and a Set-Cookie header
    carrying the signed session JWT (HttpOnly, Secure, SameSite=Strict, Max-Age=1500).
    The JWT carries a fresh `jti` recorded as the user's `current_jti` (ADR-0018)
    and the user's `role` (agency/client) — login is itself a rotation, so any
    prior cookie for this account is invalidated.

    Failure: 401 with the uniform INVALID_CREDENTIALS envelope and NO Set-Cookie.
    Both unknown-email and wrong-password fall through the same bcrypt verify AND
    the same message (T-I5) — never reveal which was wrong.

    Rate limited per-IP (the /64 for IPv6, BACKLOG-0308), BEFORE the bcrypt verify —
    same shape and same reason as `request_password_reset` below
    (`core.rate_limit.login_limiter`). Closes C-1
    (`docs/security/reviews/ADR-0027-rbac-user-surface-review.md`): bcrypt's
    per-call cost alone does not bound an unattended, automated guessing loop;
    this does. A 429 here is deliberately NOT folded into the uniform 401 — the
    T-I5 uniformity is about NOT revealing whether an email exists, and "you're
    being throttled" reveals nothing about any specific account.
    """
    caller_ip = client_ip(request)
    if not login_limiter.check(rate_key(caller_ip)):  # /64 for IPv6 (0308)
        raise AppError("RATE_LIMITED", status=status.HTTP_429_TOO_MANY_REQUESTS)

    user = await authenticate_user(body.email, body.password, session)
    if user is None:
        # Record the failed attempt (SEC-03 / T-R1) before the uniform 401. `actor`
        # is the attempted email — an unauthenticated attempt, but the attempted
        # identity is exactly what a failed-login audit needs. Best-effort: a failed
        # audit write never blocks the 401 (core.audit.record_event never raises).
        await record_event(
            session,
            action="auth.login_failed",
            actor=body.email,
            actor_ip=caller_ip,
            request_id=request_id_of(request),
        )
        raise AppError("INVALID_CREDENTIALS", status=status.HTTP_401_UNAUTHORIZED)

    # `sub` is the user's email, not `user.id` — AUTH-min precedent, kept
    # deliberately: `Page.author`/`last_edited_by` (routers/pages.py) already
    # stamp directly from the session's `sub` and are read back as a
    # human-readable email throughout the editor. Switching `sub` to a UUID
    # would silently turn every future authorship stamp into an opaque id — a
    # real product regression, and well outside this PR's scope (ADR-0026 is
    # about accounts + reset, not authorship display). `User.id` (UUID) still
    # exists and is what `password_resets.user_id` FKs to; only the session
    # subject stays email-shaped.
    sub = user.email
    jti = uuid.uuid4()
    # Establish the session BEFORE issuing the cookie: the stored current_jti is
    # what require_user will check the cookie's jti against on the next request.
    await start_session(session, sub, jti)
    # SEC-03 — record the successful login (auth event) after the session is durable.
    await record_event(
        session,
        action="auth.login",
        actor=sub,
        actor_ip=caller_ip,
        request_id=request_id_of(request),
    )

    # `sst` (session start time) is stamped HERE and only here — login is the only
    # event that starts a session. Renew copies it forward unchanged, so it measures
    # the whole session rather than the current token, and `require_user` refuses any
    # request past SESSION_ABSOLUTE_MAX_SECONDS from it (Orly, merge gate 2026-08-04).
    # A user who wants a longer session logs in again; a thief holding a stolen cookie
    # cannot, because they do not have the password.
    token = encode_jwt(
        {
            "sub": sub,
            "jti": str(jti),
            "role": user.role,
            "sst": int(time.time()),
        },
        settings.JWT_SECRET,
    )
    set_session_cookie(response, token)
    return LoginResponse(status="ok", expires_at=_expires_at())


@router.post(
    "/renew",
    response_model=RenewResponse,
    responses={401: _RENEW_401_DOC},
    summary="Rotate + extend the current session (sliding session, ADR-0018).",
)
async def renew(
    response: Response,
    claims: dict[str, Any] = _USER_DEP,
    settings: Settings = _SETTINGS_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> RenewResponse:
    """Rotate the session cookie to a new jti and extend it 25 minutes.

    Gated by `require_user`: only a request bearing the CURRENT session cookie
    reaches here (a superseded/expired/missing cookie 401s before the body runs).
    We mint a new jti, set it as `current_jti` (demoting the just-used jti to
    `previous_jti` within the grace window), and re-issue the cookie carrying the
    SAME `role` claim the current session already had — renew must never change
    who the caller is or what they're allowed to do, only extend how long they
    stay that way. The old cookie is now invalid outside the grace — a captured
    cookie must be re-stolen (John's directive; T-S1).

    The client calls this on activity inside the renewal window (ADR-0018); it is
    NOT a free unlimited extension — it requires a still-valid current cookie.
    """
    sub = claims["sub"]  # require_user guarantees a str sub on a valid session
    # The role the ACCOUNT holds now, not the one the old token was minted with:
    # `require_user` re-reads it from `users` on every request (BACKLOG-0218). So renew
    # can never re-issue a role the account has lost — a demoted editor's renewed cookie
    # says `author`, and a deleted account never reaches this line (401 above).
    role = claims.get("role")
    new_jti = uuid.uuid4()
    await rotate_session(session, sub, new_jti)

    # `sst` is COPIED, NEVER RESTAMPED. Restamping it here would reset the absolute
    # ceiling on every renewal, which is the same as having no ceiling — the exact hole
    # this control closes (Orly, merge gate 2026-08-04). `require_user` has already
    # proved it present, an int, and inside the window, so it is safe to carry.
    token = encode_jwt(
        {
            "sub": sub,
            "jti": str(new_jti),
            "role": role,
            "sst": claims["sst"],
        },
        settings.JWT_SECRET,
    )
    set_session_cookie(response, token)
    return RenewResponse(status="ok", expires_at=_expires_at())


@router.get(
    "/me",
    response_model=WhoAmI,
    responses={401: _RENEW_401_DOC},
    summary="Who the current session belongs to (email + role).",
)
async def whoami(claims: dict[str, Any] = _USER_DEP) -> WhoAmI:
    """ADR-0027: the frontend needs the viewer's own role to decide what UI
    to show (Authors tab Add/Delete visibility, the role selector's 'admin'
    option, future nav-item visibility) — a 403 from attempting an action
    tells you what you canNOT do, not what you CAN, and re-deriving "can I
    do X" client-side by probing would be both slower and worse UX than
    just asking. Reads directly from the verified JWT claims — no DB query,
    same cost as any other `require_user`-gated route.
    """
    return WhoAmI(email=claims["sub"], role=claims["role"])


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Clear the session cookie and invalidate it server-side.",
    responses={
        204: {"description": "Cookie cleared + session row deleted. Idempotent."},
    },
)
async def logout(
    request: Request,
    response: Response,
    settings: Settings = _SETTINGS_DEP,
    session: AsyncSession = _SESSION_DEP,
) -> Response:
    """Clear the session cookie and delete its server-side row.

    Always returns 204. Does not require authentication — a stale-token holder
    must be able to log out without re-authenticating, and a not-logged-in caller
    should not get a confusing 401. We best-effort decode the cookie (ignoring any
    failure) to learn the `sub`, then delete that session row — real server-side
    invalidation, which the stateless model could not offer. A cookie we cannot
    decode (tampered/absent) leaves nothing to delete; we still clear the cookie.
    """
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        # Best-effort decode to learn the `sub`. Only a JWT failure is swallowed
        # (a tampered/expired cookie has nothing to invalidate server-side) — a
        # real DB error in end_session is NOT swallowed; it surfaces honestly
        # (PQ-5). decode_jwt raises only jwt.PyJWTError.
        try:
            claims = decode_jwt(token, settings.JWT_SECRET)
        except jwt.PyJWTError:
            claims = None
        if claims is not None:
            sub = claims.get("sub")
            if isinstance(sub, str):
                await end_session(session, sub)
                await record_event(
                    session,
                    action="auth.logout",
                    actor=sub,
                    actor_ip=client_ip(request),
                    request_id=request_id_of(request),
                )

    clear_session_cookie(response)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


async def _issue_reset_after_the_answer(
    settings: Settings, *, email_norm: str, base_url: str, caller_ip: str, request_id: str | None
) -> None:
    """The account-dependent half of a reset request, run after the response (BACKLOG-0272).

    WHY A BACKGROUND TASK rather than equalising the two branches' work: an unknown address has
    no token to write and no email to send, so "equal work" would mean sleeping to a target or
    sending a decoy, and a pad tuned to today's Resend latency drifts with tomorrow's. Moving the
    work past the answer removes the difference instead of hiding it, and it takes the 8 s
    send off the caller's request entirely. Uvicorn starts the next request on a keep-alive
    connection as soon as this response is complete, so the job holds up no one's answer.

    Session discipline (ADR-0102, BACKLOG-0243/0245/0305): the route took no session, so none
    is open while this runs; this job opens its OWN, and ENDS it (commit + close) before the
    send waits on Resend. The send runs in the threadpool, so its blocking POST never stalls
    the event loop (Orly, 2026-10-01). A failed send is audited on a second short session —
    BACKLOG-0094's `reset_email_failed` flag on the users list reads that row.

    Never raises: nobody is left to answer. Every log line names the user's id at most; the
    catch-all logs only the exception's type, because a database error's text can carry the
    address it was querying.
    """
    try:
        # Its own session (ADR-0102), from this module's `async_session_factory` binding: the
        # explicit re-export at the import is what lets the tests point it at the test engine.
        async with async_session_factory() as session:
            found = await session.execute(select(User).where(User.email == email_norm))
            user = found.scalar_one_or_none()
            if user is None:
                return
            # BACKLOG-0542: past this account's budget, no token and no mail. Logged by id only.
            if not password_reset_account_limiter.check(str(user.id)):
                _log.info("password reset skipped: account %s is past its mail budget", user.id)
                return
            raw_token = await create_password_reset(
                session, user, settings.PASSWORD_RESET_TTL_SECONDS
            )
            user_id, user_email = user.id, user.email
            await session.commit()
        # Top-level, NOT /workbench/... — /workbench is a gated route prefix (frontend
        # app/lib/auth.ts GATED_PREFIXES) that would bounce a logged-out person to /login.
        reset_link = f"{base_url}/reset-password?token={raw_token}"
        try:
            await run_in_threadpool(
                send_email,
                settings,
                to=user_email,
                subject="Reset your password",
                html=render_html(reset_link),
                text=render_text(reset_link),
            )
        except EmailSendError:
            _log.exception("password-reset email failed to send (user_id=%s)", user_id)
            # BACKLOG-0094 item 3 — audited so an `inactive` account whose reset email failed
            # is distinguishable from one never activated. `target_id` is the id, never the
            # address or the Resend response.
            async with async_session_factory() as session:
                await record_event(
                    session,
                    action=PASSWORD_RESET_EMAIL_FAILED_ACTION,
                    actor_ip=caller_ip,
                    target_type="user",
                    target_id=str(user_id),
                    request_id=request_id,
                )
    except Exception as exc:  # a post-response job must never surface, nor log the address
        _log.error("password-reset job failed (%s); no reset email was sent", type(exc).__name__)


@router.post(
    "/password-reset",
    response_model=PasswordResetResponse,
    responses={429: _RATE_LIMITED_DOC, 503: _RESET_UNAVAILABLE_DOC},
    summary="Request a self-serve password-reset email.",
)
async def request_password_reset(
    body: PasswordResetRequest,
    request: Request,
    background: BackgroundTasks,
    settings: Settings = _SETTINGS_DEP,
) -> PasswordResetResponse:
    """Send a reset link if the email matches an account; ALWAYS return the same body.

    T-I5-family anti-enumeration is the whole point of this route's shape:
    whether the submitted email matches a real account is NEVER visible in the
    HTTP response — same status, same message, either way. Only the inbox
    itself (or the lack of an email arriving) tells the caller the truth, which
    is the correct and only acceptable signal here.

    Rate limited per-IP, BEFORE the DB lookup — an attacker probing many emails
    from one IP is throttled regardless of whether any of them exist. Rate
    limiting is deliberately NOT per-email: per-email limiting would itself let
    an attacker learn "this email is close to its limit" only if it exists,
    which is exactly the enumeration channel this route exists to close.
    The per-ACCOUNT mail budget (BACKLOG-0542) is therefore spent after the answer,
    inside the background job: it limits what reaches an inbox and changes nothing
    the caller sees.

    The response is ALSO the same in time (BACKLOG-0272): the route takes no DB
    session and does nothing that depends on the address before it answers; the
    lookup, the token and the email run in a background job after the answer.
    A Resend failure (network error, bad API key, provider outage) is logged
    server-side for Cesar's monitoring (PP-4 — infra failures get real
    visibility) and audited, but it happens after the caller has its answer, so
    it can never change that answer.
    """
    caller_ip = client_ip(request)
    if not password_reset_limiter.check(rate_key(caller_ip)):  # /64 for IPv6 (0308)
        raise AppError("RATE_LIMITED", status=status.HTTP_429_TOO_MANY_REQUESTS)

    # BACKLOG-0271 — no clickable origin, no email. Every box that never set APP_BASE_URL
    # (rockstarblends.com since cutover) mailed `http:///reset-password?token=…` and answered
    # 200, so the route said "on its way" while the person stayed locked out. This is a
    # CONFIGURATION fault, so it fails loudly — logged for the operator, a 503 for the caller —
    # and it is checked BEFORE the account lookup: the refusal is byte-identical for a real
    # address and an unknown one, so it opens no enumeration channel (T-I5), and no token row
    # is minted for a link that could never be sent.
    base_url = public_base_url(settings)
    if base_url is None:
        _log.error(
            "password reset refused: neither APP_BASE_URL nor ORIGIN names a public http(s) "
            "origin, so no reset link can be built (BACKLOG-0271)"
        )
        raise AppError("RESET_UNAVAILABLE", status=status.HTTP_503_SERVICE_UNAVAILABLE)

    # BACKLOG-0272 — answer first, look the address up after. Everything above this line is
    # identical for every address; everything that depends on whether the address holds an
    # account (the lookup, the token row, the commit, the send, the failure audit) runs in
    # `_issue_reset_after_the_answer`, queued here and run by Starlette AFTER the response has
    # been sent. Before, a real address waited on the token write and the Resend round trip
    # while an unknown one answered at once (~205 ms vs ~2.5 ms with a 200 ms send stub), and
    # that gap told an attacker which emails hold accounts (Orly S-4, PR #240). Guard:
    # tests/test_password_reset_timing_0272.py.
    background.add_task(
        _issue_reset_after_the_answer,
        settings,
        email_norm=body.email.strip().lower(),
        base_url=base_url,
        caller_ip=caller_ip,
        request_id=request_id_of(request),
    )
    return PasswordResetResponse()


@router.post(
    "/password-reset/accept",
    response_model=PasswordResetAcceptResponse,
    responses={
        401: _RESET_TOKEN_INVALID_DOC,
        422: _PASSWORD_REJECTED_DOC,
        429: _RATE_LIMITED_DOC,
    },
    summary="Complete a password reset with the emailed token.",
)
async def accept_password_reset(
    body: PasswordResetAcceptRequest,
    request: Request,
    session: AsyncSession = _SESSION_DEP,
) -> PasswordResetAcceptResponse:
    """Validate + consume the token, set the new password, invalidate existing sessions.

    `check_password_reset` does the hard part: hash-lookup, expiry check,
    single-use check, all collapsing to one `None` on any failure — which this
    route turns into the SAME `RESET_TOKEN_INVALID` regardless of which check
    failed (T-I5-family: don't tell an attacker whether a token was ever valid).

    Check, release, then write (BACKLOG-0572 O1): the token is checked, the read
    ends (its pooled connection goes back), the new password is screened and
    hashed holding no connection, and only then does the route take one again to
    write. `claim_password_reset` spends the token atomically at that point, so a
    token spent while the hash waited refuses this request rather than setting a
    second password.

    Between the token check and the hash sits the strength gate. This is the ONLY
    route in the application that sets a user-chosen password, so it is the only
    place a strength rule can live — and the 8-character floor it already enforced
    cited NIST SP 800-63B, a standard that drops composition rules only because it
    assumes screening against known-breached secrets. That screening now exists
    (`core.password_screening`), which makes the citation honest. It FAILS OPEN: a
    corpus outage lets the reset through and logs a warning, because a client
    locked out of their own site is a worse and likelier outcome than a weak
    password on a credential that is still hashed, rate-limited, and reachable
    only through a single-use emailed token.

    On success: the new password is hashed the same way login's would be
    (`core.auth.hash_password`, same bcrypt work factor), and the account's
    session row is deleted — forcing re-login everywhere. This is deliberate:
    a session established before whatever prompted the reset should not
    survive it. No cookie is issued here; the caller signs in fresh afterward.

    Rate limited per-IP, same limiter and budget as `request_password_reset`
    (`core.rate_limit.password_reset_limiter`, shared — this endpoint and the
    request endpoint are the same abuse surface from one caller's
    perspective). Closes M-3: the module docstring in `core/rate_limit.py`
    already claimed this endpoint was protected; it wasn't, until now. The
    token's 256 bits of entropy already make brute force infeasible
    regardless — this is defense-in-depth, not the primary defense.
    """
    caller_ip = client_ip(request)
    if not password_reset_limiter.check(rate_key(caller_ip)):  # /64 for IPv6 (0308)
        raise AppError("RATE_LIMITED", status=status.HTTP_429_TOO_MANY_REQUESTS)

    reset_id = await check_password_reset(session, body.token)
    if reset_id is None:
        raise AppError("RESET_TOKEN_INVALID", status=status.HTTP_401_UNAUTHORIZED)
    # BACKLOG-0572 O1: end the read before the slow steps. The screen is an outbound call and the
    # hash may queue on the bounded bcrypt pool (0529); neither may hold a pooled connection.
    await session.rollback()

    # Screen AFTER the token is proven, never before. Screening first would let an
    # anonymous caller with no token at all drive an outbound corpus lookup per
    # request — turning this endpoint into a free proxy for someone else's service.
    # The token check is what makes the outbound call attributable to a person who
    # has already proven control of the mailbox (BACKLOG-0001, Orly 2026-08-06).
    #
    # And the token is NOT burned by a rejection below. Nothing spends it until
    # `claim_password_reset`, after the hash, and nothing is committed until the
    # commit further down; `core.db.get_session` rolls back on any exception, so
    # every `raise` in this block leaves the reset row unconsumed. The comment
    # that used to sit here asserted the opposite ("the token was already consumed
    # above; that's fine") and it was wrong — verified by test, not by reading:
    # see `test_breached_password_does_not_burn_the_token`. This matters to a real
    # person: a user who picks a breached password gets to try another one with the
    # SAME emailed link, instead of being sent back to request a fresh email each
    # time we refuse — which is exactly the loop that teaches someone to give up
    # and pick something worse.
    # Composition BEFORE the breach corpus, and the order is asserted by test. Screening
    # is a network call; a password that cannot pass the local rule should not pay for one.
    # Like the breach refusal below, this leaves the reset row unconsumed — the caller
    # retries with the SAME emailed link rather than being sent for a fresh one, which is
    # the loop that teaches someone to give up and pick something worse.
    if missing_password_classes(body.new_password):
        raise AppError("PASSWORD_TOO_SIMPLE", status=status.HTTP_422_UNPROCESSABLE_CONTENT)

    if await screen_password(body.new_password) is ScreenOutcome.BREACHED:
        raise AppError("PASSWORD_BREACHED", status=status.HTTP_422_UNPROCESSABLE_CONTENT)

    try:
        new_hash = await hash_password_async(body.new_password)
    except ValueError as exc:
        # hash_password(_async) rejects a plaintext over bcrypt's 72-byte limit — a genuine
        # input-validation failure, not a token problem, and now one that says so.
        # It used to collapse into the generic VALIDATION_ERROR ("Request did not
        # pass validation"), which is a useless thing to tell someone who just typed
        # a long passphrase and did everything right (DOD-5, PQ-5).
        raise AppError("PASSWORD_TOO_LONG", status=status.HTTP_422_UNPROCESSABLE_CONTENT) from exc

    # The write: a connection again, and the token spent only if it is still unspent now.
    user = await claim_password_reset(session, reset_id)
    if user is None:
        raise AppError("RESET_TOKEN_INVALID", status=status.HTTP_401_UNAUTHORIZED)
    user.password_hash = new_hash

    # BACKLOG-0291: a completed reset is what activates an account (models/users.py and
    # UserRead.status have always said so; nothing did it). Set here, beside the new hash and
    # before the one commit, so any refusal above leaves both the hash and the status unchanged.
    user.status = "active"
    await end_session(session, user.email)
    # Commit the credential change + session invalidation FIRST (durable independent of
    # the audit), then record it. A completed password reset is a privileged,
    # account-takeover-relevant credential change (SEC-03 / AC-B2, T-R1) — audit it
    # best-effort. `actor` is the account whose password changed.
    await session.commit()
    await record_event(
        session,
        action="auth.password_reset",
        actor=user.email,
        actor_ip=caller_ip,
        request_id=request_id_of(request),
    )

    return PasswordResetAcceptResponse(status="ok", sessions_invalidated=True)
