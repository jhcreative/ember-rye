"""Per-request identity + correlation helpers (SEC-03).

Security-critical: `client_ip` is what the rate limiter (H-1) keys on and what
the audit trail (T-R4/T-R1) records as the source of a security-relevant event.
Getting it wrong two ways is fatal, so both are spelled out per the
pedagogical-comments standard:

  1. Trust the WRONG value and every caller shares one bucket (the limiter
     falsely trips all clients — a self-inflicted DoS) or an attacker picks
     their own bucket by spoofing a header (the limit is trivially bypassed).
  2. Read no forwarded header at all and, behind Caddy, `request.client.host`
     is Caddy's container IP — again, one bucket for the whole internet.

WHAT WE TRUST AND WHY (AC-SEC03.A3). A Tailor instance always runs behind
exactly one reverse proxy: Caddy (`templates/docker/Caddyfile.template`,
ADR-0002 — one box, one edge proxy). Caddy's `reverse_proxy` APPENDS the TCP
peer it saw to `X-Forwarded-For`. So the value Caddy itself added is the
RIGHTMOST entry, and it is the only entry a client cannot forge: a client that
sends `X-Forwarded-For: 1.2.3.4` only gets its real IP appended to the right of
that lie — `1.2.3.4, <real-client-ip>`. Therefore, with one trusted proxy hop,
the real client is `parts[-1]`; the attacker-controlled prefix sits to its
left and is ignored. `TRUSTED_PROXY_HOPS` generalizes this to N trusted proxies
(e.g. Caddy behind a future CDN) as `parts[len - hops]`.

INTERNAL TRAFFIC HAS NO X-Forwarded-For, BY DESIGN. The SvelteKit SSR server
calls the backend directly over the docker network (frontend:3000 →
backend:8000), NOT through Caddy, so those requests carry no `X-Forwarded-For`.
The rate-limit middleware uses that absence as the "internal, exempt" signal
(see `rate_limit.RequestGuardMiddleware`) — the backend port is never publicly
reachable (only Caddy's 443 is), so every externally-originated request always
arrives through Caddy with the header present. `client_ip` itself still returns
a sensible value (the socket peer) when the header is absent, for callers that
want an identity regardless.
"""

from __future__ import annotations

from contextvars import ContextVar

from fastapi import Request

# The header Caddy populates. Lower-cased because Starlette's Headers lookup is
# case-insensitive but we compare/spell it once, here, so a future reader sees
# exactly which header is load-bearing.
_FORWARDED_FOR = "x-forwarded-for"

# Where RequestGuardMiddleware stashes the per-request correlation id.
REQUEST_ID_ATTR = "request_id"

# The path of the request being served, for code below the route that has no `Request` to read
# (BACKLOG-0572 O3: the bcrypt pool's refusal names the route it refused). Set by
# RequestGuardMiddleware before the app runs; None outside a request (the CLI, a test calling a
# function directly). A path only, never the query string, so nothing a caller typed into a
# parameter reaches a log line through it.
REQUEST_ROUTE: ContextVar[str | None] = ContextVar("tailor_request_route", default=None)


def client_ip(request: Request, *, trusted_proxy_hops: int = 1) -> str:
    """Return the real client IP, honest behind `trusted_proxy_hops` proxies.

    See the module docstring for the full trust argument. In short: with N
    trusted proxies each appending the peer they saw, the client is the entry
    `N` from the right of `X-Forwarded-For`. Everything to its left is
    client-supplied and untrusted.

    Falls back to the socket peer (`request.client.host`) when no forwarded
    header is present — that is the direct-connection case (a test client, or
    an internal SSR call over the docker network). It is NEVER the external
    path: the backend port is not publicly reachable, so a real internet client
    always traverses Caddy and always carries the header.
    """
    forwarded = request.headers.get(_FORWARDED_FOR)
    if forwarded:
        parts = [p.strip() for p in forwarded.split(",") if p.strip()]
        if parts:
            # parts[len - hops] is the value our Nth-from-edge trusted proxy
            # appended. Clamp to 0 so a chain SHORTER than the configured hop
            # count (a truncated / spoofed header) can never index off the left
            # end — it degrades to the leftmost entry rather than raising.
            idx = max(0, len(parts) - trusted_proxy_hops)
            return parts[idx]
    return request.client.host if request.client else "unknown"


def request_id_of(request: Request) -> str | None:
    """The per-request correlation id, or None if the middleware didn't set it.

    Set once by `RequestGuardMiddleware` (honoring an inbound `X-Request-Id`
    from the edge if present, else a fresh uuid4). The audit trail records it so
    a single logical request can be correlated across the events it produced
    (SEC-03 Part B — the request-correlation column).
    """
    return getattr(request.state, REQUEST_ID_ATTR, None)
