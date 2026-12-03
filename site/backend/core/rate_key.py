"""The one identity every per-address rate limit counts by (BACKLOG-0308).

WHAT: `rate_key(addr)` turns the honest client address (`core.request_context.client_ip`)
into the key a `RateLimiter` buckets on:

- IPv4 -> the address itself (`203.0.113.9`).
- IPv6 -> its /64 network, normalised (`2001:db8:1:2::/64`). Any zone id (`%eth0`) is dropped.
- IPv4-mapped IPv6 (`::ffff:203.0.113.9`) -> the IPv4 (`203.0.113.9`), so one v4 caller is
  one bucket however a dual-stack socket happens to spell it.
- Anything unparseable -> the single bucket `"unknown"`.

WHY THE /64: a home or VPS IPv6 allocation is a /64 or wider, and the holder picks the low 64
bits freely. Keyed on the full address, a 5-per-minute login limit is 2^64 budgets from one
allocation — no limit at all — and ADR-0067 removed account lockout, so the login limit is the
only bound on online password guessing. Collapsing to the /64 makes the budget per allocation.

WHY "unknown" FAILS CLOSED: if every unparseable string got its own bucket, a caller who could
influence the string would get a fresh budget per variant. One shared bucket means garbage can
only ever spend one budget, together. Behind Caddy the address is always a real IP
(`client_ip` takes the entry our trusted proxy appended, never the client-supplied left side),
so in production this bucket is reached only by a test client's `"testclient"` or the socket-
less `"unknown"` fallback.

ACCEPTED RESIDUAL (AC-4): IPv4 is still per address. Many people behind one carrier-grade NAT
address share one budget, so a busy CGNAT exit can see a 429 a single home would not. That was
accepted for the payment limits in v0.9.2 for the same reason it is accepted here: the
alternative (a wider v4 key) makes the shared-budget problem worse, and a narrower one (per
port) is not something the proxy tells us honestly.
"""

from __future__ import annotations

import ipaddress

from starlette.requests import Request

from core.request_context import client_ip

#: The one bucket every unparseable address shares (fail closed — never one per string).
UNKNOWN_KEY = "unknown"


def rate_key(addr: str) -> str:
    """The limiter key for a client address: v4 as-is, v6 as its /64, garbage as "unknown"."""
    try:
        parsed = ipaddress.ip_address(addr.strip())
    except (ValueError, AttributeError):
        return UNKNOWN_KEY
    if isinstance(parsed, ipaddress.IPv6Address):
        if parsed.ipv4_mapped is not None:
            return str(parsed.ipv4_mapped)
        # Built from the integer, not the string, so a zone id (`fe80::1%eth0`) can never
        # survive into the key and split one /64 into a bucket per interface name.
        return str(ipaddress.IPv6Network(((int(parsed) >> 64) << 64, 64)))
    return str(parsed)


def client_rate_key(request: Request) -> str:
    """`rate_key(client_ip(request))` — the key every per-IP limiter call site uses."""
    return rate_key(client_ip(request))
