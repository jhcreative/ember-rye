"""In-process sliding-window rate limiter (ADR-0026).

Security-adjacent: this is what keeps `POST /api/auth/password-reset` from
being usable as an email-bombing tool or a brute-force amplifier against the
accept endpoint. Adapted from Curation's `core/auth/rate_limit.py` pattern
(IP-based, in-memory), which already proved this shape works for a FastAPI
single-process deployment.

WHY IN-PROCESS, NOT REDIS: each Tailor instance is one process (ADR-0002 —
one FastAPI process + one SvelteKit/React Node server per client, not a
tenant-aware routing layer inside a shared process). A distributed limiter
solves a problem this deployment topology doesn't have. If a future
multi-process deployment ever changes that assumption, this is the seam to
swap — the call sites (routers/auth.py) depend only on `RateLimiter.check`,
not on how state is stored.

KNOWN LIMITATION, ACCEPTED: the per-key hit history lives in process memory
and is lost on restart (a restart is a free rate-limit reset — acceptable;
restarts are rare and not attacker-controlled in the normal case) and the
outer dict of keys grows for as long as distinct IPs/emails hit the limiter
without ever being pruned as *keys* (only their hit-timestamp deques are
pruned). For a brochure-site's real traffic volume this is negligible; if a
future instance sees enough distinct abusive IPs for this to matter, that is
itself a signal to add a network-layer rate limit (e.g. Cloudflare), not to
over-engineer this module first.
"""

from __future__ import annotations

import os
import re
import time
import uuid
from collections import defaultdict, deque
from collections.abc import Awaitable, Callable

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from core.errors import _DEFAULT_MESSAGES
from core.rate_key import client_rate_key, rate_key
from core.request_context import REQUEST_ID_ATTR, REQUEST_ROUTE, client_ip


class RateLimiter:
    """A sliding-window limiter: at most `max_requests` calls to `check(key)`
    with the same `key` inside any `window_seconds`-wide trailing window.

    Uses `time.monotonic()` (not wall-clock) so a system clock adjustment
    (NTP sync, manual change) can never widen or shrink the effective window —
    monotonic time only moves forward, which is the correctness property a
    rate limiter needs.
    """

    def __init__(self, max_requests: int, window_seconds: float) -> None:
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    @property
    def window_seconds(self) -> float:
        """The trailing-window width — the honest upper bound on how long a caller
        waits for a slot to free. The middleware derives `Retry-After` from the limiter
        that actually rejected the call, not a decoupled constant, so a future retune of
        the budget can't make `Retry-After` lie (Cesar N1)."""
        return self._window_seconds

    def check(self, key: str) -> bool:
        """Record one call for `key` and return whether it's within budget.

        What this does: prunes hit-timestamps older than the window, then —
        iff fewer than `max_requests` remain — records this call and returns
        `True`. Otherwise returns `False` WITHOUT recording (a rejected call
        does not itself count against the budget; only allowed calls do).

        Why check-then-record in one call, not two: a caller that checked
        `False` and skipped recording, versus checked `True` and forgot to
        record, is exactly the kind of split-responsibility bug that quietly
        defeats a rate limiter. One method, one guarantee.
        """
        now = time.monotonic()
        hits = self._hits[key]
        cutoff = now - self._window_seconds
        while hits and hits[0] < cutoff:
            hits.popleft()
        if len(hits) >= self._max_requests:
            return False
        hits.append(now)
        return True

    def reset(self) -> None:
        """Clear all recorded hits — test-only escape hatch (PQ-7 clean state).

        `password_reset_limiter` below is a module-level singleton shared by
        every test that exercises `/api/auth/password-reset`; without a way
        to clear it between tests, hits recorded by one test would count
        against the next (a real cross-test data-leak, not a hypothetical —
        this is exactly the kind of thing PQ-7 exists to catch). Production
        code never calls this.
        """
        self._hits.clear()


# Password-reset-request budget: 5 requests per minute per key. Matches the
# login-lockout budget already decided in project_tailor.md Round 4 (5/min/IP)
# rather than the looser generic-write budget (60/min/IP) — this endpoint
# sends real email and must resist bombing a stranger's inbox, not just resist
# generic write abuse.
password_reset_limiter = RateLimiter(max_requests=5, window_seconds=60.0)

# BACKLOG-0542 — the reset-mail budget PER ACCOUNT: at most this many reset emails to one account
# an hour, however many addresses ask. The per-address budget above stops one caller; it does not
# stop many callers aiming at one inbox, and every reset mail spends the site's shared sending
# reputation. Keyed by the account's id (never the typed spelling), and spent in the job that runs
# AFTER the answer (routers/auth.py, `_issue_reset_after_the_answer`), so a capped account and an
# unknown address still answer byte-identically (T-I5). Three an hour leaves a person who lost the
# first mail two more tries; a link lives PASSWORD_RESET_TTL_SECONDS anyway.
PASSWORD_RESET_PER_ACCOUNT = 3
password_reset_account_limiter = RateLimiter(
    max_requests=PASSWORD_RESET_PER_ACCOUNT, window_seconds=3600.0
)


# Login budget: 5 requests per minute per key — same number the comment above
# already named as "the login-lockout budget already decided," which was
# never actually wired up. Closed as C-1 in
# docs/security/reviews/ADR-0027-rbac-user-surface-review.md — the threat
# model's T-D1 was marked Mitigated citing an nginx rate limit and a
# `login_failures` account-lockout table that never shipped against the
# actual Caddy-based stack. This per-IP limiter is the minimal fix that
# closes the unbounded-automated-guessing exploit; a per-account lockout
# (the `login_failures` table the threat model still describes) remains a
# deferred belt-and-suspenders enhancement, not required to close C-1 — see
# that review for the reasoning.
#
# `TAILOR_LOGIN_MAX_REQUESTS` overrides it — the SAME seam, rule and reason as the export
# budget below (BACKLOG-0193, 2026-09-21): the Tier 3 suite's session project signs in seven
# times inside one minute from one address (login.spec × 3, sliding-session × 4 since the two
# revoked-server-side cases landed), and the seventh 429'd at the login form. A suite is not
# a visitor. Absent, malformed, or non-positive → 5, so a typo can never widen the brute-force
# clamp; nothing in a generated instance's .env sets it, so every CLIENT SITE KEEPS 5 — and
# `test_login_budget_defaults_to_five` pins that.
def _login_budget() -> int:
    raw = os.environ.get("TAILOR_LOGIN_MAX_REQUESTS")
    if raw is None:
        return 5
    try:
        value = int(raw)
    except ValueError:
        return 5
    return value if value > 0 else 5


LOGIN_MAX_REQUESTS = _login_budget()
login_limiter = RateLimiter(max_requests=LOGIN_MAX_REQUESTS, window_seconds=60.0)


# ---------------------------------------------------------------------------
# SEC-03 — the GENERAL limiter (H-1) + the request-guard middleware.
#
# The limiters above are opt-in: a handler calls `.check()` explicitly. H-1
# (threat-model v0.5 — "there is no general rate limiter, only login_limiter")
# is that everything ELSE is unbounded. `RequestGuardMiddleware` closes it by
# applying `general_limiter` to every EXTERNAL request by default, so a new
# endpoint is covered the day it ships without remembering to opt in.
# ---------------------------------------------------------------------------


# General per-IP budget: 120 requests / 60s. Deliberately looser than the 5/60s
# auth budgets — this is the catch-all ceiling on a single external IP's request
# rate, not a login-brute-force clamp. 120/min comfortably covers a human driving
# the admin editor (which fires several API calls per interaction) while still
# capping the automated-abuse volume the auth-specific limiters and the future
# payment limiters clamp far harder.
#
# CONFIGURABLE, and the production default is UNCHANGED (Orly/Pete's call, deferred
# from ALBUM-04 and taken 2026-07-27 when it started blocking review). The budget is
# per SOURCE IP, and on a development box every request shares one — the browser, the
# SSR server rendering the page it asked for, and any tooling hitting the API. A page
# with a hero, a gallery and four card covers can spend most of the budget in a single
# reload, so a developer or a CI runner trips a ceiling that was sized for one human on
# one connection. Raising it there is not a weakened control; it is the same control
# measured against a source that is not one visitor.
#
# `TAILOR_GENERAL_MAX_REQUESTS` overrides it. Absent, malformed, or non-positive → the
# 120 default, so a typo can never silently disable the ceiling (fail closed). Nothing
# in a generated instance's .env sets it, so every client site keeps 120.
def _general_budget() -> int:
    raw = os.environ.get("TAILOR_GENERAL_MAX_REQUESTS")
    if raw is None:
        return 120
    try:
        value = int(raw)
    except ValueError:
        return 120
    return value if value > 0 else 120


GENERAL_MAX_REQUESTS = _general_budget()
GENERAL_WINDOW_SECONDS = 60.0
general_limiter = RateLimiter(
    max_requests=GENERAL_MAX_REQUESTS, window_seconds=GENERAL_WINDOW_SECONDS
)


# MEDIA READS HAVE THEIR OWN BUDGET (BACKLOG-0190). A public image read —
# `GET /api/media/<file>` with its `?w=` rendition — is not a request in the sense the
# general budget was sized for: a single page load is one HTML request and forty of these
# (a gallery grid, a card row, the srcset's second candidate), so the general limiter's
# 120/60s per IP made a workbench page of thumbnails, or a proof session from one address,
# 429 the WORKBENCH — every rockstarblends box carried `TAILOR_GENERAL_MAX_REQUESTS=600`
# as the workaround, which loosened login, export and every other call on that box to
# make pictures fit. So image reads are counted HERE, at 600/60s per IP, and NOT against
# the general budget; the general budget stays what ADR-0067 says. A read is still
# bounded — 600 a minute is a fast crawler, not a human — and the edge still caps cost
# (ADR-0067's posture: the app counts, the edge caps). Same override shape and fail-closed
# rule as the general knob: `TAILOR_MEDIA_MAX_REQUESTS`; a typo can never disable it.
def _media_budget() -> int:
    raw = os.environ.get("TAILOR_MEDIA_MAX_REQUESTS")
    if raw is None:
        return 600
    try:
        value = int(raw)
    except ValueError:
        return 600
    return value if value > 0 else 600


MEDIA_MAX_REQUESTS = _media_budget()
media_limiter = RateLimiter(max_requests=MEDIA_MAX_REQUESTS, window_seconds=GENERAL_WINDOW_SECONDS)

# The one path shape the media budget owns: a GET of a media FILE by name (the byte route,
# `routers/media.py serve_media`). The library listing and the by-page listing are admin
# reads and stay under the general budget; so does every write.
# A media FILE name as `serve_media` resolves it: an optional slug prefix, a uuid TAIL, an
# optional extension (`stem[-36:]` is the uuid; a non-uuid tail is a 404 there). Anchored to
# that shape so a future one-segment admin GET under `/api/media/` (a listing, a `/stats`)
# never slips onto the looser budget by accident (Orly's cold-review note).
_MEDIA_READ_PATH = re.compile(
    r"^/api/media/(?:[^/]*-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
    r"(?:\.[a-z0-9]{1,8})?$",
    re.IGNORECASE,
)


def is_media_read(method: str, path: str) -> bool:
    return method == "GET" and _MEDIA_READ_PATH.match(path) is not None


# Reserved for the Authorize.net surface (E7) — defined now so the strict-limit
# SEAM exists and AC-SEC03.A2 is closeable, but NOT wired to any route yet
# because the webhook/checkout endpoints do not exist until E7. E7 attaches these
# via `make_rate_limit_dependency(...)` (below) on its endpoints. Budgets are
# starting points Orly/Pete tune when those endpoints land.
checkout_limiter = RateLimiter(max_requests=15, window_seconds=60.0)
# The public email-signup route (ECOM-FRESH-M1b, ADR-0056 §8). An UNAUTHENTICATED write that
# spends the tenant's own ESP quota, so it is clamped hard: without this, a signup flood is a
# quota-drain and a list-poison vector on the site owner's key and sender reputation. Tighter than
# checkout because a human signs up once, not fifteen times a minute.
signup_limiter = RateLimiter(max_requests=5, window_seconds=60.0)
payment_webhook_limiter = RateLimiter(max_requests=30, window_seconds=60.0)
# BACKLOG-0239 — the payment webhook and the public confirm route are unauthenticated, and each
# REJECTED call writes an audit row (a bad webhook signature; a confirm whose transaction id names
# another order). `payment_webhook_limiter` above now counts only webhook calls that FAIL their
# signature, so a real Authorize.net delivery is never refused by it; `payment_confirm_limiter`
# counts every confirm (a buyer's browser makes one per payment, cart-enhance.ts finishPayment).
# Both are keyed on the visitor's /64 (`core.rate_key.rate_key`), because a per-address key is
# no limit against IPv6 rotation on a route whose every call costs the owner a row.
payment_confirm_limiter = RateLimiter(max_requests=10, window_seconds=60.0)
# One `payment.rate_limited` audit row per key per window: the fact that a flood happened is
# evidence, but a row per refused request would make the refusal itself the unbounded write.
payment_limit_notice_limiter = RateLimiter(max_requests=1, window_seconds=60.0)
# Editor-entered ESP credentials (EMAIL-F2f, Orly finding F-1). Every write triggers an outbound
# call to the provider — the verify-before-commit — so an editor session that loops, whether
# compromised or just a stuck browser tab, drives unbounded requests against the tenant's own ESP
# quota and degrades the site's real signups. Same amplification shape as the signup route, one
# authentication level up. Far tighter than signup's budget because a credential is written a
# handful of times in a site's entire life, not once per visitor.
credential_limiter = RateLimiter(max_requests=5, window_seconds=300.0)

# BACKLOG-0216 — the AUTHOR tier's image upload (`POST /api/media` by an `author`). Keyed on
# the ACCOUNT (the session's `sub`), not the IP: the threat is a leaked author credential —
# the RockstarPodcast pipeline's, or a guest writer's — filling the site's disk one capped file
# at a time, and a thief rotates addresses but not the account. 30 an hour is ten times what
# the pipeline needs (one cover per episode) and more than a human author places on one post in
# a sitting; at MAX_UPLOAD_BYTES (10 MB) it bounds the worst case to ~300 MB/hour until someone
# notices, instead of the general limiter's 120 requests a MINUTE. Editor-tier uploads are NOT
# counted here — they already hold the whole library (ADR-0027) and the general budget covers
# them. Orly's condition on 0216; no override knob, because no suite uploads as an author at
# volume and a knob is one more thing a typo can widen.
author_upload_limiter = RateLimiter(max_requests=30, window_seconds=3600.0)


# GA-06 — the cookieless visitor-counter write (`POST /api/analytics/events`). Explicitly
# NOT `general_limiter` (Pete's GA-00 review, epic's own finding that "matches the
# existing posture" was a placeholder, not a decision): `general_limiter`'s 120/60s is
# sized for a human driving the admin editor, which fires several API calls per
# interaction — it is far too loose for an endpoint whose entire job is to be an honest
# count and that a single unauthenticated client can hit directly. Keyed on `rate_key(client_ip())`
# (never `session_id` — after the first mint, `session_id` is client-influenced, per the
# epic, so it cannot be the rate-limit key without handing an attacker a way to reset
# their own budget on demand).
#
# BUDGET: 30 requests / 60s / IP. A genuine visitor navigating a small brochure site — the
# epic's own framing — fires "a handful of pageviews a minute, not dozens": one beacon per
# route change, so even a visitor clicking through every page in a five-page nav inside a
# minute stays well under this. It is a quarter of the general ceiling specifically because
# this is a single-purpose, unauthenticated write with no legitimate reason to fire faster
# than a human can click, unlike `general_limiter`'s broad admin-UI catch-all. Not as tight
# as `signup_limiter` (5/60s) or `credential_limiter` — those guard actions a human takes
# once in a great while and that spend a real external resource (an ESP quota); a pageview
# beacon is fired by ordinary navigation, repeatedly, by design.
#
# The 30 is PRODUCTION's number and stays it. Read from the environment ONLY so the local
# gate can raise it — `TAILOR_ANALYTICS_MAX_REQUESTS`, the export/general knob's exact shape
# (Jen, 2026-09-18: the Tier 3 suite fires 170+ page loads from ONE address in ~20 minutes and
# tripped this 47 times on a cold gate; AC-GA-06.06 read a 429 envelope where a session id
# should have been). Nothing in a generated instance's .env sets it, so every CLIENT SITE
# KEEPS 30 — `test_analytics_budget_defaults_to_thirty` pins that.
def _analytics_budget() -> int:
    raw = os.environ.get("TAILOR_ANALYTICS_MAX_REQUESTS")
    if raw is None:
        return 30
    try:
        value = int(raw)
    except ValueError:
        return 30
    return value if value > 0 else 30


ANALYTICS_MAX_REQUESTS = _analytics_budget()
analytics_limiter = RateLimiter(max_requests=ANALYTICS_MAX_REQUESTS, window_seconds=60.0)


# PORT-04 — the whole-site export download. Two reasons this is clamped hard rather than
# left to the general ceiling. It is EXPENSIVE: every media byte in the site is read,
# tarred and encrypted per call, so a loop here is a cheap way to pin the box. And it is
# the highest-value artifact the system produces — every bcrypt hash and the whole order
# record in one file — so a stolen admin session should get few attempts at carrying it
# out, not 120 a minute. A human takes an export a handful of times in a site's life.
# CONFIGURABLE for a TEST instance, production default unchanged (BACKLOG-0027, 2026-08-11).
# Same shape and the same fail-closed rule as `TAILOR_GENERAL_MAX_REQUESTS` above, for the
# same underlying reason: the budget is per SOURCE IP, and a suite is not one human.
#
# The e2e suite makes FOUR export attempts against a budget of three, so it is over budget by
# construction — it passes on a fresh instance only because the fourth is the one that trips,
# and fails outright on any second run inside the 300s window. Measured, deterministically:
#
#     limiter cleared, site-export alone   19 passed, exit 0
#     immediately again, same instance      1 failed, exit 1
#
# That is not a hypothetical. It cost 4 red runs out of 6 while measuring BACKLOG-0027's rate,
# and each one took 21 further tests down with it, because a failing `chromium` project stops
# the projects that depend on it. With CI suspended (ADR-0071) the local suite IS the gate, and
# re-running it is exactly what an operator does while debugging.
#
# `TAILOR_EXPORT_MAX_REQUESTS` overrides it. Absent, malformed, or non-positive → 3, so a typo
# cannot silently disable the ceiling. Nothing in a generated instance's .env sets it, so every
# CLIENT SITE KEEPS 3 — and `test_export_budget_defaults_to_three` pins that, because a budget
# read from the environment stops asserting the production value the moment it is overridable.
def _export_budget() -> int:
    raw = os.environ.get("TAILOR_EXPORT_MAX_REQUESTS")
    if raw is None:
        return 3
    try:
        value = int(raw)
    except ValueError:
        return 3
    return value if value > 0 else 3


EXPORT_MAX_REQUESTS = _export_budget()
export_limiter = RateLimiter(max_requests=EXPORT_MAX_REQUESTS, window_seconds=300.0)

# `GET /api/feeds/tags` (BACKLOG-0247). Public and uncached by ruling (0243 AC-4), and its
# only legitimate caller is the SSR server building the AEO artifacts, which is internal (no
# X-Forwarded-For) and exempt below. An external caller gets 10 a minute: enough for an agent
# that reads it, far too few to queue the connection pool. 0247 measured 30 concurrent
# external calls keeping every cold artifact build at 503.
feeds_tags_limiter = RateLimiter(max_requests=10, window_seconds=60.0)

# BACKLOG-0265 — `POST /api/analytics/traffic/ingest` (Orly A.1 / O-13). Ingest is single-flight
# and byte-budgeted already; this bounds how often one address can ask for it at all, so a stolen
# editor cookie in a loop cannot keep the backend parsing. Fail-closed like `export_limiter`: it
# clamps every caller, internal or not. The Workbench posts once per tab open, plus a human's
# "keep counting" clicks: 6 a minute is generous for that and nothing for a loop.
traffic_ingest_limiter = RateLimiter(max_requests=6, window_seconds=60.0)

# The complete set the test-reset fixture (conftest `_reset_rate_limiters`) must
# clear for PQ-7 clean state — exported so a new limiter can't be forgotten there.
ALL_LIMITERS: tuple[RateLimiter, ...] = (
    login_limiter,
    export_limiter,
    password_reset_limiter,
    password_reset_account_limiter,
    general_limiter,
    checkout_limiter,
    payment_webhook_limiter,
    payment_confirm_limiter,
    payment_limit_notice_limiter,
    # Registered here so the test suite's PQ-7 reset clears it too — a limiter absent from this
    # tuple silently leaks hits between tests and turns one flaky 429 into a mystery.
    signup_limiter,
    credential_limiter,
    analytics_limiter,
    media_limiter,
    author_upload_limiter,
    feeds_tags_limiter,
    traffic_ingest_limiter,
)


def _rate_limited_response(window_seconds: float) -> JSONResponse:
    """The canonical 429 — the same `{"error": {code, message}}` envelope every
    AppError uses (so a client branches on `error.code == "RATE_LIMITED"` whether
    the limit was hit in a handler or here in the middleware), plus an honest
    `Retry-After` (PQ-5): the window width is the longest a caller could need to
    wait for a slot to free, so it never promises sooner than is true.
    """
    return JSONResponse(
        status_code=429,
        content={"error": {"code": "RATE_LIMITED", "message": _DEFAULT_MESSAGES["RATE_LIMITED"]}},
        headers={"Retry-After": str(int(window_seconds))},
    )


def make_rate_limit_dependency(
    limiter: RateLimiter,
    key_of: Callable[[str], str] = rate_key,
) -> Callable[[Request], Awaitable[None]]:
    """Build a FastAPI dependency that enforces `limiter` on the endpoints it guards.

    The reusable strict-limit seam for E7 (AC-SEC03.A2): a webhook/checkout route
    declares `dependencies=[Depends(make_rate_limit_dependency(checkout_limiter))]`
    and gets a per-IP clamp far tighter than the general ceiling, raising the same
    RATE_LIMITED envelope as every other limited endpoint. Keyed on the honest
    client IP (`client_ip`), same as the middleware.

    ASYMMETRY WITH THE MIDDLEWARE (intentional, N4): this does NOT exempt no-XFF
    "internal" traffic the way `RequestGuardMiddleware` does. A strict-limited route
    (a payment webhook / checkout) is high-risk enough to clamp unconditionally — there
    is no legitimate high-volume internal caller of those endpoints to protect.

    `key_of` (ECOM-REV-01, Orly; BACKLOG-0308): how the honest IP becomes the limiter's key.
    Default is `core.rate_key.rate_key` — the address for IPv4, the /64 for IPv6, one shared
    "unknown" bucket for garbage. A residential or VPS IPv6 allocation is a /64 or wider, so
    per-address keying is no limit at all; until 0308 that was the default here and every
    route but the reviews/payment ones took it.
    """
    from core.errors import AppError  # local import — avoids a module-load cycle

    async def _dependency(request: Request) -> None:
        if not limiter.check(key_of(client_ip(request))):
            # The same honest Retry-After the middleware sends (PQ-5): the window width is
            # the longest a caller could need to wait. A strict-limited 429 used to carry none.
            raise AppError(
                "RATE_LIMITED",
                status=429,
                headers={"Retry-After": str(int(limiter.window_seconds))},
            )

    return _dependency


def make_external_rate_limit_dependency(
    limiter: RateLimiter,
) -> Callable[[Request], Awaitable[None]]:
    """Like `make_rate_limit_dependency`, but only EXTERNAL requests count (BACKLOG-0247).

    For a public READ whose one legitimate high-volume caller is the SSR server itself: the
    same header test `RequestGuardMiddleware` uses. A request that came through Caddy carries
    X-Forwarded-For and is limited; the SSR server's direct call over the docker network does
    not and is not. A payment route must keep using `make_rate_limit_dependency`, which clamps
    everything.
    """
    from core.errors import AppError  # local import — avoids a module-load cycle

    async def _dependency(request: Request) -> None:
        if request.headers.get("x-forwarded-for") is None:
            return
        # Keyed on the /64 for IPv6, like the payment limiters: an address-keyed budget gave a
        # home IPv6 allocation 10/min PER ADDRESS, which is no bound (v0.9.96 cold review).
        if not limiter.check(client_rate_key(request)):
            raise AppError("RATE_LIMITED", status=429)

    return _dependency


class RequestGuardMiddleware(BaseHTTPMiddleware):
    """Per-request correlation id + the default general rate limit (SEC-03 Part A).

    Two jobs, both belonging at the edge of every request:

    1. CORRELATION ID. Honor an inbound `X-Request-Id` (set by the edge/proxy if
       present) else mint a uuid4, stash it on `request.state` for the audit trail
       (`core.audit` records it), and echo it on the response so a client/operator
       can correlate a call to its audit rows.

    2. GENERAL RATE LIMIT — but ONLY for EXTERNAL requests. "External" = the request
       carries `X-Forwarded-For`, which (per `core.request_context`) it always does
       when it came through Caddy, and never does when it is the SvelteKit SSR server
       calling the backend directly over the docker network. Exempting the header-less
       internal path is deliberate: SSR renders a public page with many in-process API
       reads and must not be throttled as if one anonymous IP were hammering us, and
       the backend port is not publicly reachable so nothing external can reach here
       WITHOUT the header. (This same property keeps the httpx test client — no XFF —
       exempt unless a test explicitly sets the header to exercise the limiter.)
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        rid = request.headers.get("x-request-id") or str(uuid.uuid4())
        setattr(request.state, REQUEST_ID_ATTR, rid)
        REQUEST_ROUTE.set(request.url.path)

        is_external = request.headers.get("x-forwarded-for") is not None
        if is_external:
            # A media file read spends the MEDIA budget, never the general one (BACKLOG-0190).
            limiter = (
                media_limiter
                if is_media_read(request.method, request.url.path)
                else general_limiter
            )
            # The /64 for IPv6 (BACKLOG-0308): an address-keyed general budget was 2^64 budgets.
            if not limiter.check(client_rate_key(request)):
                resp = _rate_limited_response(limiter.window_seconds)
                resp.headers["x-request-id"] = rid
                return resp

        response = await call_next(request)
        response.headers["x-request-id"] = rid
        return response
